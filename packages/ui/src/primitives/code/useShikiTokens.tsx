import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import {
  getActiveSyntaxTheme,
  MAX_SYNTAX_LINE_LENGTH,
  normalizeSyntaxLanguage,
  plainTextToTokenLines,
  type SyntaxThemeSpec,
  type SyntaxToken,
  type SyntaxTokenLine,
} from '../../lib/syntax-theme';
import { getSharedRenderWorkerClient, type RenderWorkerClient } from '../worker/renderWorkerClient';

/** Shiki TextMate FontStyle bitmask flags. */
const FONT_STYLE_ITALIC = 1;
const FONT_STYLE_BOLD = 2;
const FONT_STYLE_UNDERLINE = 4;
const FONT_STYLE_STRIKETHROUGH = 8;

export function syntaxTokenStyle(token: SyntaxToken): JSX.CSSProperties | undefined {
  const hasColor = typeof token.color === 'string' && token.color.length > 0;
  const fs = token.fontStyle ?? 0;
  if (!hasColor && fs === 0) return undefined;
  const style: JSX.CSSProperties = {};
  if (hasColor) style.color = token.color;
  if ((fs & FONT_STYLE_ITALIC) !== 0) style['font-style'] = 'italic';
  if ((fs & FONT_STYLE_BOLD) !== 0) style['font-weight'] = '600';
  const decorations: string[] = [];
  if ((fs & FONT_STYLE_UNDERLINE) !== 0) decorations.push('underline');
  if ((fs & FONT_STYLE_STRIKETHROUGH) !== 0) decorations.push('line-through');
  if (decorations.length > 0) style['text-decoration'] = decorations.join(' ');
  return style;
}

export interface UseShikiTokenLinesOptions {
  readonly code: () => string;
  readonly lang: () => string;
  /** When false (e.g. while a Markdown fence is still streaming), skips worker calls and returns plain text. */
  readonly enabled?: () => boolean;
  readonly maxLineLength?: () => number;
  readonly workerClient?: () => RenderWorkerClient | undefined;
}

export interface ShikiTokenLinesResult {
  readonly lines: () => readonly SyntaxTokenLine[];
  readonly theme: () => SyntaxThemeSpec;
  readonly isHighlighted: () => boolean;
}

/**
 * @primitive useShikiTokenLines
 * @invariants
 * - Reactive Solid 2.0 hook returning structured Shiki tokens from the shared Web Worker (`renderWorkerClient`).
 * - Renders escaped plain monospace lines immediately while pending, streaming, untagged, or on worker error.
 * - Subscribes to `getActiveSyntaxTheme()` so theme switches (built-in, custom JSON, imported VS Code JSONC)
 *   update all consumers — including inactive keep-alive `<PaneContainer />` tabs — with zero stale colors.
 * - Cancels stale/in-flight promises on prop or theme changes via split `createEffect(compute, apply)` teardown.
 * @consumers `<MarkdownStream />`, `<CodeTokenLineContent />`, `<GenUiCodeSnippet />`, `<GitWorkspace />`
 */
