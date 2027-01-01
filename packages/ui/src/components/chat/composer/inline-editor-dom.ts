import type { DraftPart, DraftPosition } from '../../../lib/ordered-draft';

/**
 * DOM <-> draft mapping for the composer's inline editor: one `contenteditable` box where text
 * and chips (attached sessions, files, PRs, images) sit in one flow, in the draft's part order.
 *
 * - A text part is one text node (`white-space: pre-wrap`, so `\n` is a line break).
 * - A text part that carries a Git line comment (`diffReference`) is an editable span carrying
 *   `data-text-part`, so it reads back as the same part, with its comment, after typing.
 * - Any other part is one `contenteditable="false"` element carrying `data-draft-part`.
 * - A trailing `<br data-trailing>` keeps an ending newline (or an empty box) one line tall; it is
 *   never read back as text.
 *
 * Reading back walks the box in order: text nodes and `<br>` become text, block elements the
 * browser may insert start a new line, and a chip element maps back to its part by id.
 */

export const CHIP_ATTR = 'data-draft-part';
export const TRAILING_ATTR = 'data-trailing';
/** An editable span holding one text part that must keep its identity (a Git line comment). */
export const TEXT_PART_ATTR = 'data-text-part';

/** What the editor shows, read back as parts, plus the caret if it is inside the editor. */
export interface ReadBack {
  readonly parts: DraftPart[];
  readonly caret: DraftPosition | null;
  /** The caret as a linear offset: text characters count one each, a chip counts one. */
  readonly linearCaret: number | null;
}

const BLOCK_TAGS = new Set(['DIV', 'P', 'LI']);

/** Linear length of a part list: text characters, plus one per chip. */
export function linearLength(parts: readonly DraftPart[]): number {
  let total = 0;
  for (const part of parts) total += part.kind === 'text' ? part.text.length : 1;
  return total;
}

/** Converts a linear offset into a part position (chips count one). */
export function positionAtLinear(parts: readonly DraftPart[], linear: number): DraftPosition {
  let left = Math.max(0, linear);
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (!part) continue;
    const size = part.kind === 'text' ? part.text.length : 1;
    if (part.kind === 'text' && left <= size) return { partIndex: i, offset: left };
    if (part.kind !== 'text' && left === 0) return { partIndex: i, offset: 0 };
    left -= size;
  }
  return { partIndex: parts.length, offset: 0 };
}

/**
 * Reads the editor back into parts. `known` maps chip ids to their current parts; a chip whose id
 * is unknown is dropped. Text runs reuse the ids of the current text parts in order.
 */
export function readEditor(
  root: HTMLElement,
  known: readonly DraftPart[],
  selection: { readonly node: Node; readonly offset: number } | null,
): ReadBack {
  const byId = new Map(known.map((part) => [part.id, part] as const));
  const textIds = known
    .filter((part) => part.kind === 'text' && !part.diffReference)
    .map((part) => part.id);
  const parts: DraftPart[] = [];
  let run = '';
  let linearBefore = 0;
  let caret: DraftPosition | null = null;
  let linearCaret: number | null = null;

  const markCaret = (): void => {
    if (caret) return;
    caret = { partIndex: parts.length, offset: run.length };
    linearCaret = linearBefore + run.length;
  };
  const flush = (): void => {
    if (run.length === 0) return;
    parts.push({ id: textIds.shift() ?? '', kind: 'text', text: run });
    linearBefore += run.length;
    run = '';
  };
  const lineBreak = (): void => {
    run += '\n';
  };

  // Deleting the last character makes the browser put a `<br>` of its own in the box; a typed newline is text.
  const holdsNothing =
    !root.textContent &&
    !root.querySelector(`[${CHIP_ATTR}]`) &&
    root.querySelectorAll('br').length < 2;

  const walk = (node: Node): void => {
    const children = Array.from(node.childNodes);
    for (let i = 0; i < children.length; i += 1) {
      if (selection && selection.node === node && selection.offset === i) markCaret();
      const child = children[i];
      if (!child) continue;
      if (child.nodeType === 3) {
        const text = child.textContent ?? '';
        if (selection && selection.node === child) {
          const before = run.length;
          run += text;
          if (!caret) {
            caret = { partIndex: parts.length, offset: before + selection.offset };
            linearCaret = linearBefore + before + selection.offset;
          }
        } else {
          run += text;
        }
        continue;
      }
      if (!(child instanceof HTMLElement)) continue;
      const chipId = child.getAttribute(CHIP_ATTR);
      if (chipId !== null) {
        const part = byId.get(chipId);
        if (!part) continue;
        flush();
        parts.push(part);
        linearBefore += 1;
        continue;
      }
      const textPartId = child.getAttribute(TEXT_PART_ATTR);
      if (textPartId !== null) {
        flush();
        walk(child);
        const source = byId.get(textPartId);
        if (run.length > 0) {
          parts.push(
            source?.kind === 'text' && source.diffReference
              ? { id: textPartId, kind: 'text', text: run, diffReference: source.diffReference }
              : { id: textPartId, kind: 'text', text: run },
          );
          linearBefore += run.length;
          run = '';
        }
        continue;
      }
      if (child.tagName === 'BR') {
        if (!holdsNothing && !child.hasAttribute(TRAILING_ATTR)) lineBreak();
        continue;
      }
      const isBlock = BLOCK_TAGS.has(child.tagName);
      // A block the browser inserted (Enter, paste) starts on a new line.
      if (isBlock && (run.length > 0 || parts.length > 0)) lineBreak();
      walk(child);
    }
    if (selection && selection.node === node && selection.offset >= children.length) markCaret();
  };

  walk(root);
  flush();
  return { parts, caret, linearCaret };
}

