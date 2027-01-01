import type { JSX } from '@solidjs/web';
import { createMemo, createSignal, For, Show, untrack } from 'solid-js';
import type { CatalogKey } from '../../i18n/types';
import { cn } from '../../lib/cn';
import { isModKey } from '../../lib/platform';
import { IconButton } from '../controls/IconButton';
import { SegmentedControl } from '../controls/SegmentedControl';
import {
  Code,
  Heading,
  Link,
  ListChecks,
  ListNumber,
  ListTree,
  MessageSquareQuote,
  TextBold,
  TextItalic,
} from '../icon';
import { MarkdownStream } from '../markdown/MarkdownStream';
import { createPrimitiveId, PrimitiveErrorNote, usePrimitiveTranslate } from '../shared';
import { InsertMenu, type MarkdownVariable } from './InsertMenu';
import {
  continueList,
  formatMarkdown,
  type MarkdownFormat,
  markdownLines,
  markdownTokens,
  type TextEdit,
} from './markdown-text';

/** What an addon can see and do in the text. */
export interface MarkdownEditorApi {
  /** The text and caret as last typed; empty while something is selected. */
  readonly typing: () => { readonly text: string; readonly caret: number };
  /** Replaces a range and puts the caret behind it; Ctrl+Z takes it back. */
  readonly replace: (from: number, to: number, text: string) => void;
  /** Inserts text at the caret (or over the selection) and puts the caret behind it; Ctrl+Z takes it back. */
  readonly insert: (text: string) => void;
  /** Stands at the letter `anchorAt` names, for a menu to open at. */
  readonly anchor: () => HTMLElement | undefined;
}

/** Suggestions while typing, such as subagents after `@`. */
export interface MarkdownAddon {
  /** Toolbar buttons that type `token`, which opens its menu. */
  readonly buttons?: readonly {
    readonly token: string;
    readonly hint: string;
    readonly disabled?: boolean;
  }[];
  /** Words to color like a variable. */
  readonly tokens?: () => readonly string[];
  readonly anchorAt?: () => number | undefined;
  /** The open menu, for screen readers. */
  readonly menu?: () => { readonly id: string; readonly option: string } | null;
  /** Gets each key first; true when it used it. */
  readonly onKeyDown?: (event: KeyboardEvent) => boolean;
  readonly view?: () => JSX.Element;
}

/** Props for {@link MarkdownEditor}. */
export interface MarkdownEditorProps {
  readonly id?: string;
  /** Accessible name of the text field. */
  readonly label: string;
  readonly value: string;
  readonly placeholder?: string;
  readonly variables?: readonly MarkdownVariable[];
  /** `quiet`: no box of its own, the text first, the tools below it and `variables` in one Insert menu. */
  readonly look?: 'boxed' | 'quiet';
  /** Read once. Not used when `readOnly`. */
  readonly addon?: (editor: MarkdownEditorApi) => MarkdownAddon;
  readonly disabled?: boolean;
  /** Opens on the preview, without the formatting buttons. */
  readonly readOnly?: boolean;
  readonly helperText?: string;
  /** Hard cap on the text; a `used / max` counter shows from `showCountFrom` characters on (default: always). */
  readonly maxLength?: number;
  readonly showCountFrom?: number;
  readonly error?: string;
  readonly onInput: (value: string) => void;
  readonly onKeyDown?: (event: KeyboardEvent) => void;
}

/** Past this many characters the text is shown in one color, so typing stays instant. */
const HIGHLIGHT_MAX = 100_000;

interface Tool {
  readonly format: MarkdownFormat;
  readonly label: CatalogKey;
  readonly icon: typeof Code;
  /** Leaves a narrow `quiet` bar first; typing it still works. */
  readonly extra?: boolean;
}

