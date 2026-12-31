import { terminalProfileIdSchema } from '@usagii/shared';
import type { Accessor } from 'solid-js';
import type { WorkspaceSessionIpc } from '../../lib/engine-ipc';
import type { TerminalPlace } from '../../lib/shell-line';
import { createSyncedSignal } from '../../lib/sync-signal';
import {
  type CellSize,
  createXtermScreen,
  nextFrame,
  type ScreenFactory,
  type TerminalScreen,
} from './screen';
import { applyModifiers, keySequence } from './terminal-keys';
import { observeThemeChanges, readTerminalFont, readTerminalTheme } from './xtermTheme';

/** One terminal session as the UI sees it. */
export interface TerminalSession {
  readonly id: string;
  /** Requested profile (null = platform default); replaced by the engine's resolved profile once open. */
  readonly profile: string | null;
  /** Optional explicit tab label (e.g. a dev-server target label for an attached PTY). */
  readonly label?: string;
  /** Resolved shell environment kind for line-ending selection (`\r` on Windows ConPTY, `\n` on WSL). */
  readonly envKind?: 'windows' | 'wsl';
  /** Folder it was opened in (null: the home folder); missing when it is not the user's own shell in a project. */
  readonly root?: string | null;
  readonly screen: TerminalScreen;
  readonly exited: boolean;
  readonly exitCode: number | null;
}

export interface TerminalProfilesState {
  readonly available: readonly string[];
  readonly defaultProfile: string | null;
}

export type TerminalModifier = 'ctrl' | 'alt';

export interface TerminalSessionsOptions {
  readonly ipc: Pick<
    WorkspaceSessionIpc,
    | 'openTerminal'
    | 'writeTerminal'
    | 'resizeTerminal'
    | 'readTerminal'
    | 'closeTerminal'
    | 'listTerminalProfiles'
  >;
  /** False when no engine is connected (browser dev build): the view shows why instead of spawning. */
  readonly available: Accessor<boolean>;
  readonly cwd: Accessor<string | null>;
  readonly distro?: Accessor<string | undefined>;
  readonly createScreen?: ScreenFactory;
  readonly openLink?: (url: string) => void;
  /** Called when the last session goes away (e.g. the user typed `exit`). */
  readonly onEmpty?: () => void;
  /** Persistence for small view prefs (key row, list width). Defaults to localStorage. */
  readonly storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
}

export type TerminalSessionsError = 'unavailable' | 'open_failed' | 'profile_unavailable';

const POLL_ACTIVE_MS = 8;
const POLL_IDLE_MAX_MS = 120;
const POLL_ERROR_MS = 400;
/** A shell that exits non-zero this fast failed to start: keep its tab so the user sees why. */
const FAILED_START_MS = 1500;
const WRITE_CHUNK = 32_768;
const KEY_ROW_PREF = 'ura.terminal.keyRow';
const ASIDE_WIDTH_PREF = 'ura.terminal.asideWidth';
const DEFAULT_SIZE: CellSize = { cols: 100, rows: 30 };

let sessionSeq = 0;

/**
 * Terminal sessions for the bottom drawer: owns the PTYs (through the engine), their renderers, output
 * polling and view prefs. Lives for the app's lifetime so sessions survive the drawer closing.
 */
