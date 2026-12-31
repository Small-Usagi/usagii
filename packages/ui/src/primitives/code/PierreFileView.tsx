import { type DiffsThemeNames, File as PierreFile, type SupportedLanguages } from '@pierre/diffs';
import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, Show, untrack } from 'solid-js';
import { cn } from '../../lib/cn';
import { ensurePierreThemeRegistered } from '../../lib/pierre-theme';
import {
  getActiveSyntaxTheme,
  inferSyntaxLanguageFromPath,
  MAX_SYNTAX_LINE_LENGTH,
  normalizeSyntaxLanguage,
} from '../../lib/syntax-theme';
import { restoreShadowStyles } from '../detached-window';
import { PANE_VIEW_MOVED_EVENT } from '../split-pane/pane-view-keeper';
import { CodeTokenLines } from './useShikiTokens';

export interface PierreFileViewProps {
  /** Filename or relative path used for language inference and cache keying. */
  readonly name: string;
  /** Source text contents to render. */
  readonly contents: string;
  /** Optional explicit language override (normalized automatically). */
  readonly lang?: string;
  /** Wrap long lines when true, scroll horizontally when false. */
  readonly wrap?: boolean;
  /** Maximum characters per line tokenized by Shiki (default: 1000). */
  readonly maxLineLength?: number;
  readonly class?: string;
}

const PIERRE_SURFACE_UNSAFE_CSS = `
:host,
[data-diffs] {
  --diffs-bg: var(--ura-bg-surface, transparent);
  --diffs-fg: var(--ura-fg-primary, inherit);
  --diffs-fg-number: var(--ura-fg-muted, currentColor);
  --diffs-font-family: var(--ura-font-code, monospace);
  --diffs-font-size: var(--ura-type-code, 12.5px);
  --diffs-line-height: 1.55;
  background-color: transparent !important;
}
pre[data-diffs] {
  margin: 0 !important;
  background-color: transparent !important;
  padding-block: 6px !important;
}
`;

/**
 * @primitive PierreFileView
 * @invariants
 * - Domain-free Solid 2.0 host wrapping `@pierre/diffs`'s `File` component (`preferredHighlighter: 'shiki-js'`).
 * - Subscribes reactively to `getActiveSyntaxTheme()`, registering custom VS Code JSONC TextMate themes
 *   via `ensurePierreThemeRegistered` and keying renders by `(name, themeId, themeDigest, revision)` so
 *   switching themes updates immediately — including inside keep-alive `<PaneContainer />` tabs.
 * - Aligns code surfaces to `--ura-bg-surface` / `--ura-fg-primary` via `unsafeCSS`, enforces
 *   `tokenizeMaxLineLength` (~1,000 chars), cleans up `File.cleanUp()` on disposal, and falls back
 *   cleanly to `<CodeTokenLines />` if Shadow DOM / `@pierre/diffs` throws.
 * @consumers `<FileExplorerPane />` (`mode="preview"` / `'combined'` standalone source files and Markdown Raw mode)
 */
export function PierreFileView(props: PierreFileViewProps): JSX.Element {
  const [hostEl, setHostEl] = createSignal<HTMLDivElement | null>(null);
  const [fallbackMode, setFallbackMode] = createSignal(false);

  const resolvedLang = createMemo(
    () => normalizeSyntaxLanguage(props.lang) ?? inferSyntaxLanguageFromPath(props.name),
  );

  const theme = getActiveSyntaxTheme;

  let fileInstance: PierreFile<unknown> | null = null;

  /** The file's stylesheet stays behind when its view moves to another window. */
  const restoreMovedStyles = (): void => {
    for (const el of untrack(hostEl)?.children ?? []) restoreShadowStyles(el);
  };
  createEffect(
    () => undefined,
    () => {
      document.addEventListener(PANE_VIEW_MOVED_EVENT, restoreMovedStyles);
      return () => document.removeEventListener(PANE_VIEW_MOVED_EVENT, restoreMovedStyles);
    },
  );

  createEffect(
    () => ({
      container: hostEl(),
      name: props.name,
      contents: props.contents,
      lang: resolvedLang(),
      wrap: Boolean(props.wrap),
      maxLineLength: props.maxLineLength ?? MAX_SYNTAX_LINE_LENGTH,
      activeTheme: theme(),
    }),
    ({ container, name, contents, lang, wrap, maxLineLength, activeTheme }) => {
      if (!container) return;
      try {
        ensurePierreThemeRegistered(activeTheme);
        const options = {
          theme: activeTheme.shikiThemeName as DiffsThemeNames,
          themeType: activeTheme.themeType,
          overflow: wrap ? ('wrap' as const) : ('scroll' as const),
          disableFileHeader: true,
          preferredHighlighter: 'shiki-js' as const,
          tokenizeMaxLineLength: maxLineLength,
          unsafeCSS: PIERRE_SURFACE_UNSAFE_CSS,
        };
        if (!fileInstance) {
          fileInstance = new PierreFile(options);
        } else {
          fileInstance.setOptions(options);
          fileInstance.setThemeType(activeTheme.themeType);
        }
        const cacheKey = `${name}:${activeTheme.cacheKey}:${wrap ? 'w' : 's'}:${contents.length}`;
        fileInstance.render({
          file: {
            name,
            contents,
            ...(lang ? { lang: lang as SupportedLanguages } : {}),
            cacheKey,
          },
          containerWrapper: container,
          forceRender: true,
        });
        restoreMovedStyles();
        setFallbackMode(false);
      } catch {
        setFallbackMode(true);
      }
    },
  );

  createEffect(
    () => hostEl(),
    (container) => {
      if (!container) return;
      return () => {
        if (fileInstance) {
          try {
            fileInstance.cleanUp();
          } catch {
            // Ignore cleanup errors during detached test teardown.
          }
          fileInstance = null;
        }
      };
    },
  );

  return (
    <div
      class={cn('ura-pierre-file-view', props.class)}
      data-syntax-theme={theme().shikiThemeName}
      data-syntax-theme-key={theme().cacheKey}
      data-syntax-lang={resolvedLang() ?? 'text'}
      data-wrap={props.wrap ? 'true' : 'false'}
    >
      <Show
        when={!fallbackMode()}
        fallback={
          <div class="ura-explorer-code font-code" data-wrap={props.wrap ? 'true' : 'false'}>
            <CodeTokenLines
              code={props.contents}
              lang={resolvedLang() ?? ''}
              maxLineLength={props.maxLineLength ?? MAX_SYNTAX_LINE_LENGTH}
              lineClass="ura-explorer-line"
              lineNumberClass="ura-explorer-ln"
              lineContentClass="ura-explorer-lc"
            />
          </div>
        }
      >
        <div ref={(el) => setHostEl(el)} class="ura-pierre-file-host" />
        <pre class="sr-only" data-pierre-sr-source="true">
          <code>{props.contents}</code>
        </pre>
      </Show>
    </div>
  );
}
