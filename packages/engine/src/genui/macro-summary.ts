import type { UiMacro } from '@usagii/shared';

type InteractiveMacro = Extract<
  UiMacro,
  { type: 'Choice' | 'Form' | 'PagedPrompt' | 'SecretInput' }
>;

/**
 * Whether a card's note drawer offers files. Only a `Choice` with `allowCustomAnswer` does (the UI
 * turns the note's attachment strip on for it alone); `PagedPrompt` takes files per text page.
 */
export function cardOffersNoteFiles(macro: InteractiveMacro): boolean {
  return macro.type === 'Choice' && macro.props.allowCustomAnswer === true;
}

/** The heading of an interactive GenUI card, whatever its kind calls it. */
export function macroQuestion(macro: InteractiveMacro): string {
  const props = macro.props as Readonly<Record<string, unknown>>;
  for (const key of ['q', 'question', 'title', 'label', 'prompt']) {
    const text = props[key];
    if (typeof text === 'string' && text.trim()) return text.trim();
  }
  return '';
}

/** Compact secondary preview line for an interactive card (options, fields, or description). */
export function macroAttentionDetail(macro: InteractiveMacro): string | undefined {
  if (macro.type === 'Choice') {
    const labels = macro.props.opts
      .map((opt) => opt.label.trim())
      .filter((label) => label.length > 0)
      .slice(0, 4);
    if (labels.length > 0) return labels.join(' · ').slice(0, 320);
  }
  if (macro.type === 'Form') {
    const labels = macro.props.fields
      .map((field) => field.label.trim())
      .filter((label) => label.length > 0)
      .slice(0, 4);
    if (labels.length > 0) return labels.join(' · ').slice(0, 320);
  }
  if (macro.type === 'PagedPrompt') {
    const first = macro.props.pages[0]?.question?.trim();
    if (first) return first.slice(0, 320);
  }
  if (macro.type === 'SecretInput') {
    const desc = macro.props.description?.trim() || macro.props.envVar?.trim();
    if (desc) return desc.slice(0, 320);
  }
  return undefined;
}

/** Collects pending question summaries for a single thread from the coordinator's active map. */
export function collectPendingQuestions(
  entries: Iterable<{
    readonly threadId: string;
    readonly blockId: string;
    readonly macro: InteractiveMacro;
    readonly settled: boolean;
  }>,
  threadId: string,
): readonly { readonly blockId: string; readonly title: string; readonly detail?: string }[] {
  const out: { readonly blockId: string; readonly title: string; readonly detail?: string }[] = [];
  for (const entry of entries) {
    if (entry.threadId !== threadId || entry.settled) continue;
    const detail = macroAttentionDetail(entry.macro);
    out.push({
      blockId: entry.blockId,
      title: macroQuestion(entry.macro),
      ...(detail ? { detail } : {}),
    });
  }
  return out;
}
