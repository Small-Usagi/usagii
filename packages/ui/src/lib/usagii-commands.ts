import type { CatalogKey } from '../i18n/types';
import type { SlashCommandGroup } from '../registries/slashCommandRegistry';

/** The commands that come with the app, as Settings lists them. `/spawn:` stands for one per subagent role. */
export const USAGII_COMMANDS: readonly {
  readonly name: string;
  readonly descriptionKey: CatalogKey;
}[] = [
  { name: 'compact', descriptionKey: 'slash.compact.description' },
  { name: 'rewind', descriptionKey: 'slash.rewind.description' },
  { name: 'sh', descriptionKey: 'slash.sh.description' },
  { name: 'spawn:role', descriptionKey: 'slash.spawn.description' },
  { name: 'sync-checklist', descriptionKey: 'slash.syncChecklist.description' },
];

/** The heading of the app's own commands in the `/` menu; a higher `order` puts entries further down under it. */
export const usagiiSlashGroup = (t: (key: CatalogKey) => string, order = 0): SlashCommandGroup => ({
  id: 'usagii',
  label: () => t('slash.group.usagii'),
  order,
});
