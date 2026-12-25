import type { JSX } from '@solidjs/web';
import { annotationLabel } from '@usagii/shared';
import { createEffect, onCleanup, untrack } from 'solid-js';
import type { DraftPart, DraftPosition, OrderedDraftState } from '../../../lib/ordered-draft';
import { isGithubMention, removePart, replaceDraftParts } from '../../../lib/ordered-draft';
import {
  FileText,
  GitPullRequest,
  Globe,
  Image,
  IssueDot,
  MessageSquare,
  X,
} from '../../../primitives/icon';
import { FloatingScrollbar } from '../../primitives/FloatingScrollbar';
import { usePrimitiveTranslate } from '../../primitives/shared';
import {
  CHIP_ATTR,
  linearLength,
  partsKey,
  placeCaretAtLinear,
  positionAtLinear,
  readEditor,
  TEXT_PART_ATTR,
  TRAILING_ATTR,
} from './inline-editor-dom';

/** Props for {@link ComposerInlineEditor}. */
export interface ComposerInlineEditorProps {
  readonly draft: OrderedDraftState;
  /** Identity of the active draft (thread id or blank-project key), so IME composition never writes into a different draft. */
  readonly draftKey?: string;
  readonly onUpdateDraft: (updater: (prev: OrderedDraftState) => OrderedDraftState) => void;
  /** Optional handler to unwrap a mention chip back to raw text. */
  readonly onUnwrapMention?: (partId: string) => void;
  /** Opens the preview of the annotation chip with this part id. */
  readonly onOpenAnnotation?: (partId: string) => void;
  /** Opens the preview of a mention chip, or the choices of a pull request or issue, next to `anchor`. */
  readonly onOpenMention?: (partId: string, anchor: HTMLElement) => void;
  /** The caret, as a draft position; attachments and pasted images go there. */
  readonly onActivePosChange: (pos: DraftPosition) => void;
  readonly onPaste: (ev: ClipboardEvent, pos: DraftPosition) => void;
  readonly onKeyDown: (ev: KeyboardEvent) => void;
  /** Combobox wiring for the `/` command menu. */
  readonly commandMenu?: {
    readonly open: boolean;
    readonly listboxId: string;
    readonly activeOptionId?: string;
  };
}

/** Text and chip ids as one string, leaving out the chip `skipId`. */
function flatKey(parts: readonly DraftPart[], skip: readonly string[] = []): string {
  let out = '';
  for (const part of parts) {
    if (skip.includes(part.id)) continue;
    out += part.kind === 'text' ? part.text : `\u0000${part.id}\u0000`;
  }
  return out;
}

const withoutSpaces = (text: string): string => text.replace(/\s+/g, '');

/**
 * @feature ComposerInlineEditor
 * @invariants
 * - One message box. Text and chips (attached sessions, files, PRs, issues, mentions and pasted images)
 *   share one flow, in the draft's part order, the way OpenChamber shows attachments: a chip sits
 *   in the line where it was attached, and text wraps around it.
 * - Attaching or pasting goes in at the caret. Backspace or Delete next to a chip removes it, as
 *   does its own remove button; undo brings it back.
 * - Chips are not editable text. The draft keeps them as their own parts, so a session chip still
 *   sends as a session reference and an image chip as an image.
 * - Browser annotation and mention chips are also buttons that open their preview, by mouse or keyboard.
 * - Pasting takes plain text only; formatting shortcuts do nothing. Enter is the composer's (send,
 *   or the `/` menu); Shift+Enter is a line break.
 * - While an IME composes, the box is never rebuilt, so CJK input is not interrupted.
 * @consumers `<Composer />`
 */
