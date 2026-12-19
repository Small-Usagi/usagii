import type { JSX } from '@solidjs/web';
import { render as renderPele } from 'pele';
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Match,
  Show,
  Switch,
  untrack,
} from 'solid-js';
import { cn } from '../../lib/cn';
import { highlightCodeLines, renderSafeMarkdown } from '../../lib/markdown';
import { getActiveSyntaxTheme } from '../../lib/syntax-theme';
import type { InlineBlockRegistry } from '../../registries/inlineBlockRegistry';
import { CodeTokenLines } from '../code/useShikiTokens';
import { InlineBlockHost } from '../inline-block/InlineBlockHost';
import { isInstantMotion } from '../motion/animate';
import { type MarkdownStreamBlock, splitMarkdownBlocks } from './block-splitter';

export type CodeHighlightFn = (
  code: string,
  lang: string,
  options: { readonly streaming: boolean },
) => string;

export interface MarkdownStreamSpecPayload {
  readonly specText: string;
  readonly isStreaming: boolean;
}

export interface MarkdownStreamProps {
  readonly content: string;
  readonly isStreaming?: boolean;
  readonly class?: string;
  readonly turnId?: string;
  readonly ref?: (el: HTMLDivElement) => void;
  /** Optional custom syntax highlighter (e.g. Shiki Web Worker adapter). */
  readonly highlightCode?: CodeHighlightFn;
  /** Optional InlineBlockRegistry + kind for routing ```spec fences to `<InlineBlockHost />`. */
  readonly inlineBlockRegistry?: InlineBlockRegistry;
  readonly specBlockKind?: string;
  /** Optional direct render override for ```spec fences when no registry kind is bound. */
  readonly renderSpecBlock?: (specText: string, isStreaming: boolean) => JSX.Element;
  /**
   * Optional per-fence extension for top-level code blocks: extra header actions (placed before
   * Wrap and Copy) and a footer under the code. Called once when the block mounts; return `null`
   * to leave the block unchanged. Nested fences (inside lists or quotes) never get one.
   */
  readonly codeBlockAddon?: (ctx: MarkdownCodeBlockContext) => MarkdownCodeBlockAddon | null;
}

/** What a {@link MarkdownStreamProps.codeBlockAddon} learns about the fence it extends. */
export interface MarkdownCodeBlockContext {
  /** Position of the fence among the message's top-level blocks (stable while streaming). */
  readonly index: number;
  /**
   * Language tag of the fence. Can be empty or partial at mount while streaming (e.g. bare
   * backticks arriving before `bash`), so addons must read `lang()` reactively rather than
   * snapshotting it once.
   */
  readonly lang: () => string;
  readonly code: () => string;
  /** False while the fence is still streaming. */
  readonly settled: () => boolean;
}

export interface MarkdownCodeBlockAddon {
  readonly actions?: JSX.Element;
  readonly footer?: JSX.Element;
}

function CopyGlyph(): JSX.Element {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <rect x="9" y="9" width="13" height="13" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  );
}

function WrapGlyph(): JSX.Element {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d="M3 6h18" />
      <path d="M3 12h15a3 3 0 1 1 0 6h-4" />
      <polyline points="16 16 14 18 16 20" />
      <path d="M3 18h7" />
    </svg>
  );
}

function CodeToggleGlyph(): JSX.Element {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <polyline points="16 18 22 12 16 6" />
      <polyline points="8 6 2 12 8 18" />
    </svg>
  );
}

function copyTextToClipboard(text: string, onCopied: () => void): void {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(text).then(onCopied, () => undefined);
  }
}

/**
 * Code fences nested inside prose (list items, blockquotes) are rendered to static HTML by
 * `renderSafeMarkdown`, so their wrap/copy buttons are handled here by delegation. Top-level
 * fences are Solid components with their own handlers and live outside `.ura-markdown-block`.
 */
