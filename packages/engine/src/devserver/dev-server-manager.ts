import {
  type DevServerAgentEvent,
  type DevTarget,
  type Message,
  PROTOCOL_VERSION,
} from '@usagii/shared';
import type { PtyExitEvent, PtyOutputEvent, PtyTerminalManager } from '../pty/manager';
import { probeLoopbackReady } from './port-probe';
import { ProjectDetector } from './project-detector';
import { crashReason, endWithCommand } from './shell-command';

/**
 * @primitive DevServerManager (`packages/engine/src/devserver/dev-server-manager.ts`)
 * @invariants
 * - Zero background port polling (`0%` idle CPU): passively taps ANSI-stripped output from
 *   `PtyTerminalManager` sessions. Commands an agent runs itself are not seen.
 * - Excludes Usagii's own engine/CDP/preview ports (`excludedPorts`) from detection and probing.
 * - Matches a target's `suppressedRendererPort` (e.g. Tauri's `:1420`) to its desktop target
 *   (`autoOpenPreview: false`) so internal renderer ports never trigger WebView2 auto-open.
 * - Runs an abortable loopback readiness probe (`probeLoopbackReady`) before emitting
 *   `dev_server_ready` so WebView2 never flashes `ERR_CONNECTION_REFUSED`.
 * - Launches managed targets inside dedicated `PtyTerminalManager` sessions and tears down the
 *   full process tree cleanly on `stop()` or PTY exit. The shell ends with the server, so a crash is
 *   reported as `error` with the line of output that explains it.
 * - Coalesces `dev_server_detected` emissions on a `16ms` IPC batcher.
 * @consumers `EnginePipeServer`, `main.ts`, `dev-server.test.ts`, future `AutoVerifyRunner`
 */

