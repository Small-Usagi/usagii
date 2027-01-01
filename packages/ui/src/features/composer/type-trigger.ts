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
  const { parts } = draft;
  let index = caret?.partIndex ?? (parts[0]?.kind === 'text' ? 0 : parts.length - 1);
  let offset = caret?.offset;
  if (caret && !offset && parts[index]?.kind !== 'text' && parts[index - 1]?.kind === 'text') {
    // In front of a chip is also the end of the text before it.
    index -= 1;
    offset = undefined;
  }
  const part = parts[index];
  if (part?.kind === 'text') {
    const at = Math.max(0, Math.min(offset ?? part.text.length, part.text.length));
    const before = part.text.slice(0, at);
    const typed = before && !/\s$/.test(before) ? ` ${prefix}` : prefix;
    const next = setTextPart(draft, part.id, `${before}${typed}${part.text.slice(at)}`);
    return { draft: next, partId: part.id, partIndex: index, offset: at + typed.length };
  }
  const next = insertTextAt(draft, prefix, caret);
  const partIndex = next.parts.findIndex((one, i) => one !== parts[i]);
  const added = next.parts[partIndex];
  return added ? { draft: next, partId: added.id, partIndex, offset: prefix.length } : null;
}
