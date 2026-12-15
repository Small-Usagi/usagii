import { createEmptyHistoryState, registerHistory } from '@lexical/history';
import { registerPlainText } from '@lexical/plain-text';
import type { JSX } from '@solidjs/web';
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $getSelection,
  $isElementNode,
  $isRangeSelection,
  $isTextNode,
  COMMAND_PRIORITY_HIGH,
  createEditor,
  KEY_ARROW_DOWN_COMMAND,
  KEY_ARROW_UP_COMMAND,
  KEY_BACKSPACE_COMMAND,
  KEY_ENTER_COMMAND,
  KEY_ESCAPE_COMMAND,
  KEY_TAB_COMMAND,
  type LexicalEditor,
  type LexicalNode,
  PASTE_COMMAND,
} from 'lexical';
import { createEffect, createMemo, createSignal, Show } from 'solid-js';
import { cn } from '../../lib/cn';
import {
  $createContextChipNode,
  $isContextChipNode,
  type AttachedChip,
  ContextChipNode,
} from './ContextChipNode';
import { detectEditorTrigger, type EditorTriggerMatch } from './trigger-detector';

export interface SerializedComposerTurn {
  readonly text: string;
  readonly chips: readonly AttachedChip[];
}

export type InsertChipInput = Omit<AttachedChip, 'id'> & {
  readonly id?: string;
};

export interface ComposerEditorHandle {
  focus(): void;
  clear(): void;
  getText(): string;
  setText(text: string): void;
  insertChip(chip: InsertChipInput, replaceTrigger?: EditorTriggerMatch | null): void;
  /**
   * Replaces the active trigger token (prefix + query before the caret) with editable plain text
   * and leaves the caret after it, so trigger detection re-runs on the new text (e.g. drilling a
   * `!file:` scope row into a scoped search). No-op when the caret is not in a text node.
   */
  replaceTriggerText(text: string, trigger: EditorTriggerMatch): void;
  getSerializedTurn(): SerializedComposerTurn;
  getEditor(): LexicalEditor | null;
}

export interface ComposerEditorProps {
  readonly id?: string;
  readonly placeholder?: string;
  readonly ariaLabel?: string;
  readonly disabled?: boolean;
  readonly class?: string;
  readonly initialText?: string;
  /** True while an external `<GlassPopover />` trigger menu is open. */
  readonly popoverOpen?: boolean;
  readonly onTextChange?: (text: string) => void;
  readonly onTriggerChange?: (trigger: EditorTriggerMatch | null) => void;
  readonly onChipsChange?: (chips: readonly AttachedChip[]) => void;
  /** Called when Enter is pressed without Shift while `popoverOpen` is false. */
  readonly onSubmit?: (turn: SerializedComposerTurn) => void;
  /** Called for ArrowUp / ArrowDown / Enter / Tab / Escape while `popoverOpen` is true. */
  readonly onPopoverKeyDown?: (event: KeyboardEvent) => boolean | undefined;
  readonly onReady?: (handle: ComposerEditorHandle) => void;
}

let nextChipSeq = 1;

function makeChipId(prefix: string): string {
  nextChipSeq += 1;
  return `chip_${prefix}_${nextChipSeq}`;
}

function collectSerializedTurn(): SerializedComposerTurn {
  const root = $getRoot();
  const chips: AttachedChip[] = [];
  const paragraphTexts: string[] = [];

  for (const child of root.getChildren()) {
    if ($isElementNode(child)) {
      let line = '';
      for (const leaf of child.getChildren()) {
        if ($isContextChipNode(leaf)) {
          const chip = leaf.getChip();
          chips.push(chip);
          line += chip.rawText;
        } else {
          line += leaf.getTextContent();
        }
      }
      paragraphTexts.push(line);
    } else if ($isContextChipNode(child)) {
      const chip = child.getChip();
      chips.push(chip);
      paragraphTexts.push(chip.rawText);
    } else {
      paragraphTexts.push(child.getTextContent());
    }
  }

  return {
    text: paragraphTexts.join('\n'),
    chips,
  };
}

/**
 * Computes `{ text, caret }` across the Lexical document when the selection is collapsed.
 * Returns `caret = null` when there is no collapsed range selection.
 */
