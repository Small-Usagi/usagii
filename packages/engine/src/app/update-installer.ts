import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { UpdateState } from '@usagii/shared';
import type { HostBridge } from './host';
import { AppError } from './router';

const POLL_MS = 2_000;
/** A download that brings nothing for this long is given up. */
const STALL_MS = 120_000;
/** How long opening Usagii may take before an automatic install is left for the next time. */
const OPENING_MS = 10_000;
/** The desktop side may still be connecting when the engine starts. */
const HOST_TRIES = 10;

export interface UpdateInstallerDeps {
  readonly host: Pick<HostBridge, 'request' | 'onNotice'>;
  /** Backs up chats and settings; the install stops if this fails. */
  readonly backup: () => Promise<void>;
  /** Chats with an agent at work. */
  readonly working: () => number;
  readonly onState: (state: UpdateState) => void;
  readonly pollMs?: number;
  readonly stallMs?: number;
}

interface HostStatus {
  readonly enabled?: boolean;
  readonly webview?: string | null;
  readonly waiting?: string | null;
  readonly opening?: boolean;
}

const codeOf = (error: unknown): string => (error instanceof AppError ? error.code : '');

/**
 * @primitive UpdateInstaller
 * @invariants
 * - Holds where a download and install stand. The desktop side (`src-tauri/src/updater.rs`) does both and checks the
 *   signature; this decides when.
 * - A download never touches a running agent. Installing does, so it needs either no agent at work, or a clear yes.
 * - A backup is made right before every install; without one nothing is installed.
 * - Installing first gets everything slow done (`update.prepare`, the backup), then looks for working agents again: one
 *   that started meanwhile is waited for or asked about, never stopped.
 * - Nothing installs by itself while Usagii is open: `installAtOpening` does nothing once it has been opened.
 * - `waiting` installs only after two looks in a row without a working agent, so a queued message isn't cut off.
 * @consumers `attachUpdates`, `packages/engine/test/app-updates.test.ts`
 */
export class UpdateInstaller {
  private phase: UpdateState['phase'] = 'none';
  private version: string | undefined;
  private received = 0;
  private total: number | undefined;
  private lastWorking = 0;
  private quietLooks = 0;
  private host: HostStatus = {};
  private abort: AbortController | undefined;
  private stall: ReturnType<typeof setTimeout> | undefined;
  private poll: ReturnType<typeof setInterval> | undefined;
  private readonly stopNotice: () => void;

  constructor(private readonly deps: UpdateInstallerDeps) {
    this.stopNotice = deps.host.onNotice('update.progress', ({ received, total }) => {
      if (this.phase !== 'downloading') return;
      if (typeof received === 'number') this.received = received;
      if (typeof total === 'number') this.total = total;
      this.watchStall();
      this.tell();
    });
  }

  /** Asks the desktop side what it can do and whether a download from last time waits. */
  async start(): Promise<void> {
    for (let attempt = 0; attempt < HOST_TRIES; attempt += 1) {
      try {
        this.host = await this.deps.host.request<HostStatus>(
          'update.status',
          {},
          { timeoutMs: 3_000 },
        );
        break;
      } catch (error) {
        if (codeOf(error) !== 'host_timeout') return;
      }
    }
    if (this.host.enabled && this.host.waiting && this.phase === 'none') {
      this.set('ready', this.host.waiting);
    }
  }

  get canInstall(): boolean {
    return this.host.enabled === true;
  }

  /** Usagii itself is being opened; false when only the engine started again. */
  get opening(): boolean {
    return this.host.opening === true;
  }

  get webview(): string | undefined {
    return this.host.webview ?? undefined;
  }

  state(): UpdateState {
    return {
      phase: this.phase,
      ...(this.version ? { version: this.version } : {}),
      ...(this.phase === 'downloading'
        ? { received: this.received, ...(this.total ? { total: this.total } : {}) }
        : {}),
      working: this.deps.working(),
    };
  }

  /** A check found `version` (or nothing when current): a different one that was downloaded before is out of date. */
  found(version?: string): void {
    // "Restart when done" is a promise about the version that waits; a newer one is found again after the restart.
    if (this.version === version || this.phase === 'waiting' || this.busy()) return;
    this.set('none');
  }

  download(version: string): void {
    if (!this.canInstall) throw new AppError('unavailable');
    if (this.busy()) throw new AppError('busy');
    if (this.phase === 'ready' && this.version === version) return;
    this.received = 0;
    this.total = undefined;
    const abort = new AbortController();
    this.abort = abort;
    this.set('downloading', version);
    this.watchStall();
    // The stall watch ends it, not the clock: a slow line may need hours.
    this.deps.host
      .request('update.download', { version }, { timeoutMs: 24 * 3_600_000, signal: abort.signal })
      .then(
        () => this.finish(abort, 'ready'),
        (error) => this.finish(abort, codeOf(error) === 'host_refused' ? 'refused' : 'failed'),
      );
  }