export function useShikiTokenLines(options: UseShikiTokenLinesOptions): ShikiTokenLinesResult {
  const plainLines = createMemo(() => plainTextToTokenLines(options.code()));
  const [tokenized, setTokenized] = createSignal<{
    readonly key: string;
    readonly lines: readonly SyntaxTokenLine[];
  } | null>(null);

  let requestSeq = 0;

  createEffect(
    () => {
      const code = options.code();
      const lang = options.lang();
      const enabled = options.enabled ? options.enabled() : true;
      const maxLineLength = options.maxLineLength
        ? options.maxLineLength()
        : MAX_SYNTAX_LINE_LENGTH;
      const theme = getActiveSyntaxTheme();
      const client = options.workerClient?.() ?? getSharedRenderWorkerClient();
      const canonicalLang = normalizeSyntaxLanguage(lang);
      const requestKey = `${canonicalLang ?? 'plain'}:${theme.cacheKey}:${maxLineLength}:${code}`;
      return { code, canonicalLang, enabled, maxLineLength, theme, client, requestKey };
    },
    ({ code, canonicalLang, enabled, maxLineLength, theme, client, requestKey }) => {
      if (!enabled || !canonicalLang || code.length === 0) {
        return;
      }
      const seq = ++requestSeq;
      let cancelled = false;
      void client
        .tokenizeCode(code, canonicalLang, theme, { maxLineLength })
        .then((lines) => {
          if (cancelled || seq !== requestSeq) return;
          setTokenized({ key: requestKey, lines });
        })
        .catch(() => {
          if (cancelled || seq !== requestSeq) return;
          setTokenized(null);
        });
      return () => {
        cancelled = true;
      };
    },
  );

  const currentKey = createMemo(() => {
    const code = options.code();
    const canonicalLang = normalizeSyntaxLanguage(options.lang());
    const maxLineLength = options.maxLineLength ? options.maxLineLength() : MAX_SYNTAX_LINE_LENGTH;
    const theme = getActiveSyntaxTheme();
    return `${canonicalLang ?? 'plain'}:${theme.cacheKey}:${maxLineLength}:${code}`;
  });

  const resolvedLines = createMemo<readonly SyntaxTokenLine[]>(() => {
    const enabled = options.enabled ? options.enabled() : true;
    if (!enabled) return plainLines();
    const current = tokenized();
    if (current && current.key === currentKey()) {
      return current.lines;
    }
    return plainLines();
  });

  const isHighlighted = createMemo(() => {
    const enabled = options.enabled ? options.enabled() : true;
    if (!enabled) return false;
    const current = tokenized();
    return Boolean(current && current.key === currentKey());
  });

  return {
    lines: resolvedLines,
    theme: getActiveSyntaxTheme,
    isHighlighted,
  };
}

export interface SyntaxTokenLineContentProps {
  readonly tokens: readonly SyntaxToken[];
}

/**
 * @primitive SyntaxTokenLineContent
 * @invariants
 * - Renders a single line of structured Shiki tokens using safe Solid 2.0 JSX text nodes (zero `innerHTML`).
 * - Emits a single space when the line is empty so line heights never collapse in code grids.
 * @consumers `<MarkdownStream />`, `<GenUiCodeSnippet />`, `<GitWorkspace />`, `<CodeTokenLines />`
 */
export function SyntaxTokenLineContent(props: SyntaxTokenLineContentProps): JSX.Element {
  return (
    <Show when={props.tokens.length > 0} fallback={' '}>
      <For keyed={false} each={props.tokens}>
        {(token) => (
          <span
            class="ura-shiki-tok"
            data-token-color={token().color}
            style={syntaxTokenStyle(token())}
          >
            {token().content}
          </span>
        )}
      </For>
    </Show>
  );
}

export interface CodeTokenLinesProps {
  readonly code: string;
  readonly lang?: string;
  readonly enabled?: boolean;
  readonly startLine?: number;
  readonly maxLineLength?: number;
  readonly highlightLines?: ReadonlySet<number>;
  readonly lineClass?: string;
  readonly lineNumberClass?: string;
  readonly lineContentClass?: string;
  readonly workerClient?: RenderWorkerClient;
}

/**
 * @primitive CodeTokenLines
 * @invariants
 * - Domain-free structured-token code block body backed by `useShikiTokenLines` (Shiki Web Worker).
 * - Zero `innerHTML`, zero `features/*` imports, zero hardcoded colors; reacts automatically to active theme changes.
 * @consumers `<MarkdownStream />`, `<GenUiCodeSnippet />`, `<PierreFileView />` fallback
 */
export function CodeTokenLines(props: CodeTokenLinesProps): JSX.Element {
  const result = useShikiTokenLines({
    code: () => props.code,
    lang: () => props.lang ?? '',
    enabled: () => props.enabled ?? true,
    maxLineLength: () => props.maxLineLength ?? MAX_SYNTAX_LINE_LENGTH,
    workerClient: () => props.workerClient,
  });

  const firstLine = createMemo(() => Math.max(1, Math.floor(props.startLine ?? 1)));

  return (
    <For keyed={false} each={result.lines()}>
      {(tokens, idx) => {
        const lineNum = () => firstLine() + idx;
        const isHighlighted = () => props.highlightLines?.has(lineNum()) ?? false;
        return (
          <span
            class={props.lineClass ?? 'ura-code-line'}
            data-highlighted={isHighlighted() ? 'true' : undefined}
          >
            <span class={props.lineNumberClass ?? 'ura-code-ln'} aria-hidden="true">
              {lineNum()}
            </span>
            <span class={props.lineContentClass ?? 'ura-code-lc'}>
              <SyntaxTokenLineContent tokens={tokens()} />
            </span>
          </span>
        );
      }}
    </For>
  );
}