export function ComposerInlineEditor(props: ComposerInlineEditorProps): JSX.Element {
  const t = usePrimitiveTranslate();
  let box: HTMLDivElement | undefined;
  let composing = false;
  let composingDraftKey: string | undefined;
  /** Rendered chips by part id, with what they show, so a rebuild reuses them. */
  const chips = new Map<string, { el: HTMLElement; key: string; dispose: () => void }>();
  /** The last caret as a linear offset, for restoring it when the draft changes from outside. */
  let lastLinear = 0;
  let lastLength = 0;
  /** What the box last showed: text and chip ids in one string, for spotting a lone insert. */
  let lastFlat: string | null = null;
  /** Chips came in while the focus was elsewhere (a window): the caret waits here for it. */
  let caretOnFocus: number | null = null;
  /** The draft changed while an IME was composing; the box catches up when composition ends. */
  let missedWhileComposing = false;

  const kindLabel = (part: DraftPart): string =>
    part.kind === 'image'
      ? t('chat.composer.attachments.kind.image')
      : part.kind === 'forge_ref'
        ? t(`chat.composer.attachments.kind.${part.kindTag}`)
        : part.kind === 'mention'
          ? isGithubMention(part)
            ? t(`chat.composer.attachments.kind.${part.mentionKind}`)
            : part.prefix
          : part.kind === 'browser_annotation'
            ? t('chat.composer.attachments.kind.browser')
            : '';

  const annotationText = (part: Extract<DraftPart, { kind: 'browser_annotation' }>): string => {
    const names = {
      element: t('chat.composer.annotation.element'),
      area: t('chat.composer.annotation.area'),
      draw: t('chat.composer.annotation.draw'),
    };
    return `${kindLabel(part)} · ${annotationLabel(part.annotation, names)}`;
  };

  // Icons render once, hidden, with the component; each chip gets a clone.
  let iconBank: HTMLSpanElement | undefined;
  const cloneIcon = (name: string): Node => {
    const svg = iconBank?.querySelector(`[data-icon="${name}"] > *`);
    return svg ? svg.cloneNode(true) : (box?.ownerDocument ?? document).createTextNode('');
  };
  const iconFor = (part: Exclude<DraftPart, { kind: 'text' }>): Node =>
    cloneIcon(
      part.kind === 'image'
        ? 'image'
        : part.kind === 'mention'
          ? isGithubMention(part)
            ? part.mentionKind
            : part.prefix === '#'
              ? 'session'
              : 'file'
          : part.kind === 'browser_annotation'
            ? 'browser'
            : part.kindTag === 'session'
              ? 'session'
              : part.kindTag === 'file'
                ? 'file'
                : 'pr',
    );

  const chipKey = (part: DraftPart): string =>
    part.kind === 'image'
      ? `${part.label}|${part.status}|${part.errorCode ?? ''}`
      : part.kind === 'forge_ref'
        ? `${part.kindTag}|${part.label}`
        : part.kind === 'mention'
          ? `${part.prefix}|${part.ref}|${part.label}`
          : part.kind === 'browser_annotation'
            ? annotationText(part)
            : '';

  const buildChip = (part: Exclude<DraftPart, { kind: 'text' }>): HTMLElement => {
    const doc = box?.ownerDocument ?? document;
    const el = doc.createElement('span');
    el.className = 'ura-chat-ref-chip ura-chat-inline-chip';
    el.setAttribute('contenteditable', 'false');
    el.setAttribute(CHIP_ATTR, part.id);
    el.setAttribute(
      'data-ref-kind',
      part.kind === 'image'
        ? 'image'
        : part.kind === 'mention'
          ? part.mentionKind
          : part.kind === 'browser_annotation'
            ? 'browser_annotation'
            : part.kindTag,
    );
    if (part.kind === 'image') el.setAttribute('data-part-status', part.status);
    const kind = kindLabel(part);
    const label =
      part.kind === 'image' && part.status === 'pending'
        ? `${part.label} · ${t('chat.composer.partDecoding')}`
        : part.kind === 'image' && part.status === 'error'
          ? `${part.label} · ${t('chat.composer.partFailed', { code: part.errorCode ?? 'error' })}`
          : part.kind === 'mention' && !isGithubMention(part)
            ? part.ref
            : part.kind === 'browser_annotation'
              ? annotationText(part)
              : part.label;
    const isAnnotation = part.kind === 'browser_annotation';
    el.title = isAnnotation ? label : `${kind}: ${label}`;
    const removeLabel =
      part.kind === 'image'
        ? t('chat.composer.removePart', { label: part.label })
        : t('chat.composer.attachments.remove', { label });
    // Plain DOM: chips are built while the draft changes, outside any component.
    const mention = part.kind === 'mention' && props.onOpenMention !== undefined;
    const github = part.kind === 'mention' && mention && part.github !== undefined;
    const labelEl = doc.createElement(isAnnotation || mention ? 'button' : 'span');
    labelEl.className = 'ura-chat-ref-chip-label';
    if (labelEl instanceof HTMLButtonElement) {
      labelEl.type = 'button';
      labelEl.setAttribute('aria-haspopup', github ? 'menu' : 'dialog');
    }
    labelEl.append(iconFor(part));
    const sr = doc.createElement('span');
    sr.className = 'sr-only';
    sr.textContent = `${kind}: `;
    const text = doc.createElement('span');
    text.className = 'truncate';
    text.textContent = label;
    if (!isAnnotation) labelEl.append(sr);
    labelEl.append(text);
    const remove = doc.createElement('button');
    remove.type = 'button';
    remove.tabIndex = -1;
    remove.className = 'ura-chat-ref-chip-remove';
    remove.setAttribute('aria-label', removeLabel);
    remove.append(cloneIcon('x'));
    const onDown = (ev: Event): void => ev.preventDefault();
    const onOpen = (): void => {
      if (mention) props.onOpenMention?.(part.id, labelEl);
      else if (isAnnotation) props.onOpenAnnotation?.(part.id);
    };
    if (mention) {
      if (github) labelEl.tabIndex = -1;
      labelEl.setAttribute(
        'aria-label',
        t(github ? 'github.chip.edit' : 'composer.pill.preview', { label }),
      );
      labelEl.addEventListener('mousedown', onDown);
      labelEl.addEventListener('click', onOpen);
    } else if (isAnnotation) {
      labelEl.addEventListener('click', onOpen);
    }
    const onRemove = (): void => props.onUpdateDraft((prev) => removePart(prev, part.id));
    remove.addEventListener('mousedown', onDown);
    remove.addEventListener('click', onRemove);
    el.append(labelEl, remove);
    const dispose = (): void => {
      remove.removeEventListener('mousedown', onDown);
      remove.removeEventListener('click', onRemove);
      labelEl.removeEventListener('mousedown', onDown);
      labelEl.removeEventListener('click', onOpen);
    };
    chips.set(part.id, { el, key: chipKey(part), dispose });
    return el;
  };

  /** Rebuilds the box from the draft, reusing chips whose content is unchanged. */
  const rebuild = (parts: readonly DraftPart[]): void => {
    if (!box) return;
    const doc = box.ownerDocument;
    const keep = new Set<string>();
    const nodes: Node[] = [];
    for (const part of parts) {
      if (part.kind === 'text') {
        if (part.diffReference) {
          // A Git line comment keeps its own part, so the diff view can still update it.
          const span = doc.createElement('span');
          span.setAttribute(TEXT_PART_ATTR, part.id);
          span.append(doc.createTextNode(part.text));
          nodes.push(span);
        } else {
          nodes.push(doc.createTextNode(part.text));
        }
        continue;
      }
      const existing = chips.get(part.id);
      if (existing && existing.key === chipKey(part)) {
        nodes.push(existing.el);
      } else {
        existing?.dispose();
        chips.delete(part.id);
        nodes.push(buildChip(part));
      }
      keep.add(part.id);
    }
    for (const [id, chip] of chips) {
      if (keep.has(id)) continue;
      chip.dispose();
      chips.delete(id);
    }
    const last = parts.at(-1);
    // An ending newline, an ending chip or an empty box still needs a line to put the caret on.
    if (!last || last.kind !== 'text' || last.text.endsWith('\n')) {
      const br = doc.createElement('br');
      br.setAttribute(TRAILING_ATTR, 'true');
      nodes.push(br);
    }
    box.replaceChildren(...nodes);
    box.dataset.empty = parts.length === 0 ? 'true' : 'false';
  };

  const selectionInBox = (): { node: Node; offset: number } | null => {
    if (!box) return null;
    const selection = box.ownerDocument.getSelection?.();
    const node = selection?.anchorNode;
    if (!selection || !node || !box.contains(node)) return null;
    return { node, offset: selection.anchorOffset };
  };

  /** The mention chip just before a collapsed caret, if there is one. */
  const mentionBeforeCaret = (): string | null => {
    if (!box || box.ownerDocument.getSelection?.()?.isCollapsed !== true) return null;
    const read = readEditor(box, props.draft.parts, selectionInBox());
    if (!read.caret || (read.caret.offset ?? 0) !== 0) return null;
    const before = read.parts[read.caret.partIndex - 1];
    // A pull request or issue has no text worth editing: Backspace removes it like any other chip.
    return before?.kind === 'mention' && !isGithubMention(before) ? before.id : null;
  };

  const onFocus = (): void => {
    if (box && caretOnFocus !== null) placeCaretAtLinear(box, caretOnFocus);
    caretOnFocus = null;
    reportCaret();
  };

  /** Reports the caret to the composer (attachments and images go there). */
  const reportCaret = (): void => {
    if (!box) return;
    const read = readEditor(box, props.draft.parts, selectionInBox());
    if (read.caret) props.onActivePosChange(read.caret);
    if (read.linearCaret !== null) lastLinear = read.linearCaret;
  };

  /** `read` plus any chip of `draft` that was never drawn, at its insertion boundary. */
  const keepUnshownChips = (
    draft: readonly DraftPart[],
    read: readonly DraftPart[],
  ): readonly DraftPart[] => {
    const readIds = new Set(read.map((part) => part.id));
    const unshown = draft.filter(
      (part) => part.kind !== 'text' && !readIds.has(part.id) && !chips.has(part.id),
    );
    if (unshown.length === 0) return read;
    const out = [...read];
    for (const part of unshown) {
      const index = draft.findIndex((candidate) => candidate.id === part.id);
      const before = draft
        .slice(0, index)
        .reverse()
        .find((candidate) => out.some((item) => item.id === candidate.id));
      const beforeIdx = before ? out.findIndex((item) => item.id === before.id) : -1;
      const beforeOut = beforeIdx >= 0 ? out[beforeIdx] : undefined;
      const after = draft[index + 1];
      if (
        before?.kind === 'text' &&
        beforeOut?.kind === 'text' &&
        after?.kind === 'text' &&
        !out.some((item) => item.id === after.id)
      ) {
        // The chip split a text run that the DOM never redrew, so `beforeOut` holds the merged text.
        let trailingText = '';
        for (let i = index + 1; i < draft.length; i += 1) {
          const candidate = draft[i];
          if (!candidate || out.some((item) => item.id === candidate.id)) break;
          if (candidate.kind === 'text') trailingText += candidate.text;
        }
        if (trailingText.length > 0 && beforeOut.text.endsWith(trailingText)) {
          const splitAt = beforeOut.text.length - trailingText.length;
          const replacement: DraftPart[] = [];
          if (splitAt > 0)
            replacement.push({ ...beforeOut, text: beforeOut.text.slice(0, splitAt) });
          replacement.push(part, { ...after, text: trailingText });
          out.splice(beforeIdx, 1, ...replacement);
          continue;
        }
        if (beforeOut.text.startsWith(before.text) && beforeOut.text.length > before.text.length) {
          out.splice(beforeIdx, 1, { ...beforeOut, text: before.text }, part, {
            ...after,
            text: beforeOut.text.slice(before.text.length),
          });
          continue;
        }
      }
      const at = beforeIdx >= 0 ? beforeIdx + 1 : 0;
      out.splice(at, 0, part);
    }
    return out;
  };

  /** Reads what the box shows back into the draft. */
  const sync = (): void => {
    if (!box || composing) return;
    const read = readEditor(box, props.draft.parts, selectionInBox());
    if (read.linearCaret !== null) lastLinear = read.linearCaret;
    // A chip the draft gained while the box could not redraw (an image that finished loading
    // during IME composition) was never shown, so the box can't have deleted it: keep it.
    const parts = keepUnshownChips(props.draft.parts, read.parts);
    lastLength = linearLength(parts);
    lastFlat = flatKey(parts);
    // A chip deleted with Backspace or Delete is gone from the box: let it go.
    const shownIds = new Set(parts.map((part) => part.id));
    for (const [id, chip] of chips) {
      if (shownIds.has(id)) continue;
      chip.dispose();
      chips.delete(id);
    }
    props.onUpdateDraft((prev) => replaceDraftParts(prev, parts));
    box.dataset.empty = parts.length === 0 ? 'true' : 'false';
    // The caret goes after the draft. The session's signals flush on write, so reporting it first
    // let the composer pair the new caret with the old text for one flush, and a trigger popover
    // closed and bloomed open again when typing inside `!fi|x`. When a never-shown chip was kept,
    // the parts differ from the box: the rebuild that follows places and reports the caret itself.
    if (read.caret && parts === read.parts) props.onActivePosChange(read.caret);
  };

  /** Inserts plain text at the selection, replacing what is selected. */
  const insertPlainText = (text: string): void => {
    if (!box) return;
    const doc = box.ownerDocument;
    const selection = doc.getSelection?.();
    if (!selection || selection.rangeCount === 0 || !box.contains(selection.anchorNode)) {
      box.insertBefore(doc.createTextNode(text), box.querySelector(`[${TRAILING_ATTR}]`));
      sync();
      return;
    }
    const range = selection.getRangeAt(0);
    range.deleteContents();
    const node = doc.createTextNode(text);
    range.insertNode(node);
    range.setStartAfter(node);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    sync();
  };

  // Keep the box in step with the draft. Typing changes the draft to what the box already shows,
  // so the box is left alone; anything else (attach, undo, send, another session's draft)
  // rebuilds it and puts the caret back where it belongs.
  const reconcile = (parts: readonly DraftPart[]): void => {
    if (!box) return;
    if (composing) {
      missedWhileComposing = true;
      return;
    }
    missedWhileComposing = false;
    const shown = readEditor(box, parts, null).parts;
    const chipIds = Array.from(box.querySelectorAll(`[${CHIP_ATTR}]`))
      .map((el) => el.getAttribute(CHIP_ATTR))
      .join(' ');
    const partChipIds = parts
      .filter((part) => part.kind !== 'text')
      .map((part) => part.id)
      .join(' ');
    // A chip whose status or label changed (an image finished decoding or failed) must redraw.
    const chipsCurrent = parts.every(
      (part) => part.kind === 'text' || chips.get(part.id)?.key === chipKey(part),
    );
    if (
      partsKey(shown) === partsKey(parts) &&
      chipIds === partChipIds &&
      chipsCurrent &&
      box.dataset.empty !== undefined
    ) {
      return;
    }
    const focused = box.ownerDocument.activeElement === box;
    const before = new Set(chips.keys());
    const previousFlat = lastFlat;
    const length = linearLength(parts);
    const grew = length - lastLength;
    rebuild(parts);
    lastLength = length;
    lastFlat = flatKey(parts);
    const added = parts.filter((part) => part.kind !== 'text' && !before.has(part.id));
    // One chip came into the same draft (attach, paste), not a different draft opening.
    const loneInsert =
      added.length === 1 &&
      previousFlat !== null &&
      flatKey(
        parts,
        added.map((part) => part.id),
      ) === previousFlat;
    if (loneInsert) {
      // One chip came in (attach, paste): the caret goes right after it.
      const index = parts.findIndex((part) => part.id === added[0]?.id);
      lastLinear = linearLength(parts.slice(0, index + 1));
      box.focus();
      placeCaretAtLinear(box, lastLinear);
      props.onActivePosChange(positionAtLinear(parts, lastLinear));
      return;
    }
    // Chips that came with a space after them (one or more pull requests or issues): the caret goes
    // after the last one and its space.
    const last = parts.findIndex((part) => part.id === added.at(-1)?.id);
    const spacedInsert =
      last >= 0 &&
      previousFlat !== null &&
      withoutSpaces(
        flatKey(
          parts,
          added.map((part) => part.id),
        ),
      ) === withoutSpaces(previousFlat);
    if (spacedInsert) {
      const next = parts[last + 1];
      const space = next?.kind === 'text' && next.text.startsWith(' ') ? 1 : 0;
      lastLinear = linearLength(parts.slice(0, last + 1)) + space;
      if (!focused) caretOnFocus = lastLinear;
    } else {
      lastLinear = Math.min(length, Math.max(0, lastLinear + Math.max(0, grew)));
      caretOnFocus = null;
    }
    if (focused) placeCaretAtLinear(box, lastLinear);
    // Part indexes moved (a chip removed, text merged): tell the composer where the caret is now.
    props.onActivePosChange(positionAtLinear(parts, lastLinear));
  };
  createEffect(
    () => props.draft.parts,
    (parts) => reconcile(parts),
  );

  // Combobox semantics only while the `/` menu is open; otherwise a plain multi-line textbox.
  createEffect(
    () => {
      const menu = props.commandMenu;
      return menu?.open
        ? { listboxId: menu.listboxId, activeOptionId: menu.activeOptionId ?? null }
        : null;
    },
    (menu) => {
      if (!box) return;
      const set = (name: string, value: string | null): void => {
        if (value === null) box?.removeAttribute(name);
        else box?.setAttribute(name, value);
      };
      set('role', menu ? 'combobox' : 'textbox');
      set('aria-multiline', menu ? null : 'true');
      set('aria-autocomplete', menu ? 'list' : null);
      set('aria-expanded', menu ? 'true' : null);
      set('aria-controls', menu ? menu.listboxId : null);
      set('aria-activedescendant', menu ? menu.activeOptionId : null);
    },
  );

  onCleanup(() => {
    for (const chip of chips.values()) chip.dispose();
    chips.clear();
  });

  return (
    <div class="ura-scrollbar-frame">
      {/* biome-ignore lint/a11y/useSemanticElements: a textarea cannot hold chips in line with the text */}
      {/* biome-ignore lint/a11y/useFocusableInteractive: contenteditable is focusable; Solid 2.0 uses lowercase tabindex */}
      <div
        ref={(el) => {
          box = el;
        }}
        id="chat-composer-input"
        class="ura-chat-textarea ura-chat-inline-editor ura-autogrow ura-scrollbar-viewport"
        contenteditable="true"
        role="textbox"
        aria-multiline="true"
        tabindex="0"
        aria-label={t('chat.composer.label')}
        data-placeholder={t('chat.composer.placeholder')}
        spellcheck={true}
        onFocus={onFocus}
        onMouseUp={reportCaret}
        onKeyUp={reportCaret}
        onInput={sync}
        onCompositionStart={() => {
          composing = true;
          composingDraftKey = props.draftKey;
        }}
        onCompositionEnd={() => {
          const draftChanged = composingDraftKey !== props.draftKey;
          composing = false;
          composingDraftKey = undefined;
          if (draftChanged) {
            reconcile(untrack(() => props.draft.parts));
            return;
          }
          sync();
          if (missedWhileComposing)
            queueMicrotask(() => reconcile(untrack(() => props.draft.parts)));
        }}
        onBeforeInput={(ev) => {
          const type = ev.inputType;
          if (type === 'insertParagraph' || type === 'insertLineBreak') {
            ev.preventDefault();
            insertPlainText('\n');
            return;
          }
          // No bold, italics or dropped markup: the draft is plain text and chips.
          if (
            type.startsWith('format') ||
            type === 'insertFromDrop' ||
            type.startsWith('history')
          ) {
            ev.preventDefault();
          }
        }}
        onPaste={(ev) => {
          const read = box ? readEditor(box, props.draft.parts, selectionInBox()) : null;
          const pos = read?.caret ?? { partIndex: props.draft.parts.length, offset: 0 };
          props.onPaste(ev, pos);
          if (ev.defaultPrevented) return;
          ev.preventDefault();
          const text = ev.clipboardData?.getData('text/plain') ?? '';
          if (text) insertPlainText(text.replace(/\r\n?/g, '\n'));
        }}
        onKeyDown={(ev) => {
          // Enter and Space on a chip's own button press that button.
          if (ev.target instanceof HTMLButtonElement) return;
          props.onKeyDown(ev);
          if (ev.defaultPrevented) return;
          if (ev.key === 'Backspace' && !ev.isComposing && ev.keyCode !== 229) {
            // Backspace right after a mention turns it back into its raw reference text, so the
            // user can edit it, instead of letting the browser delete the chip.
            const id = mentionBeforeCaret();
            if (id && props.onUnwrapMention) {
              ev.preventDefault();
              props.onUnwrapMention(id);
              return;
            }
          }
          if (ev.key === 'Enter' && !ev.isComposing && ev.keyCode !== 229) {
            // Enter that did not send (Shift+Enter, or nothing to send) is a line break.
            ev.preventDefault();
            insertPlainText('\n');
          }
        }}
      />
      <span
        hidden
        aria-hidden="true"
        ref={(el) => {
          iconBank = el;
        }}
      >
        <span data-icon="session">
          <MessageSquare class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        </span>
        <span data-icon="file">
          <FileText class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        </span>
        <span data-icon="pr">
          <GitPullRequest class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        </span>
        <span data-icon="browser">
          <Globe class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        </span>
        <span data-icon="issue">
          <IssueDot class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        </span>
        <span data-icon="image">
          <Image class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        </span>
        <span data-icon="x">
          <X class="stroke-icon w-3 h-3" aria-hidden="true" />
        </span>
      </span>
      <FloatingScrollbar viewport={() => box} watch={() => partsKey(props.draft.parts)} />
    </div>
  );
}