const TOOLS: readonly (readonly Tool[])[] = [
  [
    { format: 'heading', label: 'mdEditor.heading', icon: Heading },
    { format: 'bold', label: 'mdEditor.bold', icon: TextBold },
    { format: 'italic', label: 'mdEditor.italic', icon: TextItalic },
  ],
  [
    { format: 'bullets', label: 'mdEditor.bullets', icon: ListTree },
    { format: 'numbers', label: 'mdEditor.numbers', icon: ListNumber },
    { format: 'checklist', label: 'mdEditor.checklist', icon: ListChecks, extra: true },
    { format: 'quote', label: 'mdEditor.quote', icon: MessageSquareQuote },
  ],
  [
    { format: 'code', label: 'mdEditor.code', icon: Code },
    { format: 'link', label: 'mdEditor.link', icon: Link, extra: true },
  ],
];

const SHORTCUTS: Readonly<Record<string, MarkdownFormat>> = {
  b: 'bold',
  i: 'italic',
  k: 'link',
};

/**
 * @primitive MarkdownEditor
 * @invariants
 * - The field is a real `<textarea>` with see-through text over an `aria-hidden` colored copy of the same text, so
 *   undo, spelling, IME input and screen readers work as in any field. Both use one class (`.ura-md-text`) and the
 *   colored tokens add up to the exact text, or the caret would drift from the letters.
 * - Toolbar and Enter-in-a-list edits go through `insertText`, so Ctrl+Z takes them back.
 * - Ctrl+B, Ctrl+I and Ctrl+K are kept from the app's own shortcuts while the field has focus; every other key reaches
 *   `onKeyDown`.
 * - `addon` adds suggestions while typing. It gets keys first, and its menu opens at a mark in a hidden copy of the text.
 * - The preview is `<MarkdownStream />`, which cleans unsafe HTML. `readOnly` opens on it.
 * - `maxLength` also holds for toolbar edits: one that would go past it is not made.
 * - Text and preview scroll together inside one box; the toolbar stays above it, or below it when `quiet`.
 * - Zero `features/*`, `adapters/*`, or domain-schema imports.
 * @consumers Settings → Skills, Commands, Agents, Subagents and Project (AGENTS.md); `AutomationPrompt` (`quiet`)
 */
