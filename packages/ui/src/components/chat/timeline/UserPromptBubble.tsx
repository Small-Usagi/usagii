import type { JSX } from '@solidjs/web';
import {
  codeRanges,
  decodeComposerRefArg,
  type HydratedMessagePart,
  parseUserTurnEnvelope,
  rangeCursor,
} from '@usagii/shared';
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import { type HydratedTurn, withoutSessionContext } from '../../../lib/chat-session';
import { cn } from '../../../lib/cn';
import { createCopyFeedback } from '../../../lib/copy-feedback';
import {
  referencePattern,
  referenceTarget,
  type SentReference,
  sentReferences,
} from '../../../lib/sent-references';
import { AttachmentChip } from '../../../primitives/controls/AttachmentChip';
import { ChatBubble } from '../../../primitives/display/ChatBubble';
import {
  Check,
  Copy,
  FileTypeIcon,
  GitPullRequest,
  Globe,
  Image,
  IssueDot,
  MessageSquare,
} from '../../../primitives/icon';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { REFERENCE_ICONS, referenceIcon, referenceKindLabel } from '../reference-kinds';

const LONG_PROMPT_CHAR_LIMIT = 240;
const LONG_PROMPT_LINE_LIMIT = 4;

export interface UserPromptBubbleProps {
  readonly turn: HydratedTurn;
  readonly stickyHeader: boolean;
  readonly collapseLongMessages: boolean;
  readonly expanded: boolean;
  readonly is12HourTime: boolean;
  readonly onToggleExpanded: () => void;
  readonly readImage?: (digest: string) => Promise<string | undefined>;
}

/**
 * How the composer writes an attached file, session or browser annotation, and the `!file:` mention of older chats.
 * An `@file:` counts only when it is one of the message's `references` and not in code: typed by hand it is just text.
 */
const REFERENCE =
  /\[(file|session|browser) (?:file|session|annotation):(.+?): (.*?)\]|(?<!\S)!(file|folder):(\S+)/;

/**
 * Message text with everything attached to it shown as a chip under its name instead of its raw
 * reference. `references` is what went along (`sentReferences`); the same words typed by hand stay words.
 */
export function MessageText(props: {
  readonly text: string;
  readonly references?: ReadonlyMap<string, SentReference>;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const pieces = createMemo(() => {
    const out: Array<string | { kind: string; target: string; label: string; ref?: string }> = [];
    let end = 0;
    const sent = referencePattern(props.references?.keys() ?? []);
    const inCode = rangeCursor(codeRanges(props.text));
    const pattern = new RegExp(`(${sent ?? '(?!)'})|${REFERENCE.source}`, 'g');
    for (const match of props.text.matchAll(pattern)) {
      const [raw, known, attached, attachedTarget = '', name, mentioned, ref = ''] = match;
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

/** A sent picture; its name shows until the picture is there, and stays when it can't be read. */
export function MessageImage(props: {
  readonly digest: string | undefined;
  readonly label: string;
  readonly read: UserPromptBubbleProps['readImage'];
}): JSX.Element {
  const [src, setSrc] = createSignal<string>();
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
        <AttachmentChip
          icon={<Image class="size-3 shrink-0" aria-hidden="true" />}
          label={props.label}
        />
      }
    >
      {(url) => (
        <img class="ura-chat-user-image" src={url()} alt={props.label} title={props.label} />
      )}
    </Show>
  );
}

/** User prompt bubble with attachment pills, long-prompt collapse disclosure, and timestamp. */
export function UserPromptBubble(props: UserPromptBubbleProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const copyFeedback = createCopyFeedback();
  const copied = () => copyFeedback.copiedKey() === 'message';

  /** The user's words: composer envelope blocks (`<attached_context>` …) are model-only. */
  const promptText = () => withoutSessionContext(parseUserTurnEnvelope(props.turn.prompt).prompt);
  const references = createMemo(() => sentReferences(props.turn.prompt));
  /** What Copy puts on the clipboard: the text parts typed, or the plain prompt. */
  const messageText = () =>
    props.turn.parts.length
      ? props.turn.parts
          .map((part) => (part.kind === 'text' ? withoutSessionContext(part.text ?? '') : ''))
          .join('')
      : promptText();
  const canCollapse = createMemo(() => {
    if (!props.collapseLongMessages) return false;
    const text = messageText();
    return text.length > LONG_PROMPT_CHAR_LIMIT || text.split('\n').length > LONG_PROMPT_LINE_LIMIT;
  });

  const isCollapsed = () => canCollapse() && !props.expanded;

  const renderUserPart = (part: HydratedMessagePart): JSX.Element => {
    if (part.kind === 'image') {
      return (
        <MessageImage digest={part.digest} label={part.label ?? 'image'} read={props.readImage} />
      );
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
    return <MessageText text={withoutSessionContext(part.text ?? '')} references={references()} />;
  };

  return (
    <div class={cn('ura-chat-user', { 'ura-chat-user-sticky': props.stickyHeader })}>
      <span class="sr-only">{t('chat.timeline.userRole')}</span>
      <span class="sr-only" role="status" aria-live="polite">
        {copied() ? t('chat.timeline.copied') : ''}
      </span>
      <ChatBubble
        data-passage-message={props.turn.turnId}
        tabindex={-1}
        class="ura-chat-user-bubble"
      >
        <div
          class={cn('break-words', {
            'whitespace-pre-wrap': props.turn.parts.length === 0,
            // The line clamp needs inline content, not flex items.
            'flex flex-wrap items-center gap-2': props.turn.parts.length > 0 && !isCollapsed(),
            'ura-chat-user-collapsed': isCollapsed(),
          })}
        >
          <Show
            when={props.turn.parts.length > 0}
            fallback={<MessageText text={promptText()} references={references()} />}
          >
            <For each={props.turn.parts}>{(part) => renderUserPart(part)}</For>
          </Show>
        </div>
        <Show when={canCollapse()}>
          <button
            type="button"
            class="ura-chat-user-more"
            aria-expanded={props.expanded ? 'true' : 'false'}
            onClick={() => props.onToggleExpanded()}
          >
            {props.expanded ? t('chat.timeline.showLess') : t('chat.timeline.showMore')}
          </button>
        </Show>
      </ChatBubble>
      <div class="ura-chat-user-meta">
        <Show
          when={props.turn.startedAt !== undefined ? new Date(props.turn.startedAt) : undefined}
          keyed
        >
          {(startedAt) => (
            <time class="ura-chat-user-time" datetime={startedAt.toISOString()}>
              {startedAt.toLocaleTimeString(document.documentElement.lang || undefined, {
                hour: '2-digit',
                minute: '2-digit',
                hour12: props.is12HourTime,
              })}
            </time>
          )}
        </Show>
        <button
          type="button"
          class="ura-chat-quiet-action ura-chat-icon-action ura-chat-user-copy"
          aria-label={t('chat.timeline.copyMessage')}
          data-tooltip={t('chat.timeline.copyMessage')}
          disabled={!messageText().trim()}
          onClick={() => copyFeedback.copy('message', messageText())}
        >
          <Show when={copied()} fallback={<Copy class="ura-chat-action-icon" aria-hidden="true" />}>
            <Check class="ura-chat-action-icon" aria-hidden="true" />
          </Show>
        </button>
      </div>
    </div>
  );
}
