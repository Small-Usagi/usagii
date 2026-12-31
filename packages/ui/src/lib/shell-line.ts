import type { TerminalSession } from '../features/terminal/terminalSessions';

/** Where a terminal starts: a project folder (null: the home folder), in WSL when it has a distro. */
export interface TerminalPlace {
  readonly cwd: string | null;
  readonly distro?: string | undefined;
}

type ShellTerminal = Pick<TerminalSession, 'id' | 'envKind' | 'exited' | 'root'> & {
  readonly profile?: string | null;
};

/** Shells that quote the same way. `unknown`: only text that means the same in all of them is safe. */
export type ShellFamily = 'posix' | 'powershell' | 'cmd' | 'unknown';

/** A `!cmd` as text for one kind of shell; `null` when a file name in it can't be written safely there. */
export type ShellLine = (shell: ShellFamily) => string | null;

export interface ShellLineOptions {
  /** Opens `<BottomDrawerHost />` at the height it has and shows its terminal tab. */
  readonly openTerminalDrawer: () => void;
  readonly terminals: {
    readonly sessions: () => readonly ShellTerminal[];
    readonly active: () => ShellTerminal | undefined;
    /** The open worktree; without a folder, terminals start in the home folder. */
    readonly place: () => TerminalPlace;
    /** The worktree's own terminal while it is still starting. Reactive. */
    readonly starting: (root: string | null) => Promise<string | null> | null;
    /** Opens a terminal in a worktree and selects it, once for all who ask; `null` when that failed. */
    readonly ensure: (place: TerminalPlace) => Promise<string | null>;
    /** Shows a terminal and puts the keyboard in it. */
    readonly select: (id: string) => void;
    /** Types into this terminal and no other; false when it is gone or didn't take it. */
    readonly sendInput: (data: string, id: string) => Promise<boolean>;
  };
  /** How long a new shell gets to show its prompt before it is typed into. */
  readonly promptDelayMs?: number;
}

/** What ends a typed line: `\r` for Windows ConPTY, `\n` for WSL / POSIX. */
export function terminalLineEnding(
  envKind: 'windows' | 'wsl' | undefined,
  fallback?: 'windows' | 'wsl',
): '\r' | '\n' {
  return (envKind ?? fallback) === 'windows' ? '\r' : '\n';
}

/** How the shell of a terminal quotes. A Windows terminal that hasn't named its shell stays `unknown`. */
export function shellFamily(
  terminal: Pick<ShellTerminal, 'envKind' | 'profile'> | undefined,
): ShellFamily {
  const profile = terminal?.profile;
  if (profile === 'pwsh' || profile === 'powershell') return 'powershell';
  if (profile === 'cmd') return 'cmd';
  return profile || terminal?.envKind === 'wsl' ? 'posix' : 'unknown';
}

/** Where a `!cmd` sent now would go. */
export interface ShellTarget {
  /** Which shell is there. `null`: a new terminal will be opened, whose shell isn't known yet. */
  readonly profile: string | null;
  /** How it quotes; `null` until the terminal runs. */
  readonly family: ShellFamily | null;
  readonly isNew: boolean;
  /** The folder it opened in, which a `cd` since doesn't change; null: the home folder. */
  readonly cwd: string | null;
}

type ShellTerminals = ShellLineOptions['terminals'];

/** The user's own terminal of a worktree: the selected one, else another. */
function terminalOf(
  terminals: Pick<ShellTerminals, 'active' | 'sessions'>,
  root: string | null,
): ShellTerminal | undefined {
  const fits = (session: ShellTerminal | undefined): boolean =>
    session !== undefined && !session.exited && session.root === root;
  const active = terminals.active();
  return fits(active) ? active : terminals.sessions().find(fits);
}

/** The terminal a line sent now goes to; none while one is starting there, since the line waits for that one. */
const nextTerminal = (
  terminals: Pick<ShellTerminals, 'active' | 'sessions' | 'starting'>,
  root: string | null,
): ShellTerminal | undefined =>
  terminals.starting(root) ? undefined : terminalOf(terminals, root);

