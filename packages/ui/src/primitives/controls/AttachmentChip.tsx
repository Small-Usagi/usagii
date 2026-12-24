import type { JSX } from '@solidjs/web';
import { Dynamic } from '@solidjs/web';
import { createSignal, createUniqueId, For, Show } from 'solid-js';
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

/**
 * @primitive AttachmentPreviewCard
 * @invariants
 * - The body of a chip's preview: the kind and the name on top, then a picture, the facts and a passage, each
 *   only when given. Holds no controls.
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
      <Show when={props.preview.imageUrl}>
        {(url) => (
          <img class="ura-attach-preview-image" src={url()} alt={props.preview.imageAlt ?? ''} />
        )}
      </Show>
      <Show when={(props.preview.meta?.length ?? 0) > 0}>
        <p class="ura-attach-preview-meta">
          <For each={props.preview.meta}>{(line) => <span>{line}</span>}</For>
        </p>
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
