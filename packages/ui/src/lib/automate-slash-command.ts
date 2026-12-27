import type { CatalogKey } from '../i18n/types';
import type { SlashCommandRegistry } from '../registries/slashCommandRegistry';
import { usagiiSlashGroup } from './usagii-commands';

/**
 * @primitive bindAutomateSlashCommand
 * @invariants `/automate <request>` is a normal message that points the agent to the `uraura-automations` skill. The
 * agent answers with a proposal; the command itself changes nothing.
 * @consumers `AppShell.tsx`
 */
export function bindAutomateSlashCommand(options: {
  readonly registry: SlashCommandRegistry;
  readonly sendPrompt: (prompt: string) => unknown;
  readonly t: (key: CatalogKey) => string;
}): () => void {
  return options.registry.register({
    id: 'builtin:automate',
    command: 'automate',
    group: usagiiSlashGroup(options.t),
    description: () => options.t('slash.automate.description'),
    glyph: '⟳',
    acceptsArgs: true,
    run: ({ args }) => {
      const request = args.trim() || 'Ask me what I want to automate.';
      options.sendPrompt(`Use the uraura-automations skill: ${request}`);
    },
  });
}
