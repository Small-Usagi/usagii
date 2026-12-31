import type { TerminalSession } from '../features/terminal/terminalSessions';

type ShellTerminal = Pick<TerminalSession, 'id' | 'envKind' | 'exited' | 'root'>;

export interface ShellLineOptions {
  /** Opens `<BottomDrawerHost />` at the height it has and shows its terminal tab. */
  readonly openTerminalDrawer: () => void;
  readonly terminals: {
    readonly sessions: () => readonly ShellTerminal[];
    readonly active: () => ShellTerminal | undefined;
    /** The first terminal of the open worktree while it is still starting. */
    readonly starting: () => Promise<string | null> | null;
    /** Opens a terminal in the open worktree and selects it, once for all who ask; `null` when that failed. */
    readonly ensure: () => Promise<string | null>;
    /** The kind of shell a terminal has while the engine hasn't told yet. */
    readonly defaultEnvKind?: () => 'windows' | 'wsl';
    /** Shows a terminal and puts the keyboard in it. */
    readonly select: (id: string) => void;
    /** Types into the selected terminal. */
    readonly sendInput: (data: string) => void;
  };
  /** The open worktree; `null` for none, where terminals start in the home folder. */
  readonly worktree: () => string | null;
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

/**
 * @primitive createShellLineRunner (`!cmd` in the composer)
 * @invariants
 * - Types the command into a terminal of the open worktree: the selected one, else another of that worktree, else a
 *   new one. A terminal that belongs to something else (a dev server, a sign-in, another project) is never typed in.
 * - A bare `!` only opens the drawer and focuses the terminal; nothing is written.
 * - Commands run in the order they were sent, also while the first terminal is still starting.
 * - Nothing here reaches an agent: the composer clears the line and sends no message.
 * @consumers `createShellLayout.ts`, `<Composer onShellCommand />`, `packages/ui/test/shell-line.test.tsx`
 */
export function createShellLineRunner(options: ShellLineOptions): (command: string) => void {
  const { terminals } = options;
  const usable = (): ShellTerminal | undefined => {
    const root = options.worktree();
    const fits = (session: ShellTerminal | undefined): boolean =>
      session !== undefined && !session.exited && session.root === root;
    const active = terminals.active();
    return fits(active) ? active : terminals.sessions().find(fits);
  };
  let queue: Promise<void> = Promise.resolve();
  return (command) => {
    options.openTerminalDrawer();
    queue = queue
      .then(async () => {
        // The drawer opens a first terminal by itself; that one is used, not a second one.
        let id = terminals.starting() ? undefined : usable()?.id;
        if (id === undefined) {
          id = (await terminals.ensure()) ?? undefined;
          if (id === undefined) return;
          // Input that arrives before the shell has started reading can get lost.
          if (command) await new Promise((r) => setTimeout(r, options.promptDelayMs ?? 350));
        }
        terminals.select(id);
        if (!command) return;
        const kind = terminals.sessions().find((session) => session.id === id)?.envKind;
        terminals.sendInput(`${command}${terminalLineEnding(kind, terminals.defaultEnvKind?.())}`);
      })
      .catch(() => undefined);
  };
}

let bound: ((command: string) => void) | null = null;

/** Says what runs a `!cmd` in this window. Returns a disposer. */
export function bindShellLineRunner(run: (command: string) => void): () => void {
  bound = run;
  return () => {
    if (bound === run) bound = null;
  };
}

/** Runs a `!cmd` in the terminal drawer; does nothing where there is none. */
export function runShellLine(command: string): void {
  bound?.(command);
}
