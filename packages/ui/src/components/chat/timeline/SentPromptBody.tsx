import type { JSX } from '@solidjs/web';
import {
  codeRanges,
  decodeComposerRefArg,
  type HydratedMessagePart,
  rangeCursor,
} from '@usagii/shared';
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import { withoutSessionContext } from '../../../lib/chat-session';
import {
  referencePattern,
  referenceTarget,
  type SentReference,
} from '../../../lib/sent-references';
import { AttachmentChip } from '../../../primitives/controls/AttachmentChip';
import {
  FileTypeIcon,
  GitPullRequest,
  Globe,
  Image,
  IssueDot,
  MessageSquare,
} from '../../../primitives/icon';
import { ModalShell } from '../../../primitives/modal';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { REFERENCE_ICONS, referenceIcon, referenceKindLabel } from '../reference-kinds';

/**
 * How the composer writes an attached file, session or browser annotation, and the `!file:` mention of older chats.
 * An `@file:` counts only when it is one of the message's `references` and not in code: typed by hand it is just text.
 */
const REFERENCE =
  /\[(file|session|browser) (?:file|session|annotation):(.+?): (.*?)\]|(?<!\S)!(file|folder):(\S+)/;
const IMAGE_TOKEN = /\[image: ([^\]]*)\]/;

/** An attached picture at its place in the prompt: an inline chip with its name. */
function ImageReferenceChip(props: { readonly label: string }): JSX.Element {
  return (
    <AttachmentChip
      title={props.label}
      data={{ 'data-image-reference': props.label }}
      icon={<Image class="size-3 shrink-0" aria-hidden="true" />}
      label={props.label}
    />
  );
}

/**
 * Message text with everything attached to it shown as a chip under its name instead of its raw
 * reference. `references` is what went along (`sentReferences`); the same words typed by hand stay words.
 */
