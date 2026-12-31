import type { ActiveComposerTrigger } from '@usagii/shared';
import { type Accessor, createEffect, onCleanup } from 'solid-js';
import { contextScope } from '../../../features/composer/context-tabs';
import type { DraftPart, OrderedDraftState } from '../../../lib/ordered-draft';
import type { ComposerShell } from './composer-shell';
import { CHIP_ATTR, linearLength } from './inline-editor-dom';

/** Colored text (`::highlight(ura-composer-sign)` in `composer-editor.css`). */
const HIGHLIGHT = 'ura-composer-sign';
const REFUSED_ATTR = 'data-refused';

export interface EditorMarks {
  readonly parts: readonly DraftPart[];
  /** Typed text that acts: the `!` of a shell line, or a category (`@folder:`). */
  readonly sign: { readonly partId: string; readonly start: number; readonly end: number } | null;
  /** A chip whose file name can't be used where it is. */
  readonly refused: string | null;
}

/** The marks of a draft: the `!` of a shell line and the file that stops it, or the category typed after `@`. */
export function composerMarks(
  { parts }: OrderedDraftState,
  shell: ComposerShell,
  trigger: ActiveComposerTrigger | null,
  partId: string | undefined,
): EditorMarks {
  const refused = shell.refusal()?.partId ?? null;
  const first = parts[0];
  if (shell.active() && first) {
    return { parts, refused, sign: { partId: first.id, start: 0, end: 1 } };
  }
  const scope = trigger && contextScope(trigger.query);
  if (!scope || !partId) return { parts, refused, sign: null };
  const end = trigger.start + 1 + scope.word.length + (trigger.query.includes(':') ? 1 : 0);
  return { parts, refused, sign: { partId, start: trigger.start, end } };
}

/** The text node and offset at `linear` (text characters and chips count one each). */
function pointAt(root: HTMLElement, linear: number): readonly [Node, number] | null {
  let left = linear;
  const visit = (node: Node): readonly [Node, number] | null => {
    for (const child of node.childNodes) {
      if (child.nodeType === 3) {
        const size = child.textContent?.length ?? 0;
        if (left <= size) return [child, left];
        left -= size;
      } else if (child instanceof HTMLElement && child.hasAttribute(CHIP_ATTR)) {
        left -= 1;
      } else {
        const found = visit(child);
        if (found) return found;
      }
    }
    return null;
  };
  return visit(root);
}

/**
 * Marks in the message box that aren't part of its text. Nothing is added to the box, so typing, undo and an IME never
 * meet them. Browsers without the highlight API show plain text.
 */
export function createEditorMarks(
  box: () => HTMLElement | null | undefined,
  marks: Accessor<EditorMarks>,
): void {
  const registry = typeof CSS === 'undefined' ? undefined : CSS.highlights;
  let shown: Range | null = null;
  let latest = 0;
  const clear = (): void => {
    if (shown) registry?.get(HIGHLIGHT)?.delete(shown);
    shown = null;
  };
  createEffect(marks, ({ parts, sign, refused }) => {
    const mine = ++latest;
    // The box draws the same draft in an effect of its own.
    queueMicrotask(() => {
      const root = box();
      if (mine !== latest || !root) return;
      for (const chip of root.querySelectorAll(`[${CHIP_ATTR}]`)) {
        chip.toggleAttribute(REFUSED_ATTR, chip.getAttribute(CHIP_ATTR) === refused);
      }
      clear();
      const index = sign ? parts.findIndex((part) => part.id === sign.partId) : -1;
      if (!registry || !sign || index < 0) return;
      const before = linearLength(parts.slice(0, index));
      const end = pointAt(root, before + sign.end);
      if (!end || end[1] < sign.end - sign.start) return;
      const range = new Range();
      range.setStart(end[0], end[1] - (sign.end - sign.start));
      range.setEnd(end[0], end[1]);
      shown = range;
      const highlight = registry.get(HIGHLIGHT) ?? new Highlight();
      highlight.add(range);
      registry.set(HIGHLIGHT, highlight);
    });
  });
  onCleanup(() => {
    latest += 1;
    clear();
  });
}
