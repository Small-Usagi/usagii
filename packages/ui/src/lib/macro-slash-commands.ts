import type { MacroDescriptor } from '@usagii/shared';
import { createEffect } from 'solid-js';
import type {
  SlashCommandGroup,
  SlashCommandRegistration,
  SlashCommandRegistry,
} from '../registries/slashCommandRegistry';

export const MACRO_SLASH_NAMESPACE = 'macro' as const;

export interface BindMacroSlashCommandsOptions {
  readonly registry: SlashCommandRegistry;
  /** Reactive accessor of discovered repo/global macros from `script:listMacros`. */
  readonly macros: () => readonly MacroDescriptor[];
  /** Runs the selected macro via `script:runMacro` (0 LLM tokens). */
  readonly runMacro: (name: string, args: string) => unknown;
  /** Optional handler when user submits an unknown `/macro:<unknown>` token. */
  readonly onUnknownMacro?: (name: string) => void;
  /** Optional group label override. */
  readonly groupLabel?: () => string;
}

const macroGroup = (label?: () => string): SlashCommandGroup => ({
  id: MACRO_SLASH_NAMESPACE,
  label: label ?? (() => 'Macros'),
  order: 15,
});

/**
 * Registers discovered `/macro:<name>` entries onto `SlashCommandRegistry` (reactive to macro list
 * changes) so the composer `/` trigger popover autocompletes repo & global macros with their
 * 1-line JSDoc descriptions and dispatches `script:runMacro` with 0 LLM tokens.
 */
export function bindMacroSlashCommands(options: BindMacroSlashCommandsOptions): void {
  const group = macroGroup(options.groupLabel);

  createEffect(
    () => options.macros(),
    (macros) => {
      const registrations: SlashCommandRegistration[] = macros.map((macro) => ({
        id: `macro:${macro.name}`,
        command: `${MACRO_SLASH_NAMESPACE}:${macro.name}`,
        group,
        description: () => macro.description || `Run local macro ${macro.name}`,
        detail: () => (macro.source === 'repo' ? 'repo' : 'global'),
        glyph: '⚡',
        tone: 'accent',
        acceptsArgs: true,
        run: (invocation) => {
          void options.runMacro(macro.name, invocation.args.trim());
          return true;
        },
      }));

      // Catch-all so mistyped `/macro:unknown` is never sent as a raw LLM prompt.
      registrations.push({
        id: 'macro:__catchall__',
        command: `${MACRO_SLASH_NAMESPACE}:`,
        group,
        hidden: true,
        matchPrefix: true,
        run: (invocation) => {
          const match = /^\s*[/／]macro:(\S*)/i.exec(invocation.text);
          const name = match?.[1] ?? '';
          if (name) options.onUnknownMacro?.(name);
          return true;
        },
      });

      return options.registry.registerMany(registrations);
    },
  );
}
