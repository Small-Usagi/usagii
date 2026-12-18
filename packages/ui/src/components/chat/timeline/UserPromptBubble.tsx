import type { JSX } from '@solidjs/web';
import { type HydratedMessagePart, parseUserTurnEnvelope } from '@usagii/shared';
import { createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import type { HydratedTurn } from '../../../lib/chat-session';
import { cn } from '../../../lib/cn';
import { Check, Copy } from '../../../primitives/icon';
import { usePrimitiveTranslate } from '../../primitives/shared';

const LONG_PROMPT_CHAR_LIMIT = 240;
const LONG_PROMPT_LINE_LIMIT = 4;

export interface UserPromptBubbleProps {
  readonly turn: HydratedTurn;
  readonly stickyHeader: boolean;
  readonly collapseLongMessages: boolean;
  readonly expanded: boolean;
  readonly is12HourTime: boolean;
  readonly onToggleExpanded: () => void;
}

/** User prompt bubble with attachment pills, long-prompt collapse disclosure, and timestamp. */
export function UserPromptBubble(props: UserPromptBubbleProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [copied, setCopied] = createSignal(false);
  let copyTimer: ReturnType<typeof setTimeout> | undefined;

  onCleanup(() => {
    if (copyTimer !== undefined) clearTimeout(copyTimer);
  });

  /** The user's words: composer envelope blocks (`<attached_context>` …) are model-only. */
  const promptText = () => parseUserTurnEnvelope(props.turn.prompt).prompt;
  /** What Copy puts on the clipboard: the text parts typed, or the plain prompt. */
  const messageText = () =>
    props.turn.parts.length
      ? props.turn.parts.map((part) => (part.kind === 'text' ? part.text : '')).join('')
      : promptText();
  const canCollapse = createMemo(() => {
    if (!props.collapseLongMessages) return false;
    const text = messageText();
    return text.length > LONG_PROMPT_CHAR_LIMIT || text.split('\n').length > LONG_PROMPT_LINE_LIMIT;
  });

  const isCollapsed = () => canCollapse() && !props.expanded;

  const copyMessage = () => {
    const clipboard = navigator.clipboard;
    if (!clipboard?.writeText) return;
    void clipboard.writeText(messageText()).then(
      () => {
        setCopied(true);
        if (copyTimer !== undefined) clearTimeout(copyTimer);
        copyTimer = setTimeout(() => {
          copyTimer = undefined;
          setCopied(false);
        }, 1800);
      },
      () => undefined,
    );
  };

  const renderUserPart = (part: HydratedMessagePart): JSX.Element => {
    if (part.kind === 'image') {
      return (
        <span class="inline-flex items-center gap-1 rounded-pill border border-solid border-border-subtle bg-element-fill-rest px-2 py-1 text-caption text-fg-secondary">
          <span>[image: {part.label ?? 'image'}]</span>
        </span>
      );
    }
    if (part.kind === 'forge_ref') {
      return (
        <span
          data-forge-ref={part.refId}
          data-denied={part.denied ? 'true' : 'false'}
          class="inline-flex items-center gap-1 rounded-pill border border-solid border-border-subtle bg-element-fill-rest px-2 py-1 text-caption text-fg-secondary"
        >
          <span>{part.denied ? t('chat.timeline.deniedAttachment') : part.label}</span>
        </span>
      );
    }
    return <span class="whitespace-pre-wrap">{part.text}</span>;
  };

  return (
    <div class={cn('ura-chat-user', { 'ura-chat-user-sticky': props.stickyHeader })}>
      <span class="sr-only">{t('chat.timeline.userRole')}</span>
      <div data-passage-message={props.turn.turnId} tabindex={-1} class="ura-chat-user-bubble">
        <div
          class={cn('break-words', {
            'whitespace-pre-wrap': props.turn.parts.length === 0,
            // The line clamp needs inline content, not flex items.
            'flex flex-wrap items-center gap-2': props.turn.parts.length > 0 && !isCollapsed(),
            'ura-chat-user-collapsed': isCollapsed(),
          })}
        >
          <Show when={props.turn.parts.length > 0} fallback={promptText()}>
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
      </div>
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
          onClick={copyMessage}
        >
          <Show when={copied()} fallback={<Copy class="ura-chat-action-icon" aria-hidden="true" />}>
            <Check class="ura-chat-action-icon" aria-hidden="true" />
          </Show>
        </button>
      </div>
    </div>
  );
}