export function createTerminalSessions(options: TerminalSessionsOptions) {
  const createScreen = options.createScreen ?? createXtermScreen;
  const storage =
    options.storage === undefined
      ? typeof localStorage !== 'undefined'
        ? localStorage
        : null
      : options.storage;

  const [sessions, setSessions] = createSyncedSignal<readonly TerminalSession[]>([]);
  const [activeId, setActiveId] = createSyncedSignal<string | null>(null);
  const [error, setError] = createSyncedSignal<TerminalSessionsError | null>(null);
  const [profiles, setProfiles] = createSyncedSignal<TerminalProfilesState>({
    available: [],
    defaultProfile: null,
  });
  const [keyRowVisible, setKeyRowVisibleSignal] = createSyncedSignal(
    storage?.getItem(KEY_ROW_PREF) === 'true',
  );
  const [asideWidth, setAsideWidthSignal] = createSyncedSignal(
    Number(storage?.getItem(ASIDE_WIDTH_PREF)) || 160,
  );
  const [mods, setMods] = createSyncedSignal({ ctrl: false, alt: false });

  interface Runtime {
    terminalId: string | null;
    cursor: number;
    idle: number;
    timer: ReturnType<typeof setTimeout> | undefined;
    pumping: boolean;
    disposed: boolean;
    writes: Promise<unknown>;
    pendingInput: string;
    /** Whether the shell got what was typed while it opened. */
    queued: ReturnType<typeof Promise.withResolvers<boolean>>;
    openedAt: number;
    lastSize: CellSize | null;
  }
  const newRuntime = (terminalId: string | null, openedAt: number): Runtime => ({
    terminalId,
    cursor: 0,
    idle: 0,
    timer: undefined,
    pumping: false,
    disposed: false,
    writes: Promise.resolve(),
    pendingInput: '',
    queued: Promise.withResolvers(),
    openedAt,
    lastSize: null,
  });
  const runtimes = new Map<string, Runtime>();

  const patch = (id: string, next: Partial<TerminalSession>): void => {
    setSessions((prev) => prev.map((s) => (s.id === id ? { ...s, ...next } : s)));
  };

  const stopTimer = (rt: Runtime): void => {
    if (rt.timer !== undefined) clearTimeout(rt.timer);
    rt.timer = undefined;
  };

  const schedule = (id: string, rt: Runtime, ms: number): void => {
    stopTimer(rt);
    if (rt.disposed) return;
    rt.timer = setTimeout(() => void pump(id), ms);
  };

  const handleExit = (id: string, rt: Runtime, exitCode: number | null): void => {
    stopTimer(rt);
    const failedStart = (exitCode ?? 0) !== 0 && Date.now() - rt.openedAt < FAILED_START_MS;
    if (failedStart) {
      sessions()
        .find((s) => s.id === id)
        ?.screen.write(`\r\n\x1b[2m[process exited with code ${exitCode}]\x1b[0m\r\n`);
      patch(id, { exited: true, exitCode });
      return;
    }
    // Like VS Code: a shell that ends (e.g. `exit`) closes its tab.
    void close(id);
  };

  async function pump(id: string): Promise<void> {
    const rt = runtimes.get(id);
    const session = sessions().find((s) => s.id === id);
    if (!rt || !session || rt.disposed || rt.pumping || !rt.terminalId) return;
    rt.pumping = true;
    try {
      const out = await options.ipc.readTerminal(rt.terminalId, rt.cursor);
      if (rt.disposed) return;
      if (out.data.length > 0) {
        session.screen.write(out.data);
        rt.idle = 0;
      } else {
        rt.idle += 1;
      }
      rt.cursor = out.nextByte;
      if (out.exited && out.data.length === 0) {
        handleExit(id, rt, out.exitCode);
        return;
      }
      schedule(
        id,
        rt,
        out.data.length > 0
          ? POLL_ACTIVE_MS
          : Math.min(POLL_IDLE_MAX_MS, 16 * 2 ** Math.min(rt.idle, 3)),
      );
    } catch {
      schedule(id, rt, POLL_ERROR_MS);
    } finally {
      rt.pumping = false;
    }
  }

  /** Wake the poller right away (after input), instead of waiting out the idle backoff. */
  const kick = (id: string, rt: Runtime): void => {
    rt.idle = 0;
    if (!rt.pumping) schedule(id, rt, POLL_ACTIVE_MS);
  };

  /** False when the shell did not get all of it. */
  const sendTo = async (id: string, data: string): Promise<boolean> => {
    const rt = runtimes.get(id);
    if (!rt || rt.disposed || data.length === 0) return false;
    if (!rt.terminalId) {
      rt.pendingInput += data;
      return rt.queued.promise;
    }
    let sent = true;
    const terminalId = rt.terminalId;
    // Writes are chained so keystrokes reach the PTY in order, chunked under the frame limit.
    for (let i = 0; i < data.length; i += WRITE_CHUNK) {
      const chunk = data.slice(i, i + WRITE_CHUNK);
      rt.writes = rt.writes
        // After a failed chunk the rest would be half a command.
        .then(() => (sent ? options.ipc.writeTerminal(terminalId, chunk) : { ok: false }))
        .catch(() => ({ ok: false }))
        .then(({ ok }) => (sent &&= ok));
    }
    await rt.writes;
    kick(id, rt);
    return sent;
  };

  const consumeMods = (): { ctrl: boolean; alt: boolean } => {
    const current = mods();
    if (current.ctrl || current.alt) setMods({ ctrl: false, alt: false });
    return current;
  };

  const resize = (id: string, size: CellSize): void => {
    const rt = runtimes.get(id);
    if (!rt?.terminalId || rt.disposed) return;
    if (rt.lastSize && rt.lastSize.cols === size.cols && rt.lastSize.rows === size.rows) return;
    rt.lastSize = size;
    const terminalId = rt.terminalId;
    rt.writes = rt.writes
      .then(() => options.ipc.resizeTerminal(terminalId, size.cols, size.rows))
      .catch(() => undefined);
  };

  const applyTheme = (): void => {
    if (typeof document === 'undefined') return;
    const theme = readTerminalTheme();
    const font = readTerminalFont();
    for (const s of sessions()) {
      s.screen.setTheme(theme);
      if (!s.screen.setFont) continue;
      s.screen.setFont(font);
      const size = s.screen.fit();
      if (size) resize(s.id, size);
    }
  };
  const stopThemeObserver = observeThemeChanges(applyTheme);

  async function refreshProfiles(): Promise<void> {
    if (!options.available() || !options.ipc.listTerminalProfiles) return;
    try {
      const result = await options.ipc.listTerminalProfiles();
      setProfiles({ available: result.available, defaultProfile: result.defaultProfile });
    } catch {
      // Keep the last known list; the default profile still works.
    }
  }

  let starting: { readonly root: string | null; readonly done: Promise<string | null> } | null =
    null;
  const here = (): TerminalPlace => ({ cwd: options.cwd(), distro: options.distro?.() });

  /**
   * Opens a new session with `profile` (null = platform default) and makes it active. `place` starts it somewhere else
   * than in the open project; with `cwd: null`, in the user's Windows home folder. `own`: the project's own terminal.
   */
  function create(
    profile: string | null = null,
    place?: TerminalPlace,
    own = place === undefined,
  ): Promise<string | null> {
    const at = place ?? here();
    const opening = open(profile, at, own);
    if (!own) return opening;
    const mine = {
      root: at.cwd,
      done: opening.finally(() => {
        if (starting === mine) starting = null;
      }),
    };
    starting = mine;
    return mine.done;
  }

  async function open(
    profile: string | null,
    { cwd, distro }: TerminalPlace,
    own: boolean,
  ): Promise<string | null> {
    if (!options.available()) {
      setError('unavailable');
      return null;
    }
    // No project open is fine: the engine starts the shell in the user's home folder.
    setError(null);
    sessionSeq += 1;
    const id = `term-${sessionSeq}`;
    const rt = newRuntime(null, Date.now());
    runtimes.set(id, rt);
    let screen: TerminalScreen;
    try {
      screen = await createScreen({
        theme: readTerminalTheme(),
        font: readTerminalFont(),
        openLink: options.openLink,
      });
    } catch {
      runtimes.delete(id);
      setError('open_failed');
      return null;
    }
    screen.onData((data) => void sendTo(id, applyModifiers(data, consumeMods())));
    const session = { id, profile, screen, exited: false, exitCode: null };
    setSessions((prev) => [...prev, own ? { ...session, root: cwd } : session]);
    setActiveId(id);

    // Let the view attach and fit the new screen, so the shell starts at the real grid size.
    await nextFrame();
    const size = screen.fit() ?? DEFAULT_SIZE;
    try {
      const requested = terminalProfileIdSchema.safeParse(profile);
      const opened = await options.ipc.openTerminal({
        ...(cwd ? { worktreeRoot: cwd } : {}),
        cols: Math.max(20, Math.min(400, size.cols)),
        rows: Math.max(5, Math.min(120, size.rows)),
        ...(distro ? { distro } : {}),
        ...(requested.success ? { profile: requested.data } : {}),
      });
      if (rt.disposed) {
        void options.ipc.closeTerminal(opened.terminalId).catch(() => undefined);
        return null;
      }
      rt.terminalId = opened.terminalId;
      rt.openedAt = Date.now();
      rt.lastSize = { cols: opened.cols, rows: opened.rows };
      patch(id, { profile: opened.profile ?? profile, envKind: opened.envKind });
      rt.queued.resolve(sendTo(id, rt.pendingInput));
      // The grid may have changed while the shell was starting.
      const now = screen.fit();
      if (now) resize(id, now);
      void pump(id);
      return id;
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code;
      setError(code === 'profile_unavailable' ? 'profile_unavailable' : 'open_failed');
      await close(id, { silent: true });
      return null;
    }
  }

  /** A first terminal in a project (the open one): whoever asks while one starts there gets the same one. */
  const ensure = (place = here()): Promise<string | null> =>
    starting?.root === place.cwd ? starting.done : create(null, place, true);

  /**
   * Attaches an externally spawned engine PTY (e.g. a DevServerManager managed process) as a
   * selectable session tab, or selects/focuses the existing tab if already attached.
   */
  async function attach(
    terminalId: string,
    opts: {
      readonly label?: string;
      readonly profile?: string | null;
      readonly envKind?: 'windows' | 'wsl';
      readonly select?: boolean;
    } = {},
  ): Promise<string | null> {
    const shouldSelect = opts.select ?? true;
    for (const [existingId, rt] of runtimes.entries()) {
      if (rt.terminalId === terminalId && !rt.disposed) {
        if (shouldSelect) {
          setActiveId(existingId);
          active()?.screen.focus();
        }
        return existingId;
      }
    }
    if (!options.available()) {
      setError('unavailable');
      return null;
    }
    setError(null);
    sessionSeq += 1;
    const id = `term-${sessionSeq}`;
    // However long it ran, a server that fails keeps its tab.
    const rt = newRuntime(terminalId, Number.POSITIVE_INFINITY);
    runtimes.set(id, rt);
    let screen: TerminalScreen;
    try {
      screen = await createScreen({
        theme: readTerminalTheme(),
        font: readTerminalFont(),
        openLink: options.openLink,
      });
    } catch {
      runtimes.delete(id);
      setError('open_failed');
      return null;
    }
    screen.onData((data) => void sendTo(id, applyModifiers(data, consumeMods())));
    setSessions((prev) => [
      ...prev,
      {
        id,
        profile: opts.profile ?? null,
        ...(opts.label ? { label: opts.label } : {}),
        ...(opts.envKind ? { envKind: opts.envKind } : {}),
        screen,
        exited: false,
        exitCode: null,
      },
    ]);
    if (shouldSelect) {
      setActiveId(id);
    }

    await nextFrame();
    if (rt.disposed) return null;
    const size = screen.fit();
    if (size) resize(id, size);
    if (shouldSelect) {
      screen.focus();
    }
    void pump(id);
    return id;
  }

  /** Kills the session's shell and removes its tab. */
  async function close(id: string, opts: { silent?: boolean } = {}): Promise<void> {
    const rt = runtimes.get(id);
    const list = sessions();
    const index = list.findIndex((s) => s.id === id);
    if (index < 0) return;
    const session = list[index];
    if (rt) {
      rt.disposed = true;
      rt.queued.resolve(false);
      stopTimer(rt);
      runtimes.delete(id);
      if (rt.terminalId) void options.ipc.closeTerminal(rt.terminalId).catch(() => undefined);
    }
    const remaining = list.filter((s) => s.id !== id);
    setSessions(remaining);
    if (activeId() === id) {
      const neighbour = remaining[Math.min(index, remaining.length - 1)];
      setActiveId(neighbour?.id ?? null);
    }

    session?.screen.dispose();
    if (remaining.length === 0 && !opts.silent) options.onEmpty?.();
  }

  const active = (): TerminalSession | undefined => sessions().find((s) => s.id === activeId());

  return {
    sessions,
    activeId,
    active,
    error,
    profiles,
    keyRowVisible,
    asideWidth,
    modifiers: mods,
    select(id: string): void {
      if (sessions().some((s) => s.id === id)) setActiveId(id);
      active()?.screen.focus();
    },
    /** The open project, as a place for a terminal. */
    place: here,
    create,
    ensure,
    /** The project's own terminal that is starting in `root`, if any. */
    starting: (root: string | null) => (starting?.root === root ? starting.done : null),
    attach,
    close,
    refreshProfiles,
    clear(): void {
      active()?.screen.clear();
    },
    /** Recent plain-text scrollback of the active session ('' when none or unsupported). */
    activeScrollback(maxLines = 400): string {
      return active()?.screen.readScrollback?.(maxLines) ?? '';
    },
    /** Sends a key-row key to the active session (consuming armed modifiers). */
    sendKey(key: Parameters<typeof keySequence>[0]): void {
      const s = active();
      if (!s) return;
      void sendTo(s.id, keySequence(key, consumeMods()));
      s.screen.focus();
    },
    /** Sends raw input (e.g. ^C) to the active session, or to `id` alone. False when it didn't get there. */
    async sendInput(data: string, id = activeId()): Promise<boolean> {
      const s = sessions().find((one) => one.id === id && !one.exited);
      if (s && s.id === activeId()) s.screen.focus();
      return s !== undefined && sendTo(s.id, data);
    },
    toggleModifier(mod: TerminalModifier): void {
      setMods((prev) => ({ ...prev, [mod]: !prev[mod] }));
      active()?.screen.focus();
    },
    setKeyRowVisible(visible: boolean): void {
      setKeyRowVisibleSignal(visible);
      storage?.setItem(KEY_ROW_PREF, String(visible));
    },
    setAsideWidth(width: number, commit: boolean): void {
      setAsideWidthSignal(width);
      if (commit) storage?.setItem(ASIDE_WIDTH_PREF, String(Math.round(width)));
    },
    /** Called by the view when the visible grid changed size. */
    fitActive(): void {
      const s = active();
      if (!s) return;
      const size = s.screen.fit();
      if (size) resize(s.id, size);
    },
    dispose(): void {
      stopThemeObserver();
      for (const s of sessions()) void close(s.id, { silent: true });
    },
  };
}

export type TerminalSessions = ReturnType<typeof createTerminalSessions>;