export function MarkdownEditor(props: MarkdownEditorProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const fieldId = createPrimitiveId('markdown-editor', props.id);
  const [chosen, setChosen] = createSignal<'write' | 'preview'>();
  const view = () => chosen() ?? (props.readOnly ? 'preview' : 'write');
  const colored = () => props.value.length <= HIGHLIGHT_MAX;
  const lines = createMemo(() => (colored() ? markdownLines(props.value) : []));
  const [typing, setTyping] = createSignal({ text: '', caret: 0 });
  let anchor: HTMLElement | undefined;
  const addon = untrack(() => (props.readOnly ? undefined : props.addon))?.({
    typing,
    replace: (from, to, text) => {
      const caret = from + text.length;
      apply({ from, to, text, start: caret, end: caret });
    },
    anchor: () => anchor,
    insert: (text) => insert(text),
  });
  const anchorAt = () => (view() === 'write' ? addon?.anchorAt?.() : undefined);
  const tokens = createMemo(() => [
    ...(props.variables ?? []).map((variable) => variable.token),
    ...(addon?.tokens?.() ?? []),
  ]);
  const previewText = () =>
    (props.variables ?? []).reduce(
      (text, variable) =>
        [variable.token, variable.older ?? variable.token].reduce(
          (out, token) => out.replaceAll(token, `‹${variable.label}›`),
          text,
        ),
      props.value,
    );
  const showCount = () =>
    props.maxLength !== undefined && props.value.length >= (props.showCountFrom ?? 0);
  const described = () =>
    [
      props.helperText ? `${fieldId}-helper` : '',
      showCount() ? `${fieldId}-count` : '',
      props.error ? `${fieldId}-error` : '',
    ]
      .filter(Boolean)
      .join(' ') || undefined;
  let field: HTMLTextAreaElement | undefined;
  const noteCaret = (): void => {
    if (!addon || !field) return;
    const { selectionStart: caret, selectionEnd, value } = field;
    setTyping(caret === selectionEnd ? { text: value, caret } : { text: '', caret: 0 });
  };

  const apply = (edit: TextEdit): void => {
    if (!field) return;
    const length = field.value.length - (edit.to - edit.from) + edit.text.length;
    if (props.maxLength !== undefined && length > props.maxLength && length > field.value.length) {
      return;
    }
    field.focus({ preventScroll: true });
    field.setSelectionRange(edit.from, edit.to);
    // `insertText` is the only way to change a field that Ctrl+Z can take back; it also fires `input`.
    const command = edit.text === '' ? 'delete' : 'insertText';
    if (edit.from !== edit.to || edit.text !== '') {
      if (!field.ownerDocument.execCommand?.(command, false, edit.text)) {
        field.setRangeText(edit.text, edit.from, edit.to, 'end');
        props.onInput(field.value);
      }
    }
    field.setSelectionRange(edit.start, edit.end);
    noteCaret();
  };
  const run = (format: MarkdownFormat): void => {
    if (!field || props.disabled || props.readOnly) return;
    const word = format === 'link' ? t('mdEditor.linkText') : t('mdEditor.text');
    apply(formatMarkdown(format, field.value, field.selectionStart, field.selectionEnd, word));
  };
  const insert = (text: string): void => {
    if (!field) return;
    const caret = field.selectionStart + text.length;
    apply({ from: field.selectionStart, to: field.selectionEnd, text, start: caret, end: caret });
  };
  /** A sign only opens its menu at the start of a word. */
  const insertSign = (sign: string): void => {
    const before = field?.value[field.selectionStart - 1];
    insert(before === undefined || /\s/.test(before) ? sign : ` ${sign}`);
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.isComposing) return;
    if (addon?.onKeyDown?.(event)) {
      event.stopPropagation();
      return;
    }
    if (!props.readOnly && field) {
      const format =
        isModKey(event) && !event.altKey && !event.shiftKey
          ? SHORTCUTS[event.key.toLowerCase()]
          : undefined;
      const next =
        event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.metaKey
          ? continueList(field.value, field.selectionStart, field.selectionEnd)
          : undefined;
      if (format || next) {
        event.preventDefault();
        event.stopPropagation();
        if (format) run(format);
        else if (next) apply(next);
        return;
      }
    }
    props.onKeyDown?.(event);
  };

  /** Arrow keys walk along the buttons, as in any toolbar. */
  const onToolbarKey = (event: KeyboardEvent & { currentTarget: HTMLElement }): void => {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (step === 0) return;
    const buttons = [...event.currentTarget.querySelectorAll('button')];
    const at = buttons.indexOf(event.target as HTMLButtonElement);
    if (at < 0) return;
    event.preventDefault();
    buttons[(at + step + buttons.length) % buttons.length]?.focus();
  };
  const off = () => props.disabled === true || view() === 'preview';
  /** Pressing a button must not take the selection away from the text. */
  const keepFocus = (event: MouseEvent): void => event.preventDefault();

  const quiet = () => props.look === 'quiet';
  const bar = (): JSX.Element => (
    <div class="ura-md-bar">
      <Show when={quiet() && !props.readOnly && props.variables?.length}>
        <InsertMenu variables={props.variables ?? []} disabled={off()} onInsert={insert} />
      </Show>
      <Show when={!props.readOnly}>
        <div
          class="ura-md-tools"
          role="toolbar"
          aria-label={t('mdEditor.toolbar')}
          onKeyDown={onToolbarKey}
        >
          <For each={TOOLS}>
            {(group) => (
              <div class="ura-md-tool-group">
                <For each={group}>
                  {(tool) => (
                    <IconButton
                      class={cn(tool.extra && 'ura-md-tool-extra')}
                      ariaLabel={t(tool.label)}
                      dataTooltip={t(tool.label)}
                      radius="row"
                      size="md"
                      disabled={off()}
                      icon={<tool.icon class="stroke-icon w-4 h-4" aria-hidden="true" />}
                      onMouseDown={keepFocus}
                      onClick={() => run(tool.format)}
                    />
                  )}
                </For>
              </div>
            )}
          </For>
          <Show when={!quiet() && (props.variables?.length ?? 0) > 0}>
            <div class="ura-md-tool-group">
              <For each={props.variables}>
                {(variable) => (
                  <button
                    type="button"
                    class="ura-md-variable-btn"
                    data-tooltip={variable.hint}
                    disabled={off()}
                    onMouseDown={keepFocus}
                    onClick={() => insert(variable.token)}
                  >
                    {variable.token}
                  </button>
                )}
              </For>
            </div>
          </Show>
          <Show when={(addon?.buttons?.length ?? 0) > 0}>
            <div class="ura-md-tool-group">
              <For each={addon?.buttons}>
                {(button) => (
                  <span data-tooltip={button.hint}>
                    <button
                      type="button"
                      class="ura-md-variable-btn"
                      data-tag="true"
                      aria-label={button.hint}
                      disabled={off() || button.disabled === true}
                      onMouseDown={keepFocus}
                      onClick={() => insertSign(button.token)}
                    >
                      {button.token}
                    </button>
                  </span>
                )}
              </For>
            </div>
          </Show>
        </div>
      </Show>
      <div class="ura-md-view">
        <SegmentedControl
          compact
          look={quiet() ? 'pill' : undefined}
          ariaLabel={t('mdEditor.view')}
          value={view()}
          options={[
            {
              value: 'write',
              label: props.readOnly ? t('mdEditor.source') : t('mdEditor.write'),
            },
            { value: 'preview', label: t('mdEditor.preview') },
          ]}
          onChange={setChosen}
        />
      </div>
    </div>
  );

  return (
    <div class="ura-md-editor-wrap">
      <div
        class="ura-md-editor"
        data-look={props.look}
        data-invalid={props.error ? 'true' : undefined}
      >
        <Show when={!quiet()}>{bar()}</Show>
        <div class="ura-md-body scrollbar-ura">
          <div class="ura-md-write" hidden={view() === 'preview'}>
            <Show when={colored()}>
              <pre class="ura-md-text ura-md-colors" aria-hidden="true">
                <For each={lines()} keyed={false}>
                  {(line) => (
                    <>
                      <For each={markdownTokens(line(), tokens())}>
                        {(token) => <span data-md={token.kind}>{token.text}</span>}
                      </For>
                      {'\n'}
                    </>
                  )}
                </For>
              </pre>
            </Show>
            <Show when={anchorAt() !== undefined}>
              <pre class="ura-md-text ura-md-anchor" aria-hidden="true">
                {props.value.slice(0, anchorAt())}
                <span
                  ref={(el) => {
                    anchor = el;
                  }}
                >
                  {'\u200b'}
                </span>
              </pre>
            </Show>
            <textarea
              ref={(el) => {
                field = el;
              }}
              id={fieldId}
              class={cn('ura-md-text ura-md-field ura-autogrow', !colored() && 'ura-md-plain')}
              value={props.value}
              placeholder={props.placeholder}
              spellcheck="false"
              disabled={props.disabled}
              readonly={props.readOnly}
              maxlength={props.maxLength}
              aria-label={props.label}
              aria-invalid={props.error ? 'true' : undefined}
              aria-describedby={described()}
              aria-controls={addon?.menu?.()?.id}
              aria-activedescendant={addon?.menu?.()?.option}
              onInput={(event) => {
                props.onInput(event.currentTarget.value);
                noteCaret();
              }}
              onKeyDown={onKeyDown}
              onKeyUp={noteCaret}
              onClick={noteCaret}
            />
          </div>
          <Show when={view() === 'preview'}>
            <div class="ura-md-preview">
              <Show
                when={props.value.trim() !== ''}
                fallback={<p class="ura-md-empty">{t('mdEditor.empty')}</p>}
              >
                <MarkdownStream content={previewText()} />
              </Show>
            </div>
          </Show>
        </div>
        <Show when={quiet()}>{bar()}</Show>
      </div>
      {addon?.view?.()}
      <Show when={props.helperText || showCount()}>
        <div class="ura-md-helper">
          <span id={`${fieldId}-helper`}>{props.helperText}</span>
          <Show when={showCount()}>
            <span id={`${fieldId}-count`} class="ura-md-count">
              {`${String(props.value.length)} / ${String(props.maxLength)}`}
            </span>
          </Show>
        </div>
      </Show>
      <Show when={props.error}>
        {(message) => <PrimitiveErrorNote id={`${fieldId}-error`} message={message()} />}
      </Show>
    </div>
  );
}
