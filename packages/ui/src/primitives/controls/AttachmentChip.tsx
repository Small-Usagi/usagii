import type { JSX } from '@solidjs/web';
import { Dynamic } from '@solidjs/web';
import { createEffect, createSignal, createUniqueId, For, Show } from 'solid-js';
import { X } from '../icon';
import { GlassPopover } from '../overlay/GlassPopover';
import { UnstyledButton } from './UnstyledButton';

/** Attributes for the chip's label when it is a button (opens a preview or a menu). */
export type AttachmentChipOpenProps = Omit<
  JSX.ButtonHTMLAttributes<HTMLButtonElement>,
  'class' | 'classList' | 'type' | 'children' | 'ref'
>;

/** What a chip's preview shows: its kind, its name, a few facts, a picture or a passage of text. */
export interface AttachmentChipPreview {
  /** What it is, such as `File`, `Session`, `Pull request`. */
  readonly kind: string;
  /** Full name or title; defaults to the chip's label. */
  readonly title?: string;
  /** Short facts under the title, such as a path, a size, a repository and number. */
  readonly meta?: readonly string[];
  /** A picture to show, such as an attached image or a page close-up. */
  readonly imageUrl?: string;
  /** Alt text for the picture. */
  readonly imageAlt?: string;
  /** A passage of text, such as a quote, a comment or a session's last message. */
  readonly body?: string;
  /** The start of a text file, shown in an inset box that fades out when it is cut short. */
  readonly excerpt?: AttachmentExcerpt;
}

/** The start of a text file for a chip's preview. */
export interface AttachmentExcerpt {
  readonly text: string;
  /** True when the file goes on past this text: the box fades out at the bottom. */
  readonly truncated?: boolean;
  /** Draws the text in the code font, for source files and data. */
  readonly mono?: boolean;
}

const EXCERPT_MAX_LINES = 12;
const EXCERPT_MAX_CHARS = 700;
const PROSE_EXTENSIONS = new Set(['md', 'mdx', 'markdown', 'txt', 'text', 'rst', 'adoc', 'log']);
const CODE_EXTENSIONS = new Set([
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'json',
  'jsonc',
  'yaml',
  'yml',
  'toml',
  'ini',
  'env',
  'css',
  'scss',
  'html',
  'htm',
  'xml',
  'svg',
  'py',
  'rb',
  'rs',
  'go',
  'java',
  'kt',
  'swift',
  'c',
  'h',
  'cpp',
  'hpp',
  'cs',
  'php',
  'sh',
  'bash',
  'zsh',
  'ps1',
  'sql',
  'csv',
  'tsv',
  'lua',
  'vue',
  'svelte',
  'dockerfile',
  'gitignore',
]);

/** Which kind of text a file holds, from its type and name: `prose`, `code`, or `undefined` when it is not text. */
export function attachmentTextKind(mimeType: string, name: string): 'prose' | 'code' | undefined {
  const ext = name.includes('.') ? (name.split('.').pop() ?? '').toLowerCase() : name.toLowerCase();
  if (PROSE_EXTENSIONS.has(ext)) return 'prose';
  if (CODE_EXTENSIONS.has(ext)) return 'code';
  if (mimeType === 'text/markdown' || mimeType === 'text/plain') return 'prose';
  if (mimeType.startsWith('text/') || /(json|xml|javascript|yaml|toml)$/.test(mimeType))
    return 'code';
  return undefined;
}

/** Cuts text to the preview's size: at most 12 lines and 700 characters, trailing blank lines dropped. */
export function clipAttachmentExcerpt(
  text: string,
  mono: boolean,
  more = false,
): AttachmentExcerpt | undefined {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let clipped = lines.slice(0, EXCERPT_MAX_LINES).join('\n');
  let truncated = more || lines.length > EXCERPT_MAX_LINES;
  if (clipped.length > EXCERPT_MAX_CHARS) {
    clipped = clipped.slice(0, EXCERPT_MAX_CHARS);
    truncated = true;
  }
  clipped = clipped.replace(/\s+$/, '');
  if (!clipped) return undefined;
  return { text: clipped, truncated, mono };
}