function readDocumentTextAndCaret(): { readonly text: string; readonly caret: number | null } {
  const root = $getRoot();
  const selection = $getSelection();
  const anchor = $isRangeSelection(selection) && selection.isCollapsed() ? selection.anchor : null;
  const anchorNode = anchor ? anchor.getNode() : null;
  const anchorOffset = anchor ? anchor.offset : 0;

  let text = '';
  let caret: number | null = null;
  const children = root.getChildren();

  for (let pIdx = 0; pIdx < children.length; pIdx++) {
    const child = children[pIdx];
    if (!child) continue;
    if (pIdx > 0) {
      text += '\n';
    }

    if (anchorNode === root && anchorOffset === pIdx) {
      caret = text.length;
    }

    if ($isElementNode(child)) {
      const leaves = child.getChildren();
      for (let lIdx = 0; lIdx < leaves.length; lIdx++) {
        const leaf = leaves[lIdx];
        if (!leaf) continue;
        if (anchorNode === child && anchorOffset === lIdx) {
          caret = text.length;
        }
        const leafText = leaf.getTextContent();
        if (anchorNode === leaf) {
          caret = text.length + Math.min(anchorOffset, leafText.length);
        }
        text += leafText;
      }
      if (anchorNode === child && anchorOffset >= leaves.length) {
        caret = text.length;
      }
    } else {
      const leafText = child.getTextContent();
      if (anchorNode === child) {
        caret = text.length + Math.min(anchorOffset, leafText.length);
      }
      text += leafText;
    }
  }

  if (anchorNode === root && anchorOffset >= children.length) {
    caret = text.length;
  }

  return { text, caret };
}

function findPrecedingChipNode(): ContextChipNode | null {
  const selection = $getSelection();
  if (!$isRangeSelection(selection) || !selection.isCollapsed()) return null;

  const anchor = selection.anchor;
  const node = anchor.getNode();

  if ($isContextChipNode(node)) {
    return node;
  }

  if ($isTextNode(node) && anchor.offset === 0) {
    const prev = node.getPreviousSibling();
    if ($isContextChipNode(prev)) return prev;
  }

  if ($isElementNode(node) && anchor.offset > 0) {
    const prevChild = node.getChildAtIndex(anchor.offset - 1);
    if ($isContextChipNode(prevChild)) return prevChild;
  }

  return null;
}

function unwrapChipNode(chipNode: ContextChipNode): void {
  const raw = chipNode.getChip().rawText;
  const replacement = $createTextNode(raw);
  chipNode.replace(replacement);
  replacement.selectEnd();
}

function setPlainTextContent(text: string): void {
  const root = $getRoot();
  root.clear();
  const lines = text.split('\n');
  for (const line of lines) {
    const p = $createParagraphNode();
    if (line.length > 0) {
      p.append($createTextNode(line));
    }
    root.append(p);
  }
  root.selectEnd();
}

function insertChipIntoEditor(
  chipInput: InsertChipInput,
  replaceTrigger?: EditorTriggerMatch | null,
): void {
  const chip: AttachedChip = {
    ...chipInput,
    id: chipInput.id ?? makeChipId(chipInput.prefix),
  };
  const chipNode = $createContextChipNode(chip);
  const trailingSpace = $createTextNode(' ');

  const selection = $getSelection();
  if ($isRangeSelection(selection) && selection.isCollapsed()) {
    const anchor = selection.anchor;
    const node = anchor.getNode();

    if (replaceTrigger && $isTextNode(node) && !$isContextChipNode(node)) {
      const tokenLen = replaceTrigger.end - replaceTrigger.start;
      const nodeText = node.getTextContent();
      const replaceEnd = Math.min(anchor.offset, nodeText.length);
      const replaceStart = Math.max(0, replaceEnd - tokenLen);
      const before = nodeText.slice(0, replaceStart);
      const after = nodeText.slice(replaceEnd);

      const nodesToInsert: LexicalNode[] = [];
      if (before.length > 0) {
        nodesToInsert.push($createTextNode(before));
      }
      nodesToInsert.push(chipNode);
      nodesToInsert.push(after.length > 0 ? $createTextNode(after) : trailingSpace);

      const first = nodesToInsert[0];
      if (first) {
        node.replace(first);
        let cursor: LexicalNode = first;
        for (let i = 1; i < nodesToInsert.length; i++) {
          const next = nodesToInsert[i];
          if (next) {
            cursor.insertAfter(next);
            cursor = next;
          }
        }
        const afterNode = nodesToInsert.at(-1);
        if (afterNode && $isTextNode(afterNode)) {
          if (after.length > 0) {
            afterNode.select(0, 0);
          } else {
            afterNode.selectEnd();
          }
        }
      }
      return;
    }

    selection.insertNodes([chipNode, trailingSpace]);
    trailingSpace.selectEnd();
    return;
  }

  const root = $getRoot();
  const existing = root.getLastChild();
  const target = existing && $isElementNode(existing) ? existing : $createParagraphNode();
  if (target !== existing) {
    root.append(target);
  }
  const lastLeaf = target.getLastChild();
  if (lastLeaf && !lastLeaf.getTextContent().endsWith(' ')) {
    target.append($createTextNode(' '));
  }
  target.append(chipNode, trailingSpace);
  trailingSpace.selectEnd();
}

