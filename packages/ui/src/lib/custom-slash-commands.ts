import { createEffect, untrack } from 'solid-js';
import { bindCustomSlashCommands } from '../features/composer/custom-commands';
import type { CatalogKey } from '../i18n/types';
import type { SlashCommandRegistry } from '../registries/slashCommandRegistry';
import type { AppRpc } from './app-rpc';
import type { CommandRunner } from './command-runner';

export interface CustomSlashCommandOptions {
  readonly registry: SlashCommandRegistry;
  readonly rpc: AppRpc;
  /** Root of the open chat's project, not of the repo the side panels show; null for none. */
  readonly project: () => string | null;
  /** Whether the draft starts with a slash, so the menu is about to be used. */
  readonly typingCommand: () => boolean;
  readonly run: CommandRunner['run'];
  readonly t: (key: CatalogKey) => string;
}

/**
 * @primitive bindAppCustomSlashCommands
 * @invariants
 * - Reads the user's own commands and those of the open chat's project from the engine (`commands.list`) and
 *   registers them in the composer's `/` registry; reloads on `commands.changed`, after a reconnect, and when the project changes.
 * - Files in a repo are not watched, so the list is also read again when the user starts typing a command.
 * - Every reload replaces exactly its own registrations, so a command that was deleted disappears. An unchanged
 *   list is left alone, which keeps the row the user picked. Another project's commands go at once, before the
 *   new list arrives.
 * @consumers `AppShell.tsx`
 */
export function bindAppCustomSlashCommands(options: CustomSlashCommandOptions): () => void {
  let unbind: (() => void) | undefined;
  let shown = '';
  let shownFor: string | null = null;
  const clear = (): void => {
    unbind?.();
    unbind = undefined;
    shown = '';
  };
  let alive = true;
  let seq = 0;
  const load = (project: string | null): void => {
    const mine = ++seq;
    if (project !== shownFor) {
      clear();
      shownFor = project;
    }
    void options.rpc.call('commands.list', project ? { project } : {}).then(
      ({ commands }) => {
        if (!alive || mine !== seq) return;
        const next = JSON.stringify(commands);
        if (next === shown) return;
        clear();
        shown = next;
        unbind = bindCustomSlashCommands(options.registry, commands, {
          run: options.run,
          groups: {
            custom: { id: 'custom', label: () => options.t('slash.group.custom'), order: 20 },
            workflow: {
              id: 'workflow',
              label: () => options.t('slash.group.workflow'),
              order: 21,
            },
          },
        });
      },
      () => undefined,
    );
  };
  createEffect(
    () => options.project(),
    (project) => {
      load(project);
    },
  );
  createEffect(
    () => options.typingCommand(),
    (typing) => {
      if (typing) load(untrack(options.project));
    },
  );
  const stopChanges = options.rpc.on('commands.changed', () => load(options.project()));
  const stopReconnect = options.rpc.onReconnect(() => load(options.project()));
  return () => {
    alive = false;
    stopChanges();
    stopReconnect();
    clear();
  };
}