function handleNestedCodeAction(target: Element): void {
  const btn = target.closest<HTMLButtonElement>('button[data-code-action]');
  if (!btn?.closest('.ura-markdown-block')) return;
  const block = btn.closest<HTMLElement>('.ura-code-block');
  if (!block) return;
  const action = btn.getAttribute('data-code-action');
  if (action === 'wrap') {
    const next = block.getAttribute('data-wrapped') !== 'true';
    block.setAttribute('data-wrapped', next ? 'true' : 'false');
    btn.setAttribute('aria-pressed', next ? 'true' : 'false');
  } else if (action === 'copy') {
    const lines = Array.from(block.querySelectorAll<HTMLElement>('.ura-code-lc')).map(
      (el) => el.textContent ?? '',
    );
    const codeText =
      lines.length > 0 ? lines.join('\n') : (block.querySelector('code')?.textContent ?? '');
    copyTextToClipboard(codeText, () => {
      btn.setAttribute('data-copied', 'true');
      globalThis.setTimeout(() => btn.removeAttribute('data-copied'), 1400);
    });
  }
}

interface MarkdownCodeBlockProps {
  readonly code: () => string;
  readonly lang: () => string;
  readonly settled: () => boolean;
  readonly highlightCode: () => CodeHighlightFn | undefined;
  readonly index: number;
  readonly addon?: MarkdownStreamProps['codeBlockAddon'];
}

function MarkdownCodeBlock(props: MarkdownCodeBlockProps): JSX.Element {
  const [wrapped, setWrapped] = createSignal(false);
  const [copied, setCopied] = createSignal(false);
  const addonFactory = props.addon;
  const addon = addonFactory
    ? untrack(() =>
        addonFactory({
          index: props.index,
          lang: props.lang,
          code: props.code,
          settled: props.settled,
        }),
      )
    : null;

  createEffect(
    () => copied(),
    (isCopied) => {
      if (!isCopied) return;
      const timer = globalThis.setTimeout(() => setCopied(false), 1400);
      return () => globalThis.clearTimeout(timer);
    },
  );

  const label = createMemo(() => props.lang() || 'code');
  const customHighlightedHtml = createMemo(() => {
    const custom = props.highlightCode();
    if (!custom) return null;
    return custom(props.code(), props.lang(), { streaming: !props.settled() });
  });

  return (
    <div
      class="ura-code-block"
      data-wrapped={wrapped() ? 'true' : 'false'}
      data-syntax-theme={getActiveSyntaxTheme().shikiThemeName}
    >
      <div class="ura-code-header">
        <span class="ura-code-lang">{label()}</span>
        <div class="ura-code-actions">
          {addon?.actions}
          <button
            type="button"
            class={cn('ura-code-btn')}
            data-code-action="wrap"
            aria-pressed={wrapped() ? 'true' : 'false'}
            aria-label="Toggle word wrap"
            data-tooltip="Toggle word wrap"
            onClick={() => setWrapped((prev) => !prev)}
          >
            <WrapGlyph />
          </button>
          <button
            type="button"
            class={cn('ura-code-btn')}
            data-code-action="copy"
            data-copied={copied() ? 'true' : undefined}
            aria-label="Copy code"
            data-tooltip="Copy code"
            onClick={() => copyTextToClipboard(props.code(), () => setCopied(true))}
          >
            <CopyGlyph />
          </button>
        </div>
      </div>
      <pre data-lang={props.lang() || undefined}>
        <Show
          when={customHighlightedHtml() !== null}
          fallback={
            <code class={props.lang() ? `language-${props.lang()}` : undefined}>
              <CodeTokenLines code={props.code()} lang={props.lang()} enabled={props.settled()} />
            </code>
          }
        >
          <code
            class={props.lang() ? `language-${props.lang()}` : undefined}
            innerHTML={customHighlightedHtml() ?? ''}
          />
        </Show>
      </pre>
      {addon?.footer}
    </div>
  );
}

interface MarkdownMermaidBlockProps {
  readonly code: () => string;
  readonly settled: () => boolean;
}