/** The start of a text file held as a `data:` URL, for its chip's preview; `undefined` when it is not text. */
export function textExcerptFromDataUrl(
  dataUrl: string | undefined,
  mimeType: string,
  name: string,
): AttachmentExcerpt | undefined {
  const kind = attachmentTextKind(mimeType, name);
  if (!kind || !dataUrl) return undefined;
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return undefined;
  const head = dataUrl.slice(0, comma);
  const payload = dataUrl.slice(comma + 1);
  try {
    let text: string;
    let more = false;
    if (head.endsWith(';base64')) {
      // Decode only the start: 4 KB of text is far more than the preview shows.
      const take = Math.min(payload.length, 5464);
      const bytes = Uint8Array.from(atob(payload.slice(0, take - (take % 4))), (c) =>
        c.charCodeAt(0),
      );
      text = new TextDecoder('utf-8').decode(bytes);
      more = take < payload.length;
    } else {
      let chunk = payload.slice(0, 8000).replace(/%[0-9a-fA-F]?$/, '');
      let decoded: string | undefined;
      for (let trim = 0; trim <= 3; trim += 1) {
        try {
          decoded = decodeURIComponent(chunk);
          break;
        } catch {
          const next = chunk.replace(/%[0-9a-fA-F]{2}$/, '');
          if (next === chunk) break;
          chunk = next;
        }
      }
      if (decoded === undefined) return undefined;
      text = decoded;
      more = payload.length > 8000;
    }
    if (text.includes('\u0000')) return undefined;
    return clipAttachmentExcerpt(text, kind === 'code', more);
  } catch {
    return undefined;
  }
}

export interface AttachmentChipProps {
  /** The icon in front of the name: a file-type icon, an image, a session, a pull request. */
  readonly icon?: JSX.Element;
  /** The name shown in the chip; it truncates past the chip's width. */
  readonly label: string;
  /** Hidden words read before the name, such as `File: `. */
  readonly srPrefix?: string;
  /** Tooltip on the whole chip, such as the full path. */
  readonly title?: string;
  /** Element to render: `span` in text, `li` in a list. Defaults to `span`. */
  readonly as?: 'span' | 'li';
  /** Makes the label a button with the caller's own behaviour; its attributes go here. */
  readonly open?: AttachmentChipOpenProps;
  /** Makes the label a button that opens this preview above the chip. Ignored when `open` is given. */
  readonly preview?: AttachmentChipPreview;
  /** Accessible name of the preview button, such as `Preview design-spec.md`. */
  readonly previewLabel?: string;
  /** Shows the X; called when it is pressed. */
  readonly onRemove?: () => void;
  /** Accessible name of the X, such as `Remove design-spec.md`. */
  readonly removeLabel?: string;
  /** Extra attributes on the X, such as pointer handlers. */
  readonly removeProps?: Omit<
    JSX.ButtonHTMLAttributes<HTMLButtonElement>,
    'class' | 'classList' | 'type' | 'children' | 'ref' | 'onClick' | 'aria-label'
  >;
  /** Data attributes for the chip, such as `data-ref-kind` or `data-failed`. */
  readonly data?: Readonly<Record<`data-${string}`, string | undefined>>;
  readonly ref?: (el: HTMLElement) => void;
}

/** The inset box for a file's first lines; the text fades out over its last lines when the file goes on or the box clips it. */
function AttachmentExcerptBox(props: { readonly excerpt: AttachmentExcerpt }): JSX.Element {
  const [clipped, setClipped] = createSignal(false);
  const [el, setEl] = createSignal<HTMLPreElement | undefined>(undefined);
  createEffect(
    () => [el(), props.excerpt.text] as const,
    ([node]) => {
      if (!node) return undefined;
      const measure = (): void => {
        setClipped(node.scrollHeight > node.clientHeight + 1);
      };
      const frame = requestAnimationFrame(measure);
      // Re-measure when the box changes size too, so the fade follows text that rewraps.
      const observer =
        typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
      observer?.observe(node);
      return () => {
        cancelAnimationFrame(frame);
        observer?.disconnect();
      };
    },
  );
  return (
    <div class="ura-attach-preview-excerpt" data-mono={props.excerpt.mono ? 'true' : undefined}>
      <pre
        ref={setEl}
        class="ura-attach-preview-excerpt-text"
        data-faded={props.excerpt.truncated || clipped() ? 'true' : undefined}
      >
        {props.excerpt.text}
      </pre>
    </div>
  );
}

/**
 * @primitive AttachmentPreviewCard
 * @invariants
 * - The body of a chip's preview: the kind on top, the full name (wrapping to three lines), the facts, then a
 *   picture, the start of a text file in an inset box, or a passage, each only when given. Holds no controls.
 * @consumers `AttachmentChip`
 */
