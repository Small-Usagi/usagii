import type { JSX } from '@solidjs/web';
import { createMemo, Show } from 'solid-js';
import type { HydratedTurn } from '../../../lib/chat-session';
import { getProviderIcon } from '../../../lib/provider-icon-catalog';
import { ArrowDown } from '../../../primitives/icon';
import { Collapse, LiveStatusPill } from '../../../primitives/motion';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { formatModelThinkingLabel } from '../thinking/thinking-phrases';
import { HarnessIcon } from './harness-icons';
import { ProviderMark } from './ProviderMark';

/** The catalog id of the logo of the company behind a turn's model: `deepseek` for `deepseek/deepseek-v4`. */
function modelMarkId(turn: Pick<HydratedTurn, 'providerId' | 'model'>): string | undefined {
  const parts = turn.model.split('/');
  return [
    parts.length > 1 ? parts.at(-2) : undefined,
    parts.at(-1)?.split(/[-_.:]/)[0],
    turn.providerId,
  ]
    .filter((id): id is string => Boolean(id))
    .find((id) => getProviderIcon(id) !== null);
}

/**
 * @feature ComposerStatus
 * @invariants
 * - "<model> is composing", held above the composer at its left edge for as long as a turn runs, wherever the chat is
 *   scrolled. Gone while the agent waits for the user: then it is not the model that is busy.
 * - The way back to the end of the chat sits at the right of the same line, over the chat, so it moves nothing.
 * - Folds with `<Collapse fade={false} lazy>` so height animates without promoting an opacity backdrop-filter root over the glass pill.
 * @consumers `ChatWorkspace`, `SideChatPane`
 */
export function ComposerStatus(props: {
  readonly turns: readonly HydratedTurn[];
  readonly waitingForUser: boolean;
  readonly modelName: (turn: HydratedTurn) => string;
  /** Given while the reader is away from the end of the chat. */
  readonly onGoToEnd?: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const open = createMemo(() => props.turns.findLast((turn) => turn.status === 'open'));
  const running = createMemo<HydratedTurn | undefined>((last) => open() ?? last);
  const active = () => open() !== undefined && !props.waitingForUser;
  return (
    <div class="ura-composer-status">
      <Collapse open={active()} fade={false} lazy class="ura-chat-column">
        <Show when={running()}>
          {(turn) => (
            <LiveStatusPill
              active={active()}
              label={formatModelThinkingLabel(t, props.modelName(turn()), turn().turnId)}
              icon={
                <Show
                  when={modelMarkId(turn())}
                  fallback={<HarnessIcon id={turn().harnessId ?? ''} />}
                >
                  {(id) => <ProviderMark providerId={id()} />}
                </Show>
              }
            />
          )}
        </Show>
      </Collapse>
      <div class="ura-chat-column relative">
        <Show when={props.onGoToEnd}>
          <button
            type="button"
            class="ura-chat-jump-btn"
            aria-label={t('chat.timeline.newOutput')}
            data-tooltip={t('chat.timeline.newOutput')}
            onClick={() => props.onGoToEnd?.()}
          >
            <ArrowDown class="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </Show>
      </div>
    </div>
  );
}
