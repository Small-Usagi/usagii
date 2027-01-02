/**
 * @primitive Frozen GenUI tier prompt builder (engine service).
 * @invariants
 * - Derives core signatures directly from `OPENUI_GENUI_LIBRARY.toSpec().components` so both
 *   `FRONTIER` and `GUIDED` stay byte-identical across turns and never drift.
 * - Reuses the single `CHART_SIG` constant in both `FRONTIER` and `GUIDED` so numeric graphs,
 *   charts, and trends route to ```` ```openui Chart(...) ```` rather than `Diagram` /
 *   `render_diagram`.
 * @consumers `packages/engine/src/genui/catalog-compiler.ts`
 */

const CORE_OPENUI_NAMES = [
  'Stack',
  'Card',
  'Choice',
  'Form',
  'Table',
  'Tabs',
  'Diagram',
  'KeyValueCard',
] as const;

const CHART_SIG =
  'Chart(title?:str,kind:"bar"|"line"|"donut"|"radar",labels:str[],series:{name:str,values:num[],tone?}[])';

const compactSig = (s: string) =>
  s
    .replaceAll(': string', ':str')
    .replaceAll(': number', ':num')
    .replaceAll(': boolean', ':bool')
    .replaceAll(' | ', '|')
    .replaceAll(', ', ',')
    .replaceAll(': ', ':')
    .replaceAll(':any[]', '')
    .replaceAll(':any', '');

/** Build frozen `FRONTIER` and `GUIDED` catalog prompt blocks from OpenUI spec components. */
export function buildGenUiPrompts(
  components: Readonly<Record<string, { readonly signature?: string }>>,
): { readonly frontier: string; readonly guided: string } {
  const coreSignatures = CORE_OPENUI_NAMES.map((n) => components[n]?.signature)
    .filter((s): s is string => Boolean(s))
    .map(compactSig)
    .join(';');
  const extraNames = Object.keys(components)
    .filter((n) => n !== 'Chart' && !(CORE_OPENUI_NAMES as readonly string[]).includes(n))
    .join(', ');
  const frontier = `\`\`\`openui (no ASCII/HTML): root=Comp(...), $v=val. Graphs/charts/trends: ${CHART_SIG}. Flows/seq/ER only: Diagram. Compare: Table/Card. Ex: root=Choice("Q",[{id:"a",label:"A"}]). ${coreSignatures}. More: ${extraNames}. Sparse badge: :badge[Txt]{tone}.`;
  // Tool names are referenced name-agnostically: on ACP harnesses the same tools arrive through the
  // `usagii-subagents` MCP server and the harness may prefix them (e.g. `mcp__usagii-subagents__`).
  const guided = `Must use ask_user_choice if a decision blocks; request_user_form for multi-input; render_diagram ONLY for flow/seq/ER (never graphs/charts). For graphs/charts/trends emit \`\`\`openui ${CHART_SIG}, Table or Card. MCP prefix: usagii-subagents. No prose questions/ASCII/HTML. Choice/Form block; Diagram renders now. Stable IDs, named fields. Never invent answers.`;
  return { frontier, guided };
}
