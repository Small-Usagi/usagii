import type { JSX } from '@solidjs/web';
import { createMemo, createSignal, For, Show } from 'solid-js';
import { Badge, Button } from '../../components/primitives';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import { escapeHtml, highlightCodeToLineHtml } from '../../lib/markdown';
import { IconButton } from '../../primitives/controls/IconButton';
import { MiddleTruncate } from '../../primitives/controls/MiddleTruncate';
import { SmartScrollArea } from '../../primitives/controls/SmartScrollArea';
import { Check, Copy, TextWrap } from '../../primitives/icon';
import { FileTypeIcon } from '../../primitives/icon/FileTypeIcon';
import { EmbeddedSection } from '../../primitives/inline-block/EmbeddedSection';

export interface GenUiCodeSnippetProps {
  readonly filename?: string;
  readonly language?: string;
  readonly code: string;
  /** File line numbers to highlight (counted from `startLine`). */
  readonly highlightLines?: readonly number[];
  /** Number shown on the first line, for a snippet cut from the middle of a file. Defaults to 1. */
  readonly startLine?: number;
  /** Whether long lines wrap at first. Defaults to `true`; the header toggle changes it. */
  readonly defaultWrapped?: boolean;
  readonly onQuote?: (anchorEl: HTMLButtonElement) => void;
}

/** Maximum snippet lines mounted in chat before truncating the preview (Copy still copies all). */
const DEFAULT_PREVIEW_LINES = 200;
const MAX_EXPANDED_LINES = 1000;
/** Past this many characters on screen, lines render as plain text so one huge line can't stall the tokenizer. */
const MAX_HIGHLIGHT_CHARS = 100_000;

/**
 * Embedded GenUI `CodeSnippet` for code composed inside GenUI layouts (`Tabs`, `Card`, `Grid`)
 * with filename/language header, syntax colors (the same `ura-tok-*` tokenizer as markdown code
 * blocks), optional highlighted lines, a wrap toggle (wrapped by default), one-click `Copy`, and
 * `Quote`.
 */
export function GenUiCodeSnippet(props: GenUiCodeSnippetProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [copied, setCopied] = createSignal(false);
  const [expanded, setExpanded] = createSignal(false);
  const [wrapped, setWrapped] = createSignal(props.defaultWrapped ?? true);

  const allLines = createMemo(() => props.code.replace(/\r\n/g, '\n').split('\n'));
  const lineLimit = createMemo(() => (expanded() ? MAX_EXPANDED_LINES : DEFAULT_PREVIEW_LINES));
  const visibleLines = createMemo(() => allLines().slice(0, lineLimit()));
  // Highlight only what is mounted, so a huge snippet never tokenizes hidden lines.
  const visibleHtml = createMemo(() => {
    const text = visibleLines().join('\n');
    if (text.length > MAX_HIGHLIGHT_CHARS) return visibleLines().map((line) => escapeHtml(line));
    return highlightCodeToLineHtml(text, props.language ?? '');
  });
  const firstLine = (): number => Math.max(1, Math.floor(props.startLine ?? 1));
  const hiddenLineCount = createMemo(() => Math.max(0, allLines().length - visibleLines().length));
  const highlighted = createMemo(() => new Set(props.highlightLines ?? []));

  const handleCopy = (): void => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(props.code).then(
        () => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        },
        () => undefined,
      );
    }
  };

  return (
    <EmbeddedSection
      title={
        props.filename ? (
          <span class="ura-genui-snippet-head">
            <FileTypeIcon path={props.filename} class="ura-genui-snippet-icon" />
            <span class="ura-genui-snippet-file">
              <MiddleTruncate text={props.filename} />
            </span>
          </span>
        ) : undefined
      }
      badge={
        <Show when={!props.filename && props.language}>
          {(lang) => (
            <span class="ura-genui-snippet-lang">
              <Badge tone="neutral" size="sm">
                {lang()}
              </Badge>
            </span>
          )}
        </Show>
      }
      onQuote={props.onQuote}
      actions={
        <>
          <IconButton
            size="xs"
            ariaLabel="Wrap lines"
            active={wrapped()}
            icon={<TextWrap class="w-3.5 h-3.5 stroke-icon" aria-hidden="true" />}
            onClick={() => setWrapped((on) => !on)}
          />
          <Button size="xs" variant="ghost" onClick={handleCopy}>
            {copied() ? (
              <Check class="w-3 h-3 stroke-icon" aria-hidden="true" />
            ) : (
              <Copy class="w-3 h-3 stroke-icon" aria-hidden="true" />
            )}
            <span>{copied() ? t('genui.copied') : t('genui.copy')}</span>
          </Button>
        </>
      }
    >
      <div class="ura-genui-snippet-box" data-wrapped={wrapped() ? 'true' : 'false'}>
        <SmartScrollArea viewportClass={wrapped() ? 'overflow-x-hidden' : 'overflow-x-auto'}>
          <div class="ura-genui-snippet-lines">
            <For each={visibleHtml()}>
              {(html, idx) => (
                <div
                  class="ura-genui-snippet-line"
                  data-highlighted={highlighted().has(firstLine() + idx()) ? 'true' : undefined}
                >
                  <span class="ura-genui-snippet-ln" aria-hidden="true">
                    {firstLine() + idx()}
                  </span>
                  <code class="ura-genui-snippet-code" innerHTML={html} />
                </div>
              )}
            </For>
          </div>
        </SmartScrollArea>
        <Show when={hiddenLineCount() > 0}>
          <div class="flex items-center justify-between gap-2 px-3 py-1.5 text-caption text-fg-muted">
            <span>
              {`Showing ${visibleLines().length} of ${allLines().length} lines (${hiddenLineCount()} hidden) — Copy copies the full snippet.`}
            </span>
            <Show when={!expanded() && allLines().length > DEFAULT_PREVIEW_LINES}>
              <Button size="xs" variant="ghost" onClick={() => setExpanded(true)}>
                {allLines().length <= MAX_EXPANDED_LINES
                  ? `Show all ${allLines().length} lines`
                  : `Show first ${MAX_EXPANDED_LINES} lines`}
              </Button>
            </Show>
          </div>
        </Show>
      </div>
    </EmbeddedSection>
  );
}