/** Reads {@link ShellTarget} from the terminals that are open. Reactive, and opens nothing. */
export function shellTargetOf(
  terminals: Pick<ShellTerminals, 'active' | 'sessions' | 'place' | 'starting'>,
): ShellTarget {
  const { cwd } = terminals.place();
  const terminal = nextTerminal(terminals, cwd);
  return {
    profile: terminal?.profile ?? null,
    // The engine says which environment it is once the terminal runs.
    family: terminal?.envKind ? shellFamily(terminal) : null,
    isNew: !terminal,
    cwd,
  };
}

/**
 * @primitive createShellLineRunner (`!cmd` in the composer)
 * @invariants
 * - Types the command into a terminal of the worktree that was open when it was sent: the selected one, else another
 *   of that worktree, else a new one. A terminal that belongs to something else (a dev server, a sign-in, another
 *   project) is never typed in, also when that one is selected by the time a new terminal is ready.
 * - A file name in the line is quoted for the shell of that terminal. One that can't be is not run. The composer warns
 *   about it from `shellTargetOf` and shows why.
 * - A bare `!` only opens the drawer and focuses the terminal; nothing is written.
 * - Commands run in the order they were sent, also while the first terminal is still starting.
 * - Nothing here reaches an agent: the composer clears the line and sends no message. The answer is false when the
 *   line was not typed anywhere, and the composer then puts it back.
 * @consumers `createShellLayout.ts`, `<Composer onShellCommand />`, `packages/ui/test/shell-line.test.tsx`
 */
export function createShellLineRunner(
  options: ShellLineOptions,
): (line: ShellLine) => Promise<boolean> {
  const { terminals } = options;
  let queue: Promise<unknown> = Promise.resolve();
  const type = async (line: ShellLine, place: TerminalPlace): Promise<boolean> => {
    const bare = line('unknown') === '';
    // The drawer opens a first terminal by itself; that one is used, not a second one.
    let id = nextTerminal(terminals, place.cwd)?.id;
    if (id === undefined) {
      id = (await terminals.ensure(place)) ?? undefined;
      if (id === undefined) return bare;
      // Input that arrives before the shell has started reading can get lost.
      if (!bare) await new Promise((r) => setTimeout(r, options.promptDelayMs ?? 350));
    }
    // Another project may be open by now: the keyboard stays there.
    if (terminals.place().cwd === place.cwd) terminals.select(id);
    if (bare) return true;
    const terminal = terminals.sessions().find((session) => session.id === id);
    const command = line(shellFamily(terminal));
    if (command === null) return false;
    const ending = terminalLineEnding(terminal?.envKind, place.distro ? 'wsl' : 'windows');
    return terminals.sendInput(`${command}${ending}`, id);
  };
  return (line) => {
    options.openTerminalDrawer();
    const place = terminals.place();
    const typed = queue.then(() => type(line, place)).catch(() => false);
    queue = typed;
    return typed;
  };
}

interface BoundShell {
  readonly run: (line: ShellLine) => Promise<boolean>;
  readonly target?: (() => ShellTarget) | undefined;
}
/** Set once while the window starts, before there is a composer; what `target` reads is reactive. */
let bound: BoundShell | null = null;

/** Says what runs a `!cmd` in this window, and where. Returns a disposer. */
export function bindShellLineRunner(
  run: (line: ShellLine) => Promise<boolean>,
  target?: () => ShellTarget,
): () => void {
  const mine: BoundShell = { run, target };
  bound = mine;
  return () => {
    if (bound === mine) bound = null;
  };
}

/** Where a `!cmd` sent now would go; `null` when nothing runs one in this window. */
export const shellTarget = (): ShellTarget | null => bound?.target?.() ?? null;

/** Runs a `!cmd` in the terminal drawer; false when it was not typed there. */
export function runShellLine(line: ShellLine): Promise<boolean> {
  return bound?.run(line) ?? Promise.resolve(false);
}
