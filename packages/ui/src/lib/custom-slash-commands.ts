import { createEffect } from 'solid-js';
import { bindCustomSlashCommands } from '../features/composer/custom-commands';
import type { CatalogKey } from '../i18n/types';
import type { SlashCommandRegistry } from '../registries/slashCommandRegistry';
import type { AppRpc } from './app-rpc';

export interface CustomSlashCommandOptions {
  readonly registry: SlashCommandRegistry;
  readonly rpc: AppRpc;
  /** Root of the project whose commands are listed too; null for none. */
  readonly project: () => string | null;
  readonly sendPrompt: (prompt: string) => unknown;
  readonly t: (key: CatalogKey) => string;
}

/**
 * @primitive bindAppCustomSlashCommands
 * @invariants
 * - Reads the user's own commands and the open project's from the engine (`commands.list`) and registers them in
 *   the composer's `/` registry; reloads on `commands.changed`, after a reconnect, and when the project changes.
 * - Every reload replaces exactly its own registrations, so a command that was deleted disappears.
 * @consumers `AppShell.tsx`
 */
export function bindAppCustomSlashCommands(options: CustomSlashCommandOptions): () => void {
  let unbind: (() => void) | undefined;
  let alive = true;
  let seq = 0;
  const load = (project: string | null): void => {
    const mine = ++seq;
    void options.rpc.call('commands.list', project ? { project } : {}).then(
      ({ commands }) => {
        if (!alive || mine !== seq) return;
        unbind?.();
        unbind = bindCustomSlashCommands(options.registry, commands, {
          onSendPrompt: options.sendPrompt,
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
  const stopChanges = options.rpc.on('commands.changed', () => load(options.project()));
  const stopReconnect = options.rpc.onReconnect(() => load(options.project()));
  return () => {
    alive = false;
    stopChanges();
    stopReconnect();
    unbind?.();
    unbind = undefined;
  };
}