function replaceTriggerTextInEditor(text: string, trigger: EditorTriggerMatch): void {
  const selection = $getSelection();
  if (!$isRangeSelection(selection) || !selection.isCollapsed()) return;
  const node = selection.anchor.getNode();
  if (!$isTextNode(node) || $isContextChipNode(node)) return;
  const caret = Math.min(selection.anchor.offset, node.getTextContentSize());
  const start = Math.max(0, caret - (trigger.end - trigger.start));
  node.spliceText(start, caret - start, text, true);
}

/**
 * @primitive ComposerEditor
 * @invariants
 * - Mounts vanilla `lexical` + `@lexical/plain-text` + `@lexical/history` (zero React wrappers)
 *   onto a `contenteditable` root and detaches cleanly on unmount (`editor.setRootElement(null)`).
 * - Plain-text only: strips rich HTML on paste, submits on `Enter` (when no popover is open),
 *   and inserts newlines on `Shift+Enter`.
 * - Renders atomic inline `ContextChipNode` pills (`9999px` radius, `--ura-*` tokens) that jump
 *   cleanly on arrow keys and unwrap back to editable raw trigger text on `Backspace`.
 * - Enforces all 5 trigger boundaries (`@`, `/`, `$`, `#`, `!`) + code-fence/backtick suppression,
 *   delegates `ArrowUp`/`ArrowDown`/`Enter`/`Tab`/`Esc` while a `<GlassPopover />` is open,
 *   and exposes dual `{ text, chips }` serialization via `getSerializedTurn()`.
 * - `replaceTriggerText(text, trigger)` swaps the active trigger token for editable text with the
 *   caret after it, so callers can drill scope rows (`!file:`) without inserting a chip.
 * - Zero `features/*` imports, zero `classList`, zero hardcoded hex colors or raw pixel radii.
 * @consumers `Composer`, `SideChatDrawer`, inline steer/edit prompts, `composer-editor.test.tsx`
 */