function MarkdownMermaidBlock(props: MarkdownMermaidBlockProps): JSX.Element {
  const [showSource, setShowSource] = createSignal(false);
  const [copied, setCopied] = createSignal(false);

  createEffect(
    () => copied(),
    (isCopied) => {
      if (!isCopied) return;
      const timer = globalThis.setTimeout(() => setCopied(false), 1400);
      return () => globalThis.clearTimeout(timer);
    },
  );

  const rendered = createMemo(
    (): { readonly svg: string | null; readonly error: string | null } => {
      const src = props.code().trim();
      if (!src || !props.settled()) {
        return { svg: null, error: null };
      }
      try {
        const { svg } = renderPele(src, { images: false, links: false });
        return { svg, error: null };
      } catch (err) {
        return {
          svg: null,
          error: err instanceof Error ? err.message : 'Diagram render error',
        };
      }
    },
  );

  const sourceHtml = createMemo(() => highlightCodeLines(props.code(), 'mermaid', false));
  const showingDiagram = createMemo(() => !showSource() && rendered().svg !== null);

  return (
    <div class={cn('ura-code-block', 'ura-mermaid-block')}>
      <div class="ura-code-header">
        <span class="ura-code-lang">mermaid</span>
        <div class="ura-code-actions">
          <Show when={rendered().svg !== null}>
            <button
              type="button"
              class={cn('ura-code-btn')}
              data-mermaid-action="toggle-source"
              aria-pressed={showSource() ? 'true' : 'false'}
              aria-label={showSource() ? 'Show diagram' : 'Show source'}
              data-tooltip={showSource() ? 'Show diagram' : 'Show source'}
              onClick={() => setShowSource((prev) => !prev)}
            >
              <CodeToggleGlyph />
            </button>
          </Show>
          <button
            type="button"
            class={cn('ura-code-btn')}
            data-code-action="copy"
            data-copied={copied() ? 'true' : undefined}
            aria-label="Copy code"
            data-tooltip="Copy code"
            onClick={() => copyTextToClipboard(props.code(), () => setCopied(true))}
          >
            <CopyGlyph />
          </button>
        </div>
      </div>
      <Show
        when={showingDiagram()}
        fallback={
          <pre data-lang="mermaid">
            <code class="language-mermaid" innerHTML={sourceHtml()} />
          </pre>
        }
      >
        <div class="ura-genui-pele-host" innerHTML={rendered().svg ?? ''} />
        <pre data-lang="mermaid" class="sr-only">
          <code class="language-mermaid">{props.code()}</code>
        </pre>
      </Show>
    </div>
  );
}

interface MarkdownProseBlockProps {
  readonly raw: () => string;
  readonly settled: () => boolean;
}

function MarkdownProseBlock(props: MarkdownProseBlockProps): JSX.Element {
  const html = createMemo(() => renderSafeMarkdown(props.raw(), { streaming: !props.settled() }));
  return <div class="ura-markdown-block" innerHTML={html()} />;
}

interface MarkdownBlockItemProps {
  readonly block: () => MarkdownStreamBlock;
  readonly index: number;
  readonly turnId: () => string | undefined;
  readonly highlightCode: () => CodeHighlightFn | undefined;
  readonly inlineBlockRegistry: () => InlineBlockRegistry | undefined;
  readonly specBlockKind: () => string | undefined;
  readonly renderSpecBlock: () =>
    | ((specText: string, isStreaming: boolean) => JSX.Element)
    | undefined;
  readonly codeBlockAddon: () => MarkdownStreamProps['codeBlockAddon'];
}

function MarkdownBlockItem(props: MarkdownBlockItemProps): JSX.Element {
  const kind = createMemo(() => props.block().kind);
  const raw = createMemo(() => props.block().raw);
  const lang = createMemo(() => props.block().lang);
  const codeText = createMemo(() => props.block().codeText);
  const settled = createMemo(() => props.block().settled);

  const specHostTarget = createMemo(() => {
    const registry = props.inlineBlockRegistry();
    const specKind = props.specBlockKind();
    if (!registry || !specKind || !registry.resolve(specKind)) return null;
    return { registry, kind: specKind };
  });

  return (
    <Switch fallback={<MarkdownProseBlock raw={raw} settled={settled} />}>
      <Match when={kind() === 'mermaid'}>
        <MarkdownMermaidBlock code={codeText} settled={settled} />
      </Match>
      <Match when={kind() === 'spec' && props.renderSpecBlock()}>
        {/* Wrapped in an expression so the output re-runs as the fence grows and settles;
            the Match child itself only runs once (untracked) per condition change. */}
        {(renderSpec) => <>{renderSpec()(codeText(), !settled())}</>}
      </Match>
      <Match when={kind() === 'spec' && specHostTarget()}>
        {(target) => (
          <InlineBlockHost<MarkdownStreamSpecPayload>
            id={`md-spec-${props.turnId() ?? 'stream'}-${props.index}`}
            kind={target().kind}
            registry={target().registry}
            payload={{
              specText: codeText(),
              isStreaming: !settled(),
            }}
          />
        )}
      </Match>
      <Match when={kind() === 'code' || kind() === 'spec'}>
        <MarkdownCodeBlock
          code={codeText}
          lang={lang}
          settled={settled}
          highlightCode={props.highlightCode}
          index={props.index}
          addon={props.codeBlockAddon()}
        />
      </Match>
    </Switch>
  );
}

