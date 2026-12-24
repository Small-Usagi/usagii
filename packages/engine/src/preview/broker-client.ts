import net from 'node:net';
import { StringDecoder } from 'node:string_decoder';
import {
  type BrowserControlMode,
  type BrowserCredentialFieldKind,
  type DeviceSnapshot,
  type DeviceState,
  decodePreviewBrokerMessage,
  encodePreviewBrokerMessage,
  PREVIEW_BROKER_VERSION,
  type PreviewBrokerErrorCode,
  type PreviewBrokerMessage,
} from '@usagii/shared';

export class BrokerClientError extends Error {
  readonly code: PreviewBrokerErrorCode;

  constructor(code: PreviewBrokerErrorCode, message: string) {
    super(message);
    this.name = 'BrokerClientError';
    this.code = code;
  }
}

/** How long the user may take in the native credential prompt. */
const CREDENTIAL_PROMPT_TIMEOUT_MS = 5 * 60_000;

export interface BrokerLineTransport {
  connect(): Promise<void>;
  sendLine(line: string): Promise<void>;
  onLine(handler: (line: string) => void): () => void;
  onClose(handler: () => void): () => void;
  close(): Promise<void>;
}

/** Creates an NDJSON Windows named-pipe transport to the Rust preview CDP broker. */
export function createNamedPipeBrokerTransport(pipeName: string): BrokerLineTransport {
  let socket: net.Socket | null = null;
  let connecting: Promise<void> | null = null;
  let buffer = '';
  // Keeps a multi-byte character that is split across two reads intact.
  let decoder = new StringDecoder('utf8');
  const lineHandlers = new Set<(line: string) => void>();
  const closeHandlers = new Set<() => void>();

  const emitClose = (): void => {
    for (const handler of [...closeHandlers]) {
      handler();
    }
  };

  return {
    connect(): Promise<void> {
      if (socket && !socket.destroyed) {
        return Promise.resolve();
      }
      if (connecting) {
        return connecting;
      }
      const attempt = new Promise<void>((resolve, reject) => {
        const client = net.createConnection(pipeName);
        const onError = (err: Error): void => {
          client.off('connect', onConnect);
          if (connecting === attempt) connecting = null;
          reject(new BrokerClientError('disconnected', err.message));
        };
        const onConnect = (): void => {
          client.off('error', onError);
          if (connecting === attempt) connecting = null;
          socket = client;
          buffer = '';
          decoder = new StringDecoder('utf8');
          client.on('data', (chunk) => {
            buffer += decoder.write(chunk);
            let idx = buffer.indexOf('\n');
            while (idx !== -1) {
              const line = buffer.slice(0, idx).trim();
              buffer = buffer.slice(idx + 1);
              if (line.length > 0) {
                for (const handler of [...lineHandlers]) {
                  handler(line);
                }
              }
              idx = buffer.indexOf('\n');
            }
          });
          client.on('close', () => {
            if (socket === client) socket = null;
            emitClose();
          });
          client.on('error', () => {
            if (socket === client) socket = null;
          });
          resolve();
        };
        client.once('error', onError);
        client.once('connect', onConnect);
      });
      connecting = attempt;
      return attempt;
    },
    async sendLine(line: string): Promise<void> {
      if (!socket || socket.destroyed || !socket.writable) {
        throw new BrokerClientError('disconnected', 'broker named pipe is not connected');
      }
      await new Promise<void>((resolve, reject) => {
        socket?.write(`${line}\n`, (err) => {
          if (err) {
            reject(new BrokerClientError('disconnected', err.message));
          } else {
            resolve();
          }
        });
      });
    },
    onLine(handler) {
      lineHandlers.add(handler);
      return () => lineHandlers.delete(handler);
    },
    onClose(handler) {
      closeHandlers.add(handler);
      return () => closeHandlers.delete(handler);
    },
    async close(): Promise<void> {
      const active = socket;
      socket = null;
      connecting = null;
      if (active && !active.destroyed) {
        active.end();
        active.destroy();
      }
    },
  };
}

export interface BrokerClientOptions {
  readonly transport: BrokerLineTransport;
  readonly targetId: string;
  readonly sessionHandle: string;
  readonly attachNonce: string;
  readonly requestTimeoutMs?: number;
}

