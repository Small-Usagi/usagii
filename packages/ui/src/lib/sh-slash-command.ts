import type { CatalogKey, CatalogParams } from '../i18n/types';
import type { SlashCommandRegistry } from '../registries/slashCommandRegistry';

export interface ShTerminalSessionLike {
  readonly id: string;
  readonly envKind?: 'windows' | 'wsl';
  readonly screen?: { readonly focus: () => void };
}

export interface ShTerminalSessionsLike {
  readonly active: () => ShTerminalSessionLike | undefined;
  readonly create: () => Promise<string | null>;
  readonly sendInput: (data: string) => void;
}

export interface BindShSlashCommandOptions {
  readonly registry: SlashCommandRegistry;
  /** Opens `<BottomDrawerHost />` (preserving `savedTerminalHeight`) and selects its terminal tab. */
  readonly openTerminalDrawer: () => void;
  readonly terminalSessions: ShTerminalSessionsLike;
  /** Optional fallback hint when an active session has no resolved `envKind` yet. */
  readonly getDefaultEnvKind?: () => 'windows' | 'wsl';
  readonly t: (key: CatalogKey, params?: CatalogParams) => string;
}

/**
 * Resolves the line ending for a terminal session: `\r` for Windows ConPTY, `\n` for WSL / POSIX.
 */
export function terminalLineEnding(
  envKind: 'windows' | 'wsl' | undefined,
  fallback?: 'windows' | 'wsl',
): '\r' | '\n' {
  const effective = envKind ?? fallback;
  return effective === 'windows' ? '\r' : '\n';
}

/**
 * @primitive bindShSlashCommand (`packages/ui/src/lib/sh-slash-command.ts`)
 * @invariants
 * - Registers `/sh` on `SlashCommandRegistry` so `/sh` and `/sh <command>` are always consumed
 *   locally by the composer and never sent as an LLM prompt.
 * - Opens `<BottomDrawerHost />` via `openTerminalDrawer()` (preserving `savedTerminalHeight`),
 *   focuses the active terminal session (or spawns one if none exists), and writes `<command>`
 *   terminated with the session's line ending (`\r` on Windows ConPTY, `\n` on WSL/POSIX).
 * - When `<command>` is empty, opens and focuses the bottom terminal drawer without writing input.
 * @consumers `AppShell.tsx`, `sh-slash-command.test.tsx`
 */
export function bindShSlashCommand(options: BindShSlashCommandOptions): () => void {
  return options.registry.register({
    id: 'builtin:sh',
    command: 'sh',
    group: {
      id: 'commands',
      label: () => options.t('slash.group.commands'),
      order: 0,
    },
    description: () => options.t('slash.sh.description'),
    glyph: '>',
    acceptsArgs: true,
    run: ({ args }) => {
      options.openTerminalDrawer();
      const command = args.trim();
      void (async () => {
        let session = options.terminalSessions.active();
        if (!session) {
          await options.terminalSessions.create();
          session = options.terminalSessions.active();
        }
        if (!command) {
          session?.screen?.focus();
          return;
        }
        const eol = terminalLineEnding(session?.envKind, options.getDefaultEnvKind?.());
        options.terminalSessions.sendInput(`${command}${eol}`);
      })();
      return true;
    },
  });
}