/**
 * @primitive MarkdownStream
 * @invariants
 * - Heals incomplete trailing Markdown syntax (` ``` `, inline backticks, `**bold**`, `_italic_`,
 *   partial GFM tables) via `remend` while `isStreaming` is `true` so code blocks mount cleanly
 *   on the first streamed line without flicker.
 * - Splits top-level blocks and memoizes completed earlier blocks via Solid 2.0 `<For keyed={false}>`
 *   so settled paragraphs, tables, diagrams, and code fences never re-parse or re-highlight on
 *   subsequent 16ms streaming updates.
 * - Routes ```` ```mermaid ```` blocks to `pele` (zero `mermaid.js` bundle) with source toggle and
 *   error fallback, fenced code blocks to the cached highlighter (or injectable worker highlighter),
 *   and optional ```` ```spec ```` blocks to `<InlineBlockHost />`.
 * - `codeBlockAddon` lets a consumer add header actions and a footer to top-level code fences
 *   (e.g. Run for shell languages) without the primitive knowing the domain.
 * - Escapes raw HTML by default (no `rehype-raw`) and restricts links to `http:`, `https:`,
 *   `mailto:`, and safe `#fragment` links; images are never loaded (`[image: …]` placeholder).
 * - Zero `features/*` imports, zero `classList`, zero hardcoded hex/px literals.
 * @consumers `MarkdownReplyBody`, `Timeline`, `SideChatDrawer`, `SubagentCard`, `InlineBlockHost`
 */
export function MarkdownStream(props: MarkdownStreamProps): JSX.Element {
  const isStreaming = createMemo(() => Boolean(props.isStreaming));
  const highlightCode = createMemo<CodeHighlightFn | undefined>(() => props.highlightCode);
  const blocks = createMemo(() => splitMarkdownBlocks(props.content, isStreaming()));
  const turnId = createMemo(() => props.turnId);
  const inlineBlockRegistry = createMemo(() => props.inlineBlockRegistry);
  const specBlockKind = createMemo(() => props.specBlockKind);
  const renderSpecBlock = createMemo(() => props.renderSpecBlock);
  const codeBlockAddon = createMemo(() => props.codeBlockAddon);

  const handleClick: JSX.EventHandler<HTMLDivElement, MouseEvent> = (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const anchor = target.closest<HTMLAnchorElement>('a[href^="#"]');
    if (anchor) {
      event.preventDefault();
      const href = anchor.getAttribute('href') ?? '';
      if (/^#[A-Za-z0-9\-_.:]+$/.test(href)) {
        const id = href.slice(1);
        const scope = anchor.closest('[data-passage-turn]');
        const destination =
          scope?.querySelector(`[id="${id}"]`) ?? anchor.ownerDocument?.getElementById(id);
        destination?.scrollIntoView({
          behavior: isInstantMotion() ? 'auto' : 'smooth',
          block: 'start',
        });
      }
      return;
    }
    handleNestedCodeAction(target);
  };

  return (
    <>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: delegates clicks for same-document fragment anchors */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: native anchor and button children handle keyboard activation */}
      <div
        ref={props.ref}
        data-passage-turn={props.turnId}
        data-passage-message={props.turnId}
        data-streaming={isStreaming() ? 'true' : 'false'}
        tabindex={props.turnId ? -1 : undefined}
        class={cn('ura-markdown', 'select-text', 'break-words', props.class)}
        onClick={handleClick}
      >
        <For keyed={false} each={blocks()}>
          {(block, index) => (
            <MarkdownBlockItem
              block={block}
              index={index}
              turnId={turnId}
              highlightCode={highlightCode}
              inlineBlockRegistry={inlineBlockRegistry}
              specBlockKind={specBlockKind}
              renderSpecBlock={renderSpecBlock}
              codeBlockAddon={codeBlockAddon}
            />
          )}
        </For>
      </div>
    </>
  );
}