export function MessageText(props: {
  readonly text: string;
  readonly references?: ReadonlyMap<string, SentReference>;
  /** Names of pictures that went with the message. The same words typed by hand stay words. */
  readonly imageLabels?: ReadonlySet<string>;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const pieces = createMemo(() => {
    const out: Array<string | { kind: string; target: string; label: string; ref?: string }> = [];
    let end = 0;
    const sent = referencePattern(props.references?.keys() ?? []);
    const inCode = rangeCursor(codeRanges(props.text));
    const pattern = new RegExp(
      `(${sent ?? '(?!)'})|${REFERENCE.source}|${IMAGE_TOKEN.source}`,
      'g',
    );
    const imageLabels = props.imageLabels ?? new Set<string>();
    for (const match of props.text.matchAll(pattern)) {
      const [raw, known, attached, attachedTarget = '', name, mentioned, ref = '', imageLabel] =
        match;
      if (imageLabel !== undefined) {
        if (!imageLabels.has(imageLabel) || inCode(match.index)) continue;
        if (match.index > end) out.push(props.text.slice(end, match.index));
        out.push({ kind: 'image', target: imageLabel, label: imageLabel });
        end = match.index + raw.length;
        continue;
      }
      const reference = known ? props.references?.get(known) : undefined;
      const isFile = reference?.kind === 'file' || reference?.kind === 'folder';
      // Nobody types a session's id by hand, so that one is always its chip.
      if (reference && reference.kind !== 'thread' && inCode(match.index)) continue;
      if (match.index > end) out.push(props.text.slice(end, match.index));
      if (reference && !isFile) {
        const label = reference.label || t('chat.composer.attachments.kind.session');
        out.push({ kind: reference.kind, target: label, label, ref: raw });
        end = match.index + raw.length;
        continue;
      }
      if (reference) {
        const path = referenceTarget(raw);
        const last = path.split('/').filter(Boolean).at(-1) || path;
        out.push({ kind: reference.kind, target: path, label: last });
        end = match.index + raw.length;
        continue;
      }
      const target = mentioned ? decodeComposerRefArg(ref) : attachedTarget;
      const kind = mentioned ?? attached ?? '';
      out.push({ kind, target, label: name || target.split('/').at(-1) || target });
      end = match.index + raw.length;
    }
    if (end < props.text.length) out.push(props.text.slice(end));
    return out;
  });
  return (
    <For each={pieces()}>
      {(piece) => {
        if (typeof piece === 'string') return <span class="whitespace-pre-wrap">{piece}</span>;
        if (piece.kind === 'image') return <ImageReferenceChip label={piece.label} />;
        if (piece.ref) {
          const Icon = REFERENCE_ICONS[referenceIcon(piece.kind)];
          const target = piece.kind === 'thread' ? '' : referenceTarget(piece.ref);
          return (
            <AttachmentChip
              title={piece.target}
              data={{ 'data-reference': piece.kind }}
              preview={{
                kind: referenceKindLabel(t, piece.kind),
                title: piece.label,
                meta: target && target !== piece.label ? [target] : undefined,
              }}
              icon={<Icon class="size-3 shrink-0" aria-hidden="true" />}
              label={piece.label}
            />
          );
        }
        const isFile = piece.kind === 'file' || piece.kind === 'folder';
        const title = isFile ? piece.target : piece.kind === 'browser' ? piece.label : undefined;
        return (
          <AttachmentChip
            title={title}
            data={{ 'data-reference': piece.kind }}
            preview={{
              kind: t(
                `chat.composer.attachments.kind.${
                  piece.kind === 'folder'
                    ? 'folder'
                    : piece.kind === 'browser'
                      ? 'browser'
                      : piece.kind === 'session'
                        ? 'session'
                        : 'file'
                }`,
              ),
              title: piece.label,
              meta: isFile && piece.target !== piece.label ? [piece.target] : undefined,
            }}
            icon={
              isFile ? (
                <FileTypeIcon path={piece.label} class="size-3 shrink-0" />
              ) : piece.kind === 'browser' ? (
                <Globe class="size-3 shrink-0" aria-hidden="true" />
              ) : (
                <MessageSquare class="size-3 shrink-0" aria-hidden="true" />
              )
            }
            label={piece.label}
          />
        );
      }}
    </For>
  );
}

/** A sent picture's thumbnail; its name shows until the picture is there, unless `fallback` is off. */
function MessageImage(props: {
  readonly digest: string | undefined;
  readonly label: string;
  readonly read?: (digest: string) => Promise<string | undefined>;
  readonly fallback?: boolean;
}): JSX.Element {
  const [src, setSrc] = createSignal<string>();
  const [open, setOpen] = createSignal(false);
  let trigger: HTMLButtonElement | undefined;
  createEffect(
    () => ({ digest: props.digest, read: props.read }),
    ({ digest, read }) => {
      setSrc(undefined);
      if (!digest || !read) return undefined;
      let current = true;
      void read(digest)
        .then((url) => {
          if (current) setSrc(url);
        })
        .catch(() => undefined);
      return () => {
        current = false;
      };
    },
  );
  return (
    <Show
      when={src()}
      fallback={
        <Show when={props.fallback !== false}>
          <ImageReferenceChip label={props.label} />
        </Show>
      }
    >
      {(url) => (
        <>
          <button
            type="button"
            class="ura-chat-user-image"
            aria-label={props.label}
            ref={(el) => {
              trigger = el;
            }}
            onClick={() => setOpen(true)}
          >
            <img src={url()} alt="" />
          </button>
          <ModalShell
            open={open()}
            title={props.label}
            size="xl"
            layout="flush"
            origin={trigger}
            onClose={() => setOpen(false)}
          >
            <img class="ura-chat-user-image-zoom" src={url()} alt={props.label} />
          </ModalShell>
        </>
      )}
    </Show>
  );
}

/**
 * The sent prompt as the person wrote it: pictures as thumbnails above, and every attachment as an
 * inline chip at its part's place in the text. Falls back to parsing the prompt for older turns.
 */
export function SentPromptBody(props: {
  readonly parts: readonly HydratedMessagePart[];
  readonly prompt: string;
  readonly references?: ReadonlyMap<string, SentReference>;
  readonly readImage?: (digest: string) => Promise<string | undefined>;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const imageParts = createMemo(() => props.parts.filter((part) => part.kind === 'image'));
  const imageLabels = createMemo(() => new Set(imageParts().map((part) => part.label ?? 'image')));

  const renderPart = (part: HydratedMessagePart): JSX.Element => {
    if (part.kind === 'image') {
      return <ImageReferenceChip label={part.label ?? 'image'} />;
    }
    if (part.kind === 'forge_ref') {
      return (
        <AttachmentChip
          data={{ 'data-forge-ref': part.refId, 'data-denied': part.denied ? 'true' : 'false' }}
          icon={
            part.resourceKind === 'issue' ? (
              <IssueDot class="size-3 shrink-0" aria-hidden="true" />
            ) : (
              <GitPullRequest class="size-3 shrink-0" aria-hidden="true" />
            )
          }
          label={part.denied ? t('chat.timeline.deniedAttachment') : (part.label ?? '')}
          preview={
            part.denied
              ? undefined
              : {
                  kind: t(`chat.composer.attachments.kind.${part.resourceKind ?? 'pr'}`),
                  title: part.label,
                }
          }
        />
      );
    }
    return (
      <MessageText
        text={withoutSessionContext(part.text ?? '')}
        references={props.references}
        imageLabels={imageLabels()}
      />
    );
  };

  return (
    <>
      <Show when={imageParts().length > 0}>
        <div class="ura-chat-user-images">
          <For each={imageParts()}>
            {(part) => (
              <MessageImage
                digest={part.digest}
                label={part.label ?? 'image'}
                read={props.readImage}
                fallback={false}
              />
            )}
          </For>
        </div>
      </Show>
      <div class="break-words whitespace-pre-wrap">
        <Show
          when={props.parts.length > 0}
          fallback={
            <MessageText
              text={props.prompt}
              references={props.references}
              imageLabels={imageLabels()}
            />
          }
        >
          <For each={props.parts}>{(part) => renderPart(part)}</For>
        </Show>
      </div>
    </>
  );
}
