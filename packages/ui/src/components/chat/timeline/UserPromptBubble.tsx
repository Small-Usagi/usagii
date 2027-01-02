import type { JSX } from '@solidjs/web';
import { parseUserTurnEnvelope } from '@usagii/shared';
import { createMemo, Show } from 'solid-js';
import { type HydratedTurn, withoutSessionContext } from '../../../lib/chat-session';
import { cn } from '../../../lib/cn';
import { createCopyFeedback } from '../../../lib/copy-feedback';
import { sentReferences } from '../../../lib/sent-references';
import { ChatBubble } from '../../../primitives/display/ChatBubble';
import { Check, Copy, History } from '../../../primitives/icon';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { SentPromptImages } from './SentImage';
import { SentPromptBody } from './SentPromptBody';

export { MessageText } from './SentPromptBody';

const LONG_PROMPT_CHAR_LIMIT = 240;
const LONG_PROMPT_LINE_LIMIT = 4;

export interface UserPromptBubbleProps {
  readonly turn: HydratedTurn;
  readonly stickyHeader: boolean;
  readonly collapseLongMessages: boolean;
  readonly expanded: boolean;
  readonly is12HourTime: boolean;
  readonly onToggleExpanded: () => void;
  readonly onRewind?: () => void;
  readonly readImage?: (digest: string) => Promise<string | undefined>;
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

  return (
    <div class={cn('ura-chat-user', { 'ura-chat-user-sticky': props.stickyHeader })}>
      <span class="sr-only">{t('chat.timeline.userRole')}</span>
      <span class="sr-only" role="status" aria-live="polite">
        {copied() ? t('chat.timeline.copied') : ''}
      </span>
      <SentPromptImages parts={props.turn.parts} readImage={props.readImage} />
      <ChatBubble
        data-passage-message={props.turn.turnId}
        tabindex={-1}
        class="ura-chat-user-bubble"
      >
        <div
          class={cn({
            'ura-chat-user-collapsed': isCollapsed(),
          })}
        >
          <SentPromptBody
            parts={props.turn.parts}
            prompt={promptText()}
            references={references()}
          />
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
        <Show when={props.onRewind}>
          {(onRewind) => (
            <button
              type="button"
              class="ura-chat-quiet-action ura-chat-icon-action"
              aria-label={t('chat.timeline.rewind')}
              aria-haspopup="dialog"
              data-tooltip={t('chat.timeline.rewindTooltip')}
              data-turn-rewind={props.turn.turnId}
              onClick={() => onRewind()()}
            >
              <History class="ura-chat-action-icon" aria-hidden="true" />
            </button>
          )}
        </Show>
      </div>
    </div>
  );
}
