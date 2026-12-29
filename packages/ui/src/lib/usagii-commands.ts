import { isSwitchedOn, type SwitchList } from '@usagii/shared';
import type { CatalogKey } from '../i18n/types';
import type { SlashCommandGroup, SlashCommandRegistry } from '../registries/slashCommandRegistry';

/** The commands that come with the app, as Settings lists them. `/spawn:` stands for one per subagent role. */
export const USAGII_COMMANDS: readonly {
  readonly id: string;
  readonly name: string;
  readonly descriptionKey: CatalogKey;
}[] = [
  { id: 'automate', name: 'automate', descriptionKey: 'slash.automate.description' },
  { id: 'compact', name: 'compact', descriptionKey: 'slash.compact.description' },
  { id: 'rewind', name: 'rewind', descriptionKey: 'slash.rewind.description' },
  { id: 'sh', name: 'sh', descriptionKey: 'slash.sh.description' },
  { id: 'spawn', name: 'spawn:role', descriptionKey: 'slash.spawn.description' },
];

/** Normalizes a slash command token (`spawn:explore`, `spawn:`, `compact`) to its settings switch key. */
export function commandSwitchKey(command: string): string {
  const lower = command.trim().toLowerCase();
  return lower === 'spawn' || lower.startsWith('spawn:') ? 'spawn' : lower;
}

/** Filters a slash command registry using the `commands` switch-list setting. */
export function bindCommandSwitchFilter(
  registry: SlashCommandRegistry,
  switches: () => SwitchList,
): () => void {
  return registry.setFilter((entry) => isSwitchedOn(switches(), commandSwitchKey(entry.command)));
}

/** The heading of the app's own commands in the `/` menu; a higher `order` puts entries further down under it. */
export const usagiiSlashGroup = (t: (key: CatalogKey) => string, order = 0): SlashCommandGroup => ({
  id: 'usagii',
  label: () => t('slash.group.usagii'),
  order,
});