interface PendingRequest {
  resolve: (msg: PreviewBrokerMessage) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * @primitive BrokerClient
 * @invariants
 * - Authenticated NDJSON client talking exclusively to Rust's isolated WebView2 CDP broker over
 *   its per-tab named pipe.
 * - Requires a completed `broker.attach` handshake before `callCdp`, `setControl`,
 *   `getDevice`, `setDevice` or `promptCredential`; malformed JSON replies throw `BrokerClientError('malformed')` and
 *   malformed push events are dropped without crashing the socket loop.
 * - `close()` fails all pending waiters, clears event listeners, and unsubscribes transport hooks.
 * @consumers `BrowserAgentService`, `packages/engine/test/preview-broker.test.ts`
 */
export class BrokerClient {
  private readonly transport: BrokerLineTransport;
  private readonly targetId: string;
  private readonly sessionHandle: string;
  private readonly attachNonce: string;
  private readonly requestTimeoutMs: number;
  private readonly pending = new Map<string, PendingRequest>();
  private readonly eventListeners = new Set<
    (event: { method: string; params: Record<string, unknown> }) => void
  >();
  private attached = false;
  private reqCounter = 0;
  private subscribed = false;
  private unsubLine: (() => void) | null = null;
  private unsubClose: (() => void) | null = null;

  constructor(options: BrokerClientOptions) {
    this.transport = options.transport;
    this.targetId = options.targetId;
    this.sessionHandle = options.sessionHandle;
    this.attachNonce = options.attachNonce;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 10_000;
  }

  isAttached(): boolean {
    return this.attached;
  }

  onEvent(
    handler: (event: { method: string; params: Record<string, unknown> }) => void,
  ): () => void {
    this.eventListeners.add(handler);
    return () => this.eventListeners.delete(handler);
  }

  async attach(): Promise<{ targetId: string; sessionHandle: string; isolationVerdict: 'proven' }> {
    this.ensureSubscribed();
    await this.transport.connect();
    const reply = await this.sendAndWait({
      v: PREVIEW_BROKER_VERSION,
      id: this.nextId('att'),
      type: 'broker.attach',
      payload: {
        targetId: this.targetId,
        sessionHandle: this.sessionHandle,
        attachNonce: this.attachNonce,
      },
    });
    if (reply.type !== 'broker.attach.ack') {
      throw new BrokerClientError('malformed', 'unexpected attach reply type');
    }
    this.attached = true;
    return reply.payload;
  }

  async callCdp<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<T> {
    if (!this.attached) {
      throw new BrokerClientError('disconnected', 'broker client is not attached');
    }
    const reply = await this.sendAndWait({
      v: PREVIEW_BROKER_VERSION,
      id: this.nextId('cdp'),
      type: 'broker.cdp.call',
      payload: {
        targetId: this.targetId,
        sessionHandle: this.sessionHandle,
        method,
        paramsJson: JSON.stringify(params),
      },
    });
    if (reply.type !== 'broker.cdp.result') {
      throw new BrokerClientError('malformed', 'unexpected cdp reply type');
    }
    try {
      return JSON.parse(reply.payload.resultJson) as T;
    } catch {
      throw new BrokerClientError('malformed', 'malformed cdp result json');
    }
  }

  onClose(handler: () => void): () => void {
    return this.transport.onClose(handler);
  }

  /** Tells the host who drives the tab and which loopback `host:port` pairs an agent may reach. */
  async setControl(mode: BrowserControlMode, allowedLoopback: readonly string[]): Promise<void> {
    if (!this.attached) {
      throw new BrokerClientError('disconnected', 'broker client is not attached');
    }
    const reply = await this.sendAndWait({
      v: PREVIEW_BROKER_VERSION,
      id: this.nextId('ctl'),
      type: 'broker.control.set',
      payload: {
        targetId: this.targetId,
        sessionHandle: this.sessionHandle,
        mode,
        allowedLoopback: [...allowedLoopback],
      },
    });
    if (reply.type !== 'broker.control.ack') {
      throw new BrokerClientError('malformed', 'unexpected control reply type');
    }
  }

  /** The tab's device emulation as the host, its only writer, has it now. */
  getDevice(): Promise<DeviceSnapshot> {
    return this.requestDevice({
      v: PREVIEW_BROKER_VERSION,
      id: this.nextId('dev'),
      type: 'broker.device.get',
      payload: { targetId: this.targetId, sessionHandle: this.sessionHandle },
    });
  }

  /**
   * Asks the host to emulate `device`, or nothing for `null`. With `expectedRevision` the write
   * happens only if nobody changed the device since; otherwise the reply is not `accepted`.
   */
  setDevice(device: DeviceState | null, expectedRevision?: number): Promise<DeviceSnapshot> {
    return this.requestDevice({
      v: PREVIEW_BROKER_VERSION,
      id: this.nextId('dev'),
      type: 'broker.device.set',
      payload: {
        targetId: this.targetId,
        sessionHandle: this.sessionHandle,
        device,
        ...(expectedRevision === undefined ? {} : { expectedRevision }),
      },
    });
  }