export function ComposerEditor(props: ComposerEditorProps): JSX.Element {
  const [rootEl, setRootEl] = createSignal<HTMLDivElement | null>(null);
  const [isEmpty, setIsEmpty] = createSignal((props.initialText ?? '').length === 0);
  const popoverOpen = createMemo(() => Boolean(props.popoverOpen));
  const disabled = createMemo(() => Boolean(props.disabled));

  let editorInstance: LexicalEditor | null = null;
  let lastTriggerKey: string | null = null;

  const getSerializedTurn = (): SerializedComposerTurn => {
    if (!editorInstance) return { text: '', chips: [] };
    return editorInstance.getEditorState().read(() => collectSerializedTurn());
  };

  const handle: ComposerEditorHandle = {
    focus() {
      editorInstance?.focus();
    },
    clear() {
      editorInstance?.update(
        () => {
          setPlainTextContent('');
        },
        { discrete: true },
      );
    },
    getText() {
      return getSerializedTurn().text;
    },
    setText(text: string) {
      editorInstance?.update(
        () => {
          setPlainTextContent(text);
        },
        { discrete: true },
      );
    },
    insertChip(chip, replaceTrigger) {
      editorInstance?.update(
        () => {
          insertChipIntoEditor(chip, replaceTrigger);
        },
        { discrete: true },
      );
    },
    replaceTriggerText(text, trigger) {
      editorInstance?.update(
        () => {
          replaceTriggerTextInEditor(text, trigger);
        },
        { discrete: true },
      );
    },
    getSerializedTurn,
    getEditor() {
      return editorInstance;
    },
  };

  createEffect(
    () => [rootEl(), disabled()] as const,
    ([el, isDisabled]) => {
      if (!el) return;
      el.setAttribute('contenteditable', isDisabled ? 'false' : 'true');
    },
  );

  createEffect(
    () => rootEl(),
    (el) => {
      if (!el) return;

      const editor = createEditor({
        namespace: 'usagii-composer',
        editable: true,
        nodes: [ContextChipNode],
        onError(error) {
          console.error('[ComposerEditor]', error);
        },
      });
      editorInstance = editor;
      editor.setRootElement(el);

      const unregisters: Array<() => void> = [
        registerPlainText(editor),
        registerHistory(editor, createEmptyHistoryState(), 300),
      ];

      // Strip rich HTML formatting on paste so pasted text/code inserts cleanly as plain text.
      unregisters.push(
        editor.registerCommand(
          PASTE_COMMAND,
          (event) => {
            const clipboardData = (event as { readonly clipboardData?: DataTransfer | null } | null)
              ?.clipboardData;
            if (!clipboardData) return false;
            const plainText = clipboardData.getData('text/plain');
            if (typeof plainText !== 'string') return false;
            if (typeof (event as Event).preventDefault === 'function') {
              (event as Event).preventDefault();
            }
            editor.update(
              () => {
                const selection = $getSelection();
                if ($isRangeSelection(selection)) {
                  selection.insertRawText(plainText);
                }
              },
              { discrete: true },
            );
            return true;
          },
          COMMAND_PRIORITY_HIGH,
        ),
      );

      // Backspace immediately after a ContextChipNode unwraps it into editable raw trigger text.
      unregisters.push(
        editor.registerCommand(
          KEY_BACKSPACE_COMMAND,
          (event) => {
            const chipNode = findPrecedingChipNode();
            if (!chipNode) return false;
            event?.preventDefault();
            unwrapChipNode(chipNode);
            return true;
          },
          COMMAND_PRIORITY_HIGH,
        ),
      );

      // Enter submits when no trigger popover is open; Shift+Enter inserts a newline.
      unregisters.push(
        editor.registerCommand(
          KEY_ENTER_COMMAND,
          (event) => {
            if (popoverOpen()) {
              if (event) {
                event.preventDefault();
                props.onPopoverKeyDown?.(event);
              }
              return true;
            }
            if (event?.shiftKey) {
              return false;
            }
            event?.preventDefault();
            props.onSubmit?.(getSerializedTurn());
            return true;
          },
          COMMAND_PRIORITY_HIGH,
        ),
      );

      // Delegate ArrowUp / ArrowDown / Tab / Escape to an open <GlassPopover /> trigger menu.
      for (const cmd of [
        KEY_ARROW_UP_COMMAND,
        KEY_ARROW_DOWN_COMMAND,
        KEY_TAB_COMMAND,
        KEY_ESCAPE_COMMAND,
      ]) {
        unregisters.push(
          editor.registerCommand(
            cmd,
            (event) => {
              if (!popoverOpen()) return false;
              event.preventDefault();
              props.onPopoverKeyDown?.(event);
              return true;
            },
            COMMAND_PRIORITY_HIGH,
          ),
        );
      }

      unregisters.push(
        editor.registerUpdateListener(({ editorState }) => {
          const { serialized, trigger } = editorState.read(() => {
            const s = collectSerializedTurn();
            const { text, caret } = readDocumentTextAndCaret();
            const active = caret !== null ? detectEditorTrigger(text, caret) : null;
            return { serialized: s, trigger: active };
          });

          setIsEmpty(serialized.text.length === 0 && serialized.chips.length === 0);
          props.onTextChange?.(serialized.text);
          props.onChipsChange?.(serialized.chips);

          const nextKey = trigger
            ? `${trigger.prefix}:${trigger.start}:${trigger.end}:${trigger.query}`
            : null;
          if (nextKey !== lastTriggerKey) {
            lastTriggerKey = nextKey;
            props.onTriggerChange?.(trigger);
          }
        }),
      );

      if (props.initialText) {
        editor.update(() => {
          setPlainTextContent(props.initialText ?? '');
        });
      }

      props.onReady?.(handle);

      return () => {
        for (const off of unregisters) off();
        editor.setRootElement(null);
        if (editorInstance === editor) {
          editorInstance = null;
        }
      };
    },
  );

  return (
    <div
      class={cn('ura-composer-editor-shell', props.class)}
      data-empty={isEmpty() ? 'true' : 'false'}
    >
      <Show when={isEmpty() && Boolean(props.placeholder)}>
        <span class="ura-composer-editor-placeholder" aria-hidden="true">
          {props.placeholder}
        </span>
      </Show>
      {/* biome-ignore lint/a11y/useFocusableInteractive: Solid 2.0 uses lowercase tabindex on the focusable Lexical contenteditable root */}
      {/* biome-ignore lint/a11y/useSemanticElements: Lexical requires a contenteditable div root for atomic inline chip nodes */}
      <div
        id={props.id}
        ref={setRootEl}
        role="textbox"
        aria-multiline="true"
        aria-label={props.ariaLabel ?? props.placeholder ?? 'Message'}
        aria-disabled={disabled() ? 'true' : undefined}
        contenteditable={disabled() ? 'false' : 'true'}
        spellcheck={true}
        tabindex={disabled() ? -1 : 0}
        class="ura-composer-editor-input"
      />
    </div>
  );
}