export function AttachmentPreviewCard(props: {
  readonly preview: AttachmentChipPreview;
  readonly label: string;
  readonly icon?: JSX.Element;
}): JSX.Element {
  return (
    <div class="ura-attach-preview">
      <div class="ura-attach-preview-head">
        {props.icon}
        <span class="ura-attach-preview-kind">{props.preview.kind}</span>
      </div>
      <p class="ura-attach-preview-title">{props.preview.title ?? props.label}</p>
      <Show when={(props.preview.meta?.length ?? 0) > 0}>
        <p class="ura-attach-preview-meta">
          <For each={props.preview.meta}>{(line) => <span>{line}</span>}</For>
        </p>
      </Show>
      <Show when={props.preview.imageUrl}>
        {(url) => (
          <img class="ura-attach-preview-image" src={url()} alt={props.preview.imageAlt ?? ''} />
        )}
      </Show>
      <Show when={props.preview.excerpt}>
        {(excerpt) => <AttachmentExcerptBox excerpt={excerpt()} />}
      </Show>
      <Show when={props.preview.body?.trim()}>
        {(body) => <p class="ura-attach-preview-body">{body()}</p>}
      </Show>
    </div>
  );
}

/**
 * @primitive AttachmentChip
 * @invariants
 * - The one chip for an attached file, picture, session, pull request, issue, quote or browser annotation: a
 *   soft pill (`.ura-chat-ref-chip`, pill radius, rest fill, no border) with an icon, the name and an optional X.
 * - Markup: `.ura-chat-ref-chip` > `.ura-chat-ref-chip-label` (a `<span>`, or a button when `open` or `preview`
 *   is given) holding the icon, the hidden prefix and the truncating name, then the `.ura-chat-ref-chip-remove`
 *   X. `ComposerInlineEditor` builds the same markup in plain DOM for chips inside its editable text.
 * - With `preview`, pressing the label opens an `AttachmentPreviewCard` in a `GlassPopover` above the chip; a
 *   second press, Escape or a click outside closes it.
 * - No `class` prop: states come from data attributes (`data-failed="true"` draws a red outline).
 * - Uses `UnstyledButton` recipes for the label and the X, and semantic `--ura-*` tokens only.
 * @consumers `InlineAttachmentBar`, `UserPromptBubble`, `GenUiReferenceChips`, `GithubAttachWindow`
 */
export function AttachmentChip(props: AttachmentChipProps): JSX.Element {
  const previewId = `ura-attach-preview-${createUniqueId()}`;
  const [previewOpen, setPreviewOpen] = createSignal(false);
  let chip: HTMLElement | undefined;
  const inner = (): JSX.Element => (
    <>
      {props.icon}
      <Show when={props.srPrefix}>
        <span class="sr-only">{props.srPrefix}</span>
      </Show>
      <span class="truncate">{props.label}</span>
    </>
  );
  return (
    <Dynamic
      component={props.as ?? 'span'}
      ref={(el: HTMLElement) => {
        chip = el;
        props.ref?.(el);
      }}
      class="ura-chat-ref-chip"
      title={props.title}
      {...(props.data ?? {})}
    >
      <Show
        when={props.open}
        fallback={
          <Show
            when={props.preview}
            fallback={<span class="ura-chat-ref-chip-label">{inner()}</span>}
          >
            <UnstyledButton
              type="button"
              variant="ref-chip-label"
              aria-haspopup="dialog"
              aria-expanded={previewOpen() ? 'true' : 'false'}
              aria-controls={previewOpen() ? previewId : undefined}
              aria-label={props.previewLabel}
              onClick={() => setPreviewOpen((v) => !v)}
            >
              {inner()}
            </UnstyledButton>
          </Show>
        }
      >
        {(open) => (
          <UnstyledButton type="button" variant="ref-chip-label" {...open()}>
            {inner()}
          </UnstyledButton>
        )}
      </Show>
      <Show when={props.onRemove}>
        <UnstyledButton
          type="button"
          variant="ref-chip-remove"
          aria-label={props.removeLabel}
          title={props.removeLabel}
          {...(props.removeProps ?? {})}
          onClick={() => props.onRemove?.()}
        >
          <X class="w-3 h-3 stroke-icon" aria-hidden="true" />
        </UnstyledButton>
      </Show>
      <Show when={!props.open && props.preview}>
        {(preview) => (
          <GlassPopover
            open={previewOpen()}
            onClose={() => setPreviewOpen(false)}
            id={previewId}
            role="dialog"
            ariaLabel={preview().title ?? props.label}
            placement="up"
            align="start"
            padding="compact"
            anchorEl={() => chip}
          >
            <AttachmentPreviewCard preview={preview()} label={props.label} icon={props.icon} />
          </GlassPopover>
        )}
      </Show>
    </Dynamic>
  );
}