/** A stable key for comparing what the editor shows with the draft. */
export function partsKey(parts: readonly DraftPart[]): string {
  return parts
    .map((part) => {
      if (part.kind === 'text') {
        return part.diffReference ? `d:${part.id}:${part.text}` : `t:${part.text}`;
      }
      if (part.kind === 'image') return `i:${part.id}:${part.status}:${part.label}`;
      if (part.kind === 'browser_annotation') return `a:${part.id}:${part.annotation.comment}`;
      return `r:${part.id}:${part.label}`;
    })
    .join('\u0000');
}

/** Focuses the editor and selects `start` to `end` of one text part; the caret alone when they are the same. */
export function selectInPart(
  root: HTMLElement,
  parts: readonly DraftPart[],
  partId: string,
  start: number,
  end = start,
): void {
  const index = parts.findIndex((part) => part.id === partId);
  if (index < 0) return;
  const before = linearLength(parts.slice(0, index));
  root.focus();
  placeCaretAtLinear(root, before + end);
  const selection = root.ownerDocument.getSelection?.();
  const to = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : undefined;
  if (start === end || !selection || !to) return;
  placeCaretAtLinear(root, before + start);
  const range = selection.getRangeAt(0).cloneRange();
  range.setEnd(to.startContainer, to.startOffset);
  selection.removeAllRanges();
  selection.addRange(range);
}

/** Puts the caret at a linear offset inside the editor (chips count one). */
export function placeCaretAtLinear(root: HTMLElement, linear: number): void {
  const doc = root.ownerDocument;
  const selection = doc.getSelection?.();
  if (!selection) return;
  let left = Math.max(0, linear);
  const range = doc.createRange();
  const place = (set: (r: Range) => void): true => {
    set(range);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    return true;
  };
  const visit = (node: Node): boolean => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 3) {
        const size = child.textContent?.length ?? 0;
        if (left <= size) return place((r) => r.setStart(child, left));
        left -= size;
        continue;
      }
      if (!(child instanceof HTMLElement)) continue;
      if (child.hasAttribute(CHIP_ATTR)) {
        if (left === 0) return place((r) => r.setStartBefore(child));
        left -= 1;
        continue;
      }
      if (child.hasAttribute(TEXT_PART_ATTR) && visit(child)) return true;
    }
    return false;
  };
  if (visit(root)) return;
  const trailing = Array.from(root.childNodes).find(
    (node) => node instanceof HTMLElement && node.hasAttribute(TRAILING_ATTR),
  );
  place((r) => {
    if (trailing) r.setStartBefore(trailing);
    else r.setStart(root, root.childNodes.length);
  });
}
