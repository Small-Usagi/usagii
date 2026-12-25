import { decodeMessage, encodeMessage, type Message, PROTOCOL_VERSION } from '@usagii/shared';

export interface AttachedInfo {
  readonly pid: number;
  readonly engineVersion: string;
  readonly reattached: boolean;
  readonly pipeName: string;
}

export type InvokeFn = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
export type ListenFn = (event: string, handler: (payload: unknown) => void) => Promise<() => void>;

export const GENUI_FRAME_EVENT = 'usagii:genui-frame';
/** Shell -> UI engine link state (`src-tauri/src/lib.rs` `ENGINE_STATUS_EVENT`). */
export const ENGINE_STATUS_EVENT = 'usagii:engine-status';
/** `switching`: another profile opens, and the page reloads when its engine is up. */
export type EngineLinkStatus = 'reconnecting' | 'switching' | 'online';

/**
 * Emitted by the Rust supervisor (`supervisor::ENGINE_RECONNECTED_EVENT`) when it re-establishes
 * the engine connection after a loss or restart; never for the first attach.
 */
export const ENGINE_RECONNECTED_EVENT = 'usagii:engine-reconnected';

/** How many recent `subagent.update` envelope ids `subscribeSubagent` remembers for dedupe. */
export const SUBAGENT_UPDATE_DEDUPE_WINDOW = 256;

/** How many recent `open_mock_preview` envelope ids `subscribeMockPreview` remembers for dedupe. */
export const MOCK_PREVIEW_DEDUPE_WINDOW = 256;

export interface RecentIdSet {
  add(id: string): boolean;
  clear(): void;
}

/**
 * Bounded insertion-ordered id set: `add` returns `false` for an id already seen within the last
 * `capacity` distinct ids, and evicts the oldest id once full.
 */
export function createRecentIdSet(capacity: number): RecentIdSet {
  const ids = new Set<string>();
  return {
    add(id) {
      if (ids.has(id)) return false;
      ids.add(id);
      if (ids.size > capacity) {
        const oldest = ids.values().next().value;
        if (oldest !== undefined) ids.delete(oldest);
      }
      return true;
    },
    clear() {
      ids.clear();
    },
  };
}

export type MessageOf<T extends Message['type']> = Extract<Message, { type: T }>;
export type PayloadOf<T extends Message['type']> = MessageOf<T>['payload'];

/** Code-only failure: the engine's raw message is dropped so paths never reach UI state. */
export class AppearanceIpcError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(`appearance request failed: ${code}`);
    this.name = 'AppearanceIpcError';
    this.code = code;
  }
}

export interface EngineTransport {
  readonly invoke: InvokeFn;
  readonly listen: ListenFn | undefined;
  sendAndDecode<Q extends Message['type']>(type: Q, payload: PayloadOf<Q>): Promise<Message>;
  request<Q extends Message['type'], R extends Message['type']>(
    type: Q,
    payload: PayloadOf<Q>,
    replyType: R,
  ): Promise<PayloadOf<R>>;
}

export function createEngineTransport(invoke: InvokeFn, listen?: ListenFn): EngineTransport {
  let requestSeq = 0;
  // The engine keeps a durable command's envelope id as its receipt (thread.create, thread.delete,
  // turn.send, …) across restarts. A bare counter restarts at 1 every launch, so `ui-req-12` would
  // match an older launch's receipt for another command and fail as `journal_conflict`. A per-instance
  // nonce keeps ids unique across launches (`ui-req-` + 32 hex + `-` + seq stays under the 64 cap).
  const requestNonce = crypto.randomUUID().replaceAll('-', '');

  async function sendAndDecode<Q extends Message['type']>(
    type: Q,
    payload: PayloadOf<Q>,
  ): Promise<Message> {
    requestSeq += 1;
    const id = `ui-req-${requestNonce}-${requestSeq}`;
    const rawJson = encodeMessage({ v: PROTOCOL_VERSION, id, type, payload } as Message);
    const reply = decodeMessage(await invoke('engine_send', { rawJson }));
    if (reply.id !== id) {
      throw new AppearanceIpcError('malformed');
    }
    if (reply.type === 'error') {
      throw new AppearanceIpcError(reply.payload.code);
    }
    return reply;
  }

  async function request<Q extends Message['type'], R extends Message['type']>(
    type: Q,
    payload: PayloadOf<Q>,
    replyType: R,
  ): Promise<PayloadOf<R>> {
    const reply = await sendAndDecode(type, payload);
    if (reply.type !== replyType) {
      throw new AppearanceIpcError('malformed');
    }
    return reply.payload as PayloadOf<R>;
  }

  return {
    invoke,
    listen,
    sendAndDecode,
    request,
  };
}

export interface EngineLifecycleIpc {
  attach(): Promise<AttachedInfo>;
  detach(): Promise<void>;
  getStatus(id?: string): Promise<Message>;
  runFakeStream(
    streamId: string,
    seed: number,
    tokensPerSecond: number,
    maxTokens: number,
  ): Promise<Message[]>;
  quit(drainTimeoutMs?: number): Promise<void>;
}

export function createLifecycleIpc(transport: EngineTransport): EngineLifecycleIpc {
  const { invoke } = transport;
  return {
    async attach(): Promise<AttachedInfo> {
      return (await invoke('engine_attach')) as AttachedInfo;
    },

    async detach(): Promise<void> {
      await invoke('engine_detach');
    },

    async getStatus(id = 'ui-status'): Promise<Message> {
      const rawJson = encodeMessage({
        v: PROTOCOL_VERSION,
        id,
        type: 'engine.status.get',
        payload: {},
      });
      const reply = (await invoke('engine_send', { rawJson })) as string;
      return decodeMessage(reply);
    },

    async runFakeStream(
      streamId: string,
      seed: number,
      tokensPerSecond: number,
      maxTokens: number,
    ): Promise<Message[]> {
      const rawJson = encodeMessage({
        v: PROTOCOL_VERSION,
        id: `ui-start-${streamId}`,
        type: 'stream.start',
        payload: { streamId, seed, tokensPerSecond, maxTokens },
      });
      const replies = (await invoke('engine_stream', { rawJson })) as string[];
      return replies.map((line) => decodeMessage(line));
    },

    async quit(drainTimeoutMs = 2000): Promise<void> {
      await invoke('engine_quit', { drainTimeoutMs });
    },
  };
}
