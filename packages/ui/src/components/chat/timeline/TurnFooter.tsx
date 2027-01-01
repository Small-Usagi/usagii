import type { JSX } from '@solidjs/web';
import { createMemo, Show } from 'solid-js';
import type { HydratedTurn } from '../../../lib/chat-session';
import { InlineAlert } from '../../../primitives/controls/InlineAlert';
import { PillButton } from '../../../primitives/controls/PillButton';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { useChatDetail } from '../chat-detail';
import { effortMeta } from '../composer/effort-levels';
import { HarnessIcon } from '../composer/harness-icons';
import { formatWorkTime } from '../thinking/work-words';

/**
 * @feature TurnFooter
 * @invariants
 * - One 20px line under a finished turn: the harness's icon, the model, and right after it the turn's buttons, which
 *   show on hover and keyboard focus. Harness, effort and time are in the model's hover text, and read out.
 * - It says nothing about how the turn ended: `TurnNotice` does that, in the turn itself.
 * - Follows the "Model and harness" and "Reply time" settings. With only the time on, the time takes the model's place.
 * @consumers `Timeline`, `SideChatPane`
 */
export function TurnFooter(props: {
  readonly turn: HydratedTurn;
  readonly modelName: string;
  readonly harnessName?: string | null;
  readonly children: JSX.Element;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const detail = useChatDetail();
  // An imported turn has one time only, so how long it took is not known.
  const time = createMemo(() => {
    const { startedAt, endedAt } = props.turn;
    if (!detail().showReplyTime || startedAt === undefined || endedAt === undefined) return '';
    return endedAt > startedAt ? formatWorkTime(t, Math.max(1000, endedAt - startedAt)) : '';
  });
  const details = createMemo(() => {
    const { effort } = props.turn;
    const level = effort && effort !== 'default' ? t(effortMeta(effort).labelKey) : '';
    return [props.harnessName, level && t('chat.composer.effort.trigger', { level }), time()]
      .filter(Boolean)
      .join(', ');
  });
  return (
    <footer class="ura-chat-footer">
      <Show
        when={detail().showReplyModel}
        fallback={
          <Show when={time()}>{(text) => <span class="ura-chat-model">{text()}</span>}</Show>
        }
      >
        <span
          class="ura-chat-harness"
          data-turn-meta={props.turn.turnId}
          data-tooltip={details() || undefined}
        >
          <Show when={props.turn.harnessId}>{(id) => <HarnessIcon id={id()} />}</Show>
          <span class="ura-chat-model">{props.modelName}</span>
          <Show when={details()}>{(text) => <span class="sr-only">, {text()}</span>}</Show>
        </span>
      </Show>
      <div class="ura-chat-hover-actions">{props.children}</div>
    </footer>
  );
}

/**
 * @feature TurnNotice
 * @invariants
 * - Why a turn ended early, in one sentence inside the turn: the error when there is one, else that it did not finish, or
 *   that it was stopped. A stop is no error, so it is calm and not announced. A turn that ended well shows nothing.
 * @consumers `Timeline`, `SideChatPane`
 */
export function TurnNotice(props: {
  readonly turn: HydratedTurn;
  readonly onRetry?: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const stopped = () => props.turn.status === 'stopped';
  const error = createMemo(() => {
    const { errorMessage, errorCode, needsReview, reason } = props.turn;
    if (errorMessage) return errorMessage;
    return errorCode || (stopped() && (needsReview || reason === 'adapter_failed'))
      ? t('chat.timeline.error.unfinished')
      : '';
  });
  return (
    <Show
      when={error()}
      fallback={
        <Show when={stopped()}>
          <InlineAlert tone="info" message={t('chat.timeline.stopped')} />
        </Show>
      }
    >
      {(message) => (
        <InlineAlert
          message={message()}
          action={
            stopped() && props.onRetry ? (
              <PillButton size="xs" variant="ghost" onClick={() => props.onRetry?.()}>
                {t('chat.timeline.error.retry')}
              </PillButton>
            ) : undefined
          }
        />
      )}
    </Show>
  );
}