const LOOPBACK_URL_RE =
  /\b(https?):\/\/(?:localhost|127\.0\.0\.1|\[::1\]):(\d{1,5})(?:\/[^\s"'<>)\]]*)?/gi;

export const DEVSERVER_BATCH_MS = 16;

export type DevServerInboundMessage = Extract<
  Message,
  { type: 'devserver:list' | 'devserver:launch' | 'devserver:stop' }
>;

export const DEVSERVER_INBOUND_TYPES: ReadonlySet<string> = new Set([
  'devserver:list',
  'devserver:launch',
  'devserver:stop',
]);

export interface LoopbackMatch {
  readonly port: number;
  readonly url: string;
}

const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);
const ANSI_ESCAPE_RE = new RegExp(
  `${ESC}(?:\\[[0-9;?]*[ -/]*[@-~]|\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\))`,
  'g',
);

/**
 * Strips ANSI escape sequences via `Bun.stripANSI()` (with regex fallback) and extracts unique
 * loopback URLs (`localhost`, `127.0.0.1`, `[::1]`) normalized to `127.0.0.1`.
 */
export function extractLoopbackUrls(rawText: string): readonly LoopbackMatch[] {
  const clean =
    typeof Bun !== 'undefined' && typeof Bun.stripANSI === 'function'
      ? Bun.stripANSI(rawText)
      : rawText.replace(ANSI_ESCAPE_RE, '');
  const seen = new Set<number>();
  const matches: LoopbackMatch[] = [];

  for (const match of clean.matchAll(LOOPBACK_URL_RE)) {
    const scheme = (match[1] ?? 'http').toLowerCase();
    const port = Number(match[2]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
    if (seen.has(port)) continue;
    seen.add(port);
    matches.push({
      port,
      url: `${scheme}://127.0.0.1:${port}`,
    });
  }
  return matches;
}

interface TargetRuntimeState {
  status: DevTarget['status'];
  ptyId?: string;
  detectedPort?: number;
  url?: string;
  errorMessage?: string;
  threadId?: string;
  startedAt?: number;
  stoppingByUser?: boolean;
}

interface ManagedPtyRef {
  readonly worktreePath: string;
  readonly targetId: string;
  readonly threadId?: string;
}

export interface DevServerManagerOptions {
  readonly pty: PtyTerminalManager;
  /** The environment variables of the project a server starts in. */
  readonly projectEnv?: (root: string) => Promise<Readonly<Record<string, string>>>;
  readonly detector?: ProjectDetector;
  readonly probeReady?: (port: number, signal?: AbortSignal) => Promise<boolean>;
  readonly excludedPorts?: Iterable<number>;
  readonly onEvent?: (event: DevServerAgentEvent) => void;
  readonly batchMs?: number;
}

export class DevServerManager {
  private readonly pty: PtyTerminalManager;
  private readonly projectEnv: DevServerManagerOptions['projectEnv'];
  private readonly detector: ProjectDetector;
  private readonly probeReady: (port: number, signal?: AbortSignal) => Promise<boolean>;
  private readonly excludedPorts: Set<number>;
  private readonly listeners = new Set<(event: DevServerAgentEvent) => void>();
  private readonly batchMs: number;

  /** Runtime state keyed by `${worktreePath}::${targetId}`. */
  private readonly runtimeByKey = new Map<string, TargetRuntimeState>();
  /** Managed PTY lookup keyed by `ptyId`. */
  private readonly managedPtys = new Map<string, ManagedPtyRef>();
  /** Active readiness probes keyed by `${worktreePath}::${targetId}`. */
  private readonly activeProbes = new Map<string, { port: number; controller: AbortController }>();
  /** Pending 16ms-batched `dev_server_detected` worktrees. */
  private readonly pendingDetected = new Map<string, string | undefined>();
  /** Last known WSL distro per worktreePath so background taps/stops resolve manifests cleanly. */
  private readonly distroByWorktree = new Map<string, string>();
  private batchTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly unsubData: () => void;
  private readonly unsubExit: () => void;

  constructor(options: DevServerManagerOptions) {
    this.pty = options.pty;
    this.projectEnv = options.projectEnv;
    this.detector = options.detector ?? new ProjectDetector();
    this.probeReady = options.probeReady ?? ((port, signal) => probeLoopbackReady(port, signal));
    this.excludedPorts = new Set(options.excludedPorts ?? []);
    this.batchMs = options.batchMs ?? DEVSERVER_BATCH_MS;
    if (options.onEvent) {
      this.listeners.add(options.onEvent);
    }

    this.unsubData = this.pty.onData((evt) => this.handlePtyData(evt));
    this.unsubExit = this.pty.onExit((evt) => this.handlePtyExit(evt));
  }

  /** Subscribes to dev-server lifecycle events. Returns an unsubscribe function. */
  subscribe(listener: (event: DevServerAgentEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Registers an internal Usagii port (e.g. engine, CDP, mock-preview) to ignore in stdout taps. */
  addExcludedPort(port: number): void {
    if (Number.isInteger(port) && port >= 1 && port <= 65535) {
      this.excludedPorts.add(port);
    }
  }

  private stateKey(worktreePath: string, targetId: string): string {
    return `${worktreePath}::${targetId}`;
  }

  private emitNow(event: DevServerAgentEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Event listeners must never disrupt engine lifecycle.
      }
    }
  }

  private scheduleDetectedEmit(worktreePath: string, threadId?: string): void {
    this.pendingDetected.set(worktreePath, threadId);
    if (this.batchTimer !== null) return;
    if (this.batchMs <= 0) {
      this.flushDetectedBatch();
      return;
    }
    this.batchTimer = setTimeout(() => {
      this.batchTimer = null;
      this.flushDetectedBatch();
    }, this.batchMs);
    this.batchTimer.unref?.();
  }

  private flushDetectedBatch(): void {
    const entries = [...this.pendingDetected.entries()];
    this.pendingDetected.clear();
    for (const [worktreePath, threadId] of entries) {
      const targets = this.list(worktreePath, threadId);
      this.emitNow({
        v: 1,
        kind: 'dev_server_detected',
        worktreePath,
        ...(threadId ? { threadId } : {}),
        targets: [...targets],
      });
    }
  }

  private mergeTargetState(worktreePath: string, base: DevTarget): DevTarget {
    const rt = this.runtimeByKey.get(this.stateKey(worktreePath, base.id));
    if (!rt) return base;
    const { stoppingByUser: _, ...state } = rt;
    return { ...base, ...state };
  }

  /** Lists all detected/configured dev targets for `worktreePath` merged with live runtime state. */
  list(worktreePath: string, _threadId?: string, distro?: string): readonly DevTarget[] {
    if (distro) {
      this.distroByWorktree.set(worktreePath, distro);
    }
    const effectiveDistro = distro ?? this.distroByWorktree.get(worktreePath);
    const detected = this.detector.detect(worktreePath, effectiveDistro);
    return detected.map((target) => this.mergeTargetState(worktreePath, target));
  }

  /** Launches a target inside a dedicated managed PTY session. */
  async launch(
    worktreePath: string,
    targetId: string,
    threadId?: string,
    distro?: string,
  ): Promise<DevTarget> {
    // Read first: nothing may wait between finding no running server and starting one.
    const projectEnv = await this.projectEnv?.(worktreePath);
    if (distro) {
      this.distroByWorktree.set(worktreePath, distro);
    }
    const effectiveDistro = distro ?? this.distroByWorktree.get(worktreePath);
    const targets = this.detector.detect(worktreePath, effectiveDistro);
    const target = targets.find((t) => t.id === targetId);
    if (!target) {
      throw new Error(`devserver_target_not_found:${targetId}`);
    }

    const key = this.stateKey(worktreePath, targetId);
    const existing = this.runtimeByKey.get(key);
    if (
      existing &&
      (existing.status === 'running' || existing.status === 'starting') &&
      existing.ptyId
    ) {
      return this.mergeTargetState(worktreePath, target);
    }

    const opened = this.pty.open({
      worktreeRoot: target.cwd,
      ...(threadId ? { threadId } : {}),
      ...(effectiveDistro ? { distro: effectiveDistro } : {}),
      cols: 120,
      rows: 36,
      ...(projectEnv ? { projectEnv } : {}),
    });

    const rt: TargetRuntimeState = {
      status: 'starting',
      ptyId: opened.terminalId,
      ...(threadId ? { threadId } : {}),
      startedAt: Date.now(),
      stoppingByUser: false,
    };
    this.runtimeByKey.set(key, rt);
    this.managedPtys.set(opened.terminalId, {
      worktreePath,
      targetId,
      ...(threadId ? { threadId } : {}),
    });

    const lineEnding = opened.envKind === 'windows' ? '\r' : '\n';
    const line = endWithCommand(target.command, opened.profile);
    this.pty.write(opened.terminalId, `${line}${lineEnding}`);

    this.scheduleDetectedEmit(worktreePath, threadId);
    return this.mergeTargetState(worktreePath, target);
  }

  /** Cleanly stops a managed target's PTY/process tree and resets its status to `idle`. */
  async stop(worktreePath: string, targetId: string): Promise<DevTarget> {
    const effectiveDistro = this.distroByWorktree.get(worktreePath);
    const baseTarget = this.detector
      .detect(worktreePath, effectiveDistro)
      .find((t) => t.id === targetId);
    if (!baseTarget) {
      throw new Error(`devserver_target_not_found:${targetId}`);
    }

    const key = this.stateKey(worktreePath, targetId);
    this.abortProbe(key);

    const rt = this.runtimeByKey.get(key);
    const ptyId = rt?.ptyId;
    const threadId = rt?.threadId;
    if (rt) {
      rt.stoppingByUser = true;
    }

    if (ptyId) {
      this.managedPtys.delete(ptyId);
      await this.pty.close(ptyId);
    }

    this.runtimeByKey.set(key, { status: 'idle' });
    this.emitNow({
      v: 1,
      kind: 'dev_server_stopped',
      worktreePath,
      ...(threadId ? { threadId } : {}),
      targetId,
      status: 'idle',
      exitCode: 0,
    });
    return this.mergeTargetState(worktreePath, baseTarget);
  }

  /**
   * Passively taps the output of PTY sessions.
   * Strips ANSI, ignores excluded Usagii ports, and verifies readiness before emitting `dev_server_ready`.
   */
  tapOutput(input: {
    readonly worktreePath: string;
    readonly threadId?: string;
    readonly ptyId?: string;
    readonly text: string;
  }): void {
    const urls = extractLoopbackUrls(input.text);
    if (urls.length === 0) return;

    const managed = input.ptyId ? this.managedPtys.get(input.ptyId) : undefined;
    const worktreePath = managed?.worktreePath ?? input.worktreePath;
    const threadId = managed?.threadId ?? input.threadId;
    const targets = this.list(worktreePath, threadId);
    if (targets.length === 0) return;

    for (const match of urls) {
      if (this.excludedPorts.has(match.port)) continue;

      const target = this.resolveTargetForPort(targets, match.port, managed?.targetId);
      if (!target) continue;

      const key = this.stateKey(worktreePath, target.id);
      const currentRt = this.runtimeByKey.get(key);
      if (currentRt?.status === 'running' && currentRt.detectedPort === match.port) {
        continue;
      }

      const activeProbe = this.activeProbes.get(key);
      if (activeProbe && activeProbe.port === match.port) {
        continue;
      }

      this.abortProbe(key);
      const controller = new AbortController();
      this.activeProbes.set(key, { port: match.port, controller });

      void this.probeReady(match.port, controller.signal)
        .then((ready) => {
          const latest = this.activeProbes.get(key);
          if (latest?.controller === controller) {
            this.activeProbes.delete(key);
          }
          if (!ready || controller.signal.aborted) return;

          const rt = this.runtimeByKey.get(key) ?? { status: 'idle' as const };
          if (rt.stoppingByUser) return;
          rt.status = 'running';
          rt.detectedPort = match.port;
          rt.url = match.url;
          delete rt.errorMessage;
          rt.startedAt ??= Date.now();
          if (input.ptyId && !rt.ptyId) rt.ptyId = input.ptyId;
          if (threadId && !rt.threadId) rt.threadId = threadId;
          this.runtimeByKey.set(key, rt);

          const updatedTarget = this.mergeTargetState(worktreePath, target);
          this.emitNow({
            v: 1,
            kind: 'dev_server_ready',
            worktreePath,
            ...(threadId ? { threadId } : {}),
            target: updatedTarget,
            port: match.port,
            url: match.url,
          });
        })
        .catch(() => {
          const latest = this.activeProbes.get(key);
          if (latest?.controller === controller) {
            this.activeProbes.delete(key);
          }
        });
    }
  }

  private resolveTargetForPort(
    targets: readonly DevTarget[],
    port: number,
    managedTargetId?: string,
  ): DevTarget | undefined {
    if (managedTargetId) {
      const owned = targets.find((t) => t.id === managedTargetId);
      if (owned) return owned;
    }
    // Suppressed renderer port (e.g. Tauri's :1420) always binds to its desktop target, never web.
    const suppressed = targets.find((t) => t.suppressedRendererPort === port);
    if (suppressed) return suppressed;

    const exactPort = targets.find((t) => t.detectedPort === port);
    if (exactPort) return exactPort;

    return (
      targets.find((t) => t.kind === 'web') ??
      targets.find((t) => t.kind === 'api-backend') ??
      targets[0]
    );
  }

  private abortProbe(key: string): void {
    const probe = this.activeProbes.get(key);
    if (!probe) return;
    this.activeProbes.delete(key);
    probe.controller.abort();
  }

  private handlePtyData(event: PtyOutputEvent): void {
    const managed = this.managedPtys.get(event.terminalId);
    const worktreePath = managed?.worktreePath ?? event.worktreeRoot;
    if (!worktreePath) return;
    this.tapOutput({
      worktreePath,
      threadId: managed?.threadId ?? event.threadId,
      ptyId: event.terminalId,
      text: event.text,
    });
  }

  private handlePtyExit(event: PtyExitEvent): void {
    const managed = this.managedPtys.get(event.terminalId);
    if (managed) {
      this.managedPtys.delete(event.terminalId);
      const key = this.stateKey(managed.worktreePath, managed.targetId);
      this.abortProbe(key);
      const rt = this.runtimeByKey.get(key);
      if (rt?.stoppingByUser) return;

      const failed = event.exitCode !== null && event.exitCode !== 0;
      const nextStatus: 'idle' | 'error' = failed ? 'error' : 'idle';
      const output = failed ? (this.pty.read(event.terminalId, 0)?.data.slice(-16_384) ?? '') : '';
      const errorMessage = failed
        ? (crashReason(output) ?? `Process exited with code ${event.exitCode}`)
        : undefined;
      // A crashed server keeps its chat and its terminal, so both can still be opened from its row.
      const { threadId, ptyId } = rt ?? {};
      this.runtimeByKey.set(key, {
        status: nextStatus,
        ...(errorMessage ? { errorMessage, threadId, ptyId } : {}),
      });
      this.emitNow({
        v: 1,
        kind: 'dev_server_stopped',
        worktreePath: managed.worktreePath,
        ...(managed.threadId ? { threadId: managed.threadId } : {}),
        targetId: managed.targetId,
        status: nextStatus,
        exitCode: event.exitCode,
        ...(errorMessage ? { errorMessage } : {}),
      });
      return;
    }

    // Also clear any passively observed target associated with this exiting PTY.
    for (const [key, rt] of this.runtimeByKey.entries()) {
      if (rt.ptyId !== event.terminalId || rt.stoppingByUser) continue;
      this.abortProbe(key);
      const sepIdx = key.lastIndexOf('::');
      const worktreePath = sepIdx >= 0 ? key.slice(0, sepIdx) : '';
      const targetId = sepIdx >= 0 ? key.slice(sepIdx + 2) : key;
      const threadId = rt.threadId;
      this.runtimeByKey.set(key, { status: 'idle' });
      if (worktreePath) {
        this.emitNow({
          v: 1,
          kind: 'dev_server_stopped',
          worktreePath,
          ...(threadId ? { threadId } : {}),
          targetId,
          status: 'idle',
          exitCode: event.exitCode,
        });
      }
    }
  }

  /** Handles `devserver:list`, `devserver:launch`, and `devserver:stop` v1 IPC commands. */
  async handleCommand(msg: DevServerInboundMessage): Promise<Message> {
    switch (msg.type) {
      case 'devserver:list': {
        const targets = this.list(
          msg.payload.worktreePath,
          msg.payload.threadId,
          msg.payload.distro,
        );
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'devserver:list.result',
          payload: {
            worktreePath: msg.payload.worktreePath,
            targets: [...targets],
          },
        };
      }
      case 'devserver:launch': {
        const target = await this.launch(
          msg.payload.worktreePath,
          msg.payload.targetId,
          msg.payload.threadId,
          msg.payload.distro,
        );
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'devserver:launch.result',
          payload: {
            worktreePath: msg.payload.worktreePath,
            target,
          },
        };
      }
      case 'devserver:stop': {
        const target = await this.stop(msg.payload.worktreePath, msg.payload.targetId);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'devserver:stop.result',
          payload: {
            worktreePath: msg.payload.worktreePath,
            target,
          },
        };
      }
    }
  }

  /** Stops all managed targets, aborts in-flight probes, and unsubscribes from PTY taps. */
  async dispose(): Promise<void> {
    this.unsubData();
    this.unsubExit();
    if (this.batchTimer !== null) {
      clearTimeout(this.batchTimer);
      this.batchTimer = null;
    }
    this.pendingDetected.clear();
    for (const key of [...this.activeProbes.keys()]) {
      this.abortProbe(key);
    }
    const entries = [...this.managedPtys.values()];
    await Promise.all(
      entries.map((ref) => this.stop(ref.worktreePath, ref.targetId).catch(() => {})),
    );
  }
}
