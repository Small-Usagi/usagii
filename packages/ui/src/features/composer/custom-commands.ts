import { type SlashCommandDef, templateTakesArguments } from '@usagii/shared';
import type { CommandCall } from '../../lib/command-runner';
import type {
  SlashCommandGroup,
  SlashCommandRegistration,
  SlashCommandRegistry,
} from '../../registries/slashCommandRegistry';

export interface BindCustomSlashCommandsOptions {
  /** Fills in the command and sends the result as a normal prompt. */
  readonly run: (def: SlashCommandDef, call: CommandCall) => void;
  readonly groups: {
    readonly custom: SlashCommandGroup;
    readonly workflow: SlashCommandGroup;
  };
}

/** Converts one engine `SlashCommandDef` (custom `/command` or saved workflow) to a registration. */
export function customCommandRegistration(
  def: SlashCommandDef,
  options: BindCustomSlashCommandsOptions,
): SlashCommandRegistration {
  const hasArgs =
    (def.argumentsSchema?.length ?? 0) > 0 || templateTakesArguments(def.template ?? '');
  return {
    id: `custom:${def.source}:${def.name}`,
    command: def.name,
    group: def.group
      ? { id: `custom:${def.group}`, label: () => def.group ?? '', order: 19 }
      : def.source === 'workflow'
        ? options.groups.workflow
        : options.groups.custom,
    glyph: def.source === 'workflow' ? '⇢' : '/',
    tone: 'accent',
    ...(def.description ? { description: () => def.description ?? '' } : {}),
    ...(hasArgs ? { acceptsArgs: true } : {}),
    ...(def.argumentsSchema?.length ? { argumentsSchema: def.argumentsSchema } : {}),
    run: ({ args, text, values, reopen }) => {
      if (!def.template?.trim()) return false;
      options.run(def, {
        args,
        text,
        ...(values ? { values } : {}),
        ...(reopen ? { reopen } : {}),
      });
      return true;
    },
  };
}

/**
 * Registers custom `/commands` and saved workflows (from the engine's `loadSlashCommands`) into the
 * composer `/` registry. Commands with declared arguments open the inline arguments bar; the
 * filled-in template goes out as a normal prompt. Returns a disposer removing exactly these entries.
 */
export function bindCustomSlashCommands(
  registry: SlashCommandRegistry,
  defs: readonly SlashCommandDef[],
  options: BindCustomSlashCommandsOptions,
): () => void {
  return registry.registerMany(defs.map((def) => customCommandRegistration(def, options)));
}
