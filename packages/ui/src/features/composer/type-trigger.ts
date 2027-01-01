import {
  type DraftPosition,
  insertTextAt,
  type OrderedDraftState,
  setTextPart,
} from '../../lib/ordered-draft';

interface TypedTrigger {
  readonly draft: OrderedDraftState;
  /** The text the sign went into, and the caret right after the sign. */
  readonly partId: string;
  readonly partIndex: number;
  readonly offset: number;
}

/**
 * Types a sign at `caret` (after a space where it needs one), also between two chips. Without a caret it goes into the
 * first text, or to the end of a draft that starts with a chip.
 */
export function typeTrigger(
  draft: OrderedDraftState,
  caret: DraftPosition | undefined,
  prefix: '@' | '$' | '#',
): TypedTrigger | null {
  const index = caret?.partIndex ?? 0;
  const part = draft.parts[index];
  if (part?.kind === 'text') {
    const at = Math.max(0, Math.min(caret?.offset ?? part.text.length, part.text.length));
    const before = part.text.slice(0, at);
    const typed = before && !/\s$/.test(before) ? ` ${prefix}` : prefix;
    const next = setTextPart(draft, part.id, `${before}${typed}${part.text.slice(at)}`);
    return { draft: next, partId: part.id, partIndex: index, offset: at + typed.length };
  }
  const next = insertTextAt(draft, prefix, caret);
  const partIndex = next.parts.findIndex((one, i) => one !== draft.parts[i]);
  const into = next.parts[partIndex];
  if (into?.kind !== 'text') return null;
  // Right after a text it joins that text.
  const was = draft.parts[partIndex];
  const offset = (was?.kind === 'text' && was.id === into.id ? was.text.length : 0) + 1;
  return { draft: next, partId: into.id, partIndex, offset };
}
