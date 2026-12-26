import type {
  SlashCommandArgumentSpec,
  SlashCommandRegistry,
} from '../../registries/slashCommandRegistry';

/** A command's arguments as a usage line: `<number> [focus]` (required in angle brackets). */
export function formatSlashArguments(specs: readonly SlashCommandArgumentSpec[]): string {
  return specs.map((spec) => (spec.required ? `<${spec.name}>` : `[${spec.name}]`)).join(' ');
}

/**
 * The ghost hint shown after a typed command: the arguments still to type, so `/review:pr` reads
 * `/review:pr <number> [focus]` and `/review:pr 12` reads `/review:pr 12 [focus]`. Nothing while the
 * arguments bar is open (its fields say the same), for a command with no declared arguments, or once
 * every argument has a value.
 */
export function slashArgumentHint(
  registry: SlashCommandRegistry,
  text: string,
  barOpen: boolean,
): string | undefined {
  if (barOpen || text.includes('\n')) return undefined;
  const resolved = registry.resolve(text);
  const specs = resolved?.entry.argumentsSchema ?? [];
  if (!resolved || specs.length === 0) return undefined;
  const typed = resolved.args.split(/\s+/).filter(Boolean).length;
  const rest = formatSlashArguments(specs.slice(typed));
  if (!rest) return undefined;
  return /\s$/.test(text) ? rest : ` ${rest}`;
}