  private finish(abort: AbortController, phase: 'ready' | 'refused' | 'failed'): void {
    if (this.abort !== abort) return;
    this.abort = undefined;
    clearTimeout(this.stall);
    this.set(phase, this.version);
  }

  cancel(): void {
    if (this.phase === 'waiting') this.set('ready', this.version);
    else if (this.phase === 'downloading') {
      this.stopDownload();
      this.set('none');
    }
  }

  /** Forgets a download and deletes it, so it isn't offered or installed at the next start either. */
  discard(): void {
    if (this.phase === 'installing') return;
    if (this.phase === 'downloading') this.stopDownload();
    void this.deps.host.request('update.discard').catch(() => undefined);
    this.set('none');
  }

  /**
   * Installs by itself, only while Usagii opens. If that takes too long or the internet is missing, the update stays
   * ready: closing a window someone already uses is worse than waiting for the next time.
   */
  async installAtOpening(limitMs = OPENING_MS): Promise<void> {
    if (!this.opening || this.phase !== 'ready') return;
    await this.install('now', false, limitMs);
  }

  async install(when: 'now' | 'idle', stopAgents = false, openingMs?: number): Promise<void> {
    const version = this.version;
    if (!version || (this.phase !== 'ready' && this.phase !== 'waiting')) {
      throw new AppError('not_ready');
    }
    if (this.deps.working() > 0) {
      if (when === 'idle') {
        this.quietLooks = 0;
        this.set('waiting', version);
        return;
      }
      if (!stopAgents) throw new AppError('agents_working');
    }
    this.set('installing', version);
    try {
      await this.deps.host.request(
        'update.prepare',
        { version },
        { timeoutMs: openingMs ?? 120_000 },
      );
    } catch (error) {
      this.release();
      const other = openingMs === undefined ? 'failed' : 'ready';
      this.set(codeOf(error) === 'host_refused' ? 'refused' : other, version);
      return;
    }
    try {
      await this.deps.backup();
    } catch {
      this.release();
      this.set('ready', version);
      throw new AppError('backup_failed');
    }
    // Preparing took a while: an agent may have started since the first look.
    if (this.deps.working() > 0 && !stopAgents) {
      this.release();
      this.quietLooks = 0;
      this.set(when === 'idle' ? 'waiting' : 'ready', version);
      if (when === 'idle') return;
      throw new AppError('agents_working');
    }
    try {
      // Usagii closes when this works, so an answer means it didn't.
      await this.deps.host.request('update.install', { version }, { timeoutMs: 120_000 });
      this.set('failed', version);
    } catch (error) {
      this.set(codeOf(error) === 'host_refused' ? 'refused' : 'failed', version);
    }
  }

  dispose(): void {
    this.stopNotice();
    if (this.abort) this.stopDownload();
    clearTimeout(this.stall);
    clearInterval(this.poll);
  }

  private busy(): boolean {
    return this.phase === 'downloading' || this.phase === 'installing';
  }

  private stopDownload(): void {
    const abort = this.abort;
    this.abort = undefined;
    clearTimeout(this.stall);
    abort?.abort();
    this.release();
  }

  /** The desktop side stops a download and lets go of a prepared installer. */
  private release(): void {
    void this.deps.host.request('update.cancel').catch(() => undefined);
  }

  private watchStall(): void {
    clearTimeout(this.stall);
    this.stall = setTimeout(() => {
      const { version } = this;
      this.stopDownload();
      this.set('failed', version);
    }, this.deps.stallMs ?? STALL_MS);
  }

  private set(phase: UpdateState['phase'], version?: string): void {
    this.phase = phase;
    this.version = version;
    clearInterval(this.poll);
    // Only these two depend on who is working.
    if (phase === 'ready' || phase === 'waiting') {
      this.poll = setInterval(() => this.look(), this.deps.pollMs ?? POLL_MS);
    }
    this.tell();
  }

  private look(): void {
    const working = this.deps.working();
    if (this.phase === 'waiting') {
      this.quietLooks = working === 0 ? this.quietLooks + 1 : 0;
      if (this.quietLooks >= 2) {
        void this.install('idle').catch(() => undefined);
        return;
      }
    }
    if (working !== this.lastWorking) this.tell();
  }

  private tell(): void {
    const state = this.state();
    this.lastWorking = state.working;
    this.deps.onState(state);
  }
}

/** Remembers which version ran last. Returns the older version on the first start after an update. */
export function rememberVersion(
  file: string,
  version: string,
  isNewer: (candidate: string, current: string) => boolean,
): string | undefined {
  let before = '';
  try {
    before = readFileSync(file, 'utf8').trim();
  } catch {
    // First start.
  }
  if (before === version) return undefined;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, version, 'utf8');
  } catch (error) {
    console.warn('[updates] could not remember the version', error);
  }
  return isNewer(version, before) ? before : undefined;
}