  private async requestDevice(message: PreviewBrokerMessage): Promise<DeviceSnapshot> {
    if (!this.attached) {
      throw new BrokerClientError('disconnected', 'broker client is not attached');
    }
    const reply = await this.sendAndWait(message);
    if (reply.type !== 'broker.device.state') {
      throw new BrokerClientError('malformed', 'unexpected device reply type');
    }
    const { device, revision, effectiveScale, accepted } = reply.payload;
    return { device, revision, effectiveScale, accepted };
  }

  /**
   * Opens the host's native masked prompt. The secret goes to the engine's private pipe under
   * `credentialRef`; this reply only says whether that happened.
   */
  async promptCredential(request: {
    readonly credentialRef: string;
    readonly origin: string;
    readonly fieldKind: BrowserCredentialFieldKind;
    readonly fieldLabel: string;
    readonly requester: string;
    readonly reason: string;
  }): Promise<'staged' | 'canceled' | 'failed'> {
    if (!this.attached) {
      throw new BrokerClientError('disconnected', 'broker client is not attached');
    }
    const reply = await this.sendAndWait(
      {
        v: PREVIEW_BROKER_VERSION,
        id: this.nextId('crd'),
        type: 'broker.credential.prompt',
        payload: { targetId: this.targetId, sessionHandle: this.sessionHandle, ...request },
      },
      CREDENTIAL_PROMPT_TIMEOUT_MS,
    );
    if (reply.type !== 'broker.credential.result') {
      throw new BrokerClientError('malformed', 'unexpected credential reply type');
    }
    return reply.payload.status;
  }

  async detach(): Promise<void> {
    if (!this.attached) {
      return;
    }
    try {
      await this.sendAndWait({
        v: PREVIEW_BROKER_VERSION,
        id: this.nextId('det'),
        type: 'broker.detach',
        payload: {
          targetId: this.targetId,
          sessionHandle: this.sessionHandle,
        },
      });
    } finally {
      this.attached = false;
    }
  }

  async close(): Promise<void> {
    this.failAllPending(new BrokerClientError('disconnected', 'broker client closed'));
    this.attached = false;
    this.unsubLine?.();
    this.unsubClose?.();
    this.unsubLine = null;
    this.unsubClose = null;
    this.subscribed = false;
    this.eventListeners.clear();
    await this.transport.close();
  }

  private ensureSubscribed(): void {
    if (this.subscribed) {
      return;
    }
    this.subscribed = true;
    this.unsubLine = this.transport.onLine((line) => this.handleIncomingLine(line));
    this.unsubClose = this.transport.onClose(() => {
      this.attached = false;
      this.failAllPending(new BrokerClientError('disconnected', 'broker connection closed'));
    });
  }

  private handleIncomingLine(line: string): void {
    let msg: PreviewBrokerMessage;
    try {
      msg = decodePreviewBrokerMessage(line);
    } catch {
      return;
    }
    if (msg.type === 'broker.cdp.event') {
      let params: Record<string, unknown>;
      try {
        params = JSON.parse(msg.payload.paramsJson) as Record<string, unknown>;
      } catch {
        return;
      }
      for (const listener of [...this.eventListeners]) {
        listener({ method: msg.payload.method, params });
      }
      return;
    }
    const waiter = this.pending.get(msg.id);
    if (!waiter) {
      return;
    }
    this.pending.delete(msg.id);
    clearTimeout(waiter.timer);
    if (msg.type === 'broker.error') {
      waiter.reject(new BrokerClientError(msg.payload.code, msg.payload.message));
      return;
    }
    waiter.resolve(msg);
  }

  private sendAndWait(
    msg: PreviewBrokerMessage,
    timeoutMs = this.requestTimeoutMs,
  ): Promise<PreviewBrokerMessage> {
    const encoded = encodePreviewBrokerMessage(msg);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(msg.id);
        reject(new BrokerClientError('disconnected', 'broker request timed out'));
      }, timeoutMs);
      this.pending.set(msg.id, { resolve, reject, timer });
      void this.transport.sendLine(encoded).catch((err) => {
        const entry = this.pending.get(msg.id);
        if (entry) {
          this.pending.delete(msg.id);
          clearTimeout(entry.timer);
          entry.reject(
            err instanceof BrokerClientError
              ? err
              : new BrokerClientError('disconnected', 'send failed'),
          );
        }
      });
    });
  }

  private failAllPending(err: BrokerClientError): void {
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(err);
      this.pending.delete(id);
    }
  }

  private nextId(prefix: string): string {
    this.reqCounter += 1;
    return `${prefix}-${this.reqCounter}`;
  }
}
