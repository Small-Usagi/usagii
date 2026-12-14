import type { DraftPart, DraftPosition } from '../../../lib/ordered-draft';

/**
 * DOM <-> draft mapping for the composer's inline editor: one `contenteditable` box where text
 * and chips (attached sessions, files, PRs, images) sit in one flow, in the draft's part order.
 *
 * - A text part is one text node (`white-space: pre-wrap`, so `\n` is a line break).
 * - Any other part is one `contenteditable="false"` element carrying `data-draft-part`.
 * - A trailing `<br data-trailing>` keeps an ending newline (or an empty box) one line tall; it is
 *   never read back as text.
 *
 * Reading back walks the box in order: text nodes and `<br>` become text, block elements the
 * browser may insert start a new line, and a chip element maps back to its part by id.
 */

export const CHIP_ATTR = 'data-draft-part';
export const TRAILING_ATTR = 'data-trailing';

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
  const textIds = known.filter((part) => part.kind === 'text').map((part) => part.id);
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
      if (child.tagName === 'BR') {
        if (!child.hasAttribute(TRAILING_ATTR)) lineBreak();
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
      if (part.kind === 'text') return `t:${part.text}`;
      if (part.kind === 'image') return `i:${part.id}:${part.status}:${part.label}`;
      return `r:${part.id}:${part.label}`;
    })
    .join('\u0000');
}

/** Puts the caret at a linear offset inside the editor (chips count one). */
export function placeCaretAtLinear(root: HTMLElement, linear: number): void {
  const doc = root.ownerDocument;
  const selection = doc.getSelection?.();
  if (!selection) return;
  let left = Math.max(0, linear);
  const range = doc.createRange();
  for (const child of Array.from(root.childNodes)) {
    if (child.nodeType === 3) {
      const size = child.textContent?.length ?? 0;
      if (left <= size) {
        range.setStart(child, left);
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
        return;
      }
      left -= size;
      continue;
    }
    if (child instanceof HTMLElement && child.hasAttribute(CHIP_ATTR)) {
      if (left === 0) {
        range.setStartBefore(child);
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
        return;
      }
      left -= 1;
    }
  }
  const trailing = Array.from(root.childNodes).find(
    (node) => node instanceof HTMLElement && node.hasAttribute(TRAILING_ATTR),
  );
  if (trailing) range.setStartBefore(trailing);
  else range.setStart(root, root.childNodes.length);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}
