import type { ToastTone } from '../components/primitives/shared';
import type { CatalogKey } from '../i18n/types';
import type { SlashCommandRegistry } from '../registries/slashCommandRegistry';
import type { PayloadOf } from './engine-ipc';
import { usagiiSlashGroup } from './usagii-commands';

/** Why nothing was shortened, for the reasons that are not a failure. */
const REASON_KEYS: Readonly<Record<string, CatalogKey>> = {
  already_compacting: 'slash.compact.busy',
  too_few_turns: 'slash.compact.nothing',
  already_up_to_date: 'slash.compact.nothing',
};

export interface CompactSlashCommandOptions {
  readonly registry: SlashCommandRegistry;
  readonly activeThreadId: () => string | null;
  /** Null when it failed or another one is running. */
  readonly compact: (threadId: string) => Promise<PayloadOf<'context.compact.result'> | null>;
  readonly busy: () => boolean;
  readonly t: (key: CatalogKey) => string;
  readonly notify: (tone: ToastTone, message: string) => void;
}

/**
 * @primitive bindCompactSlashCommand
 * @invariants
 * - `/compact` shortens the open chat, like the button next to a model switch, and is never sent as a prompt.
 * - Success shows in the timeline; a toast only says why nothing happened.
 * @consumers `AppShell.tsx`
 */
export function bindCompactSlashCommand(options: CompactSlashCommandOptions): () => void {
  const { t, notify } = options;
  return options.registry.register({
    id: 'builtin:compact',
    command: 'compact',
    group: usagiiSlashGroup(t),
    description: () => t('slash.compact.description'),
    glyph: '↧',
    run: async () => {
      const threadId = options.activeThreadId();
      if (!threadId) return notify('info', t('slash.compact.nothing'));
      if (options.busy()) return notify('info', t('slash.compact.busy'));
      const result = await options.compact(threadId);
      if (result?.compacted) return;
      const known = REASON_KEYS[result?.reason ?? ''];
      notify(known ? 'info' : 'error', t(known ?? 'slash.compact.failed'));
    },
  });
}
