import type { JSX } from '@solidjs/web';
import type { PendingApprovalItem } from '@usagii/shared';
import { createEffect, createMemo, createSignal, createUniqueId, For, Show } from 'solid-js';
import type { HydratedActivity, HydratedPlanEntry } from '../../../lib/chat-session';
import { ChevronRight } from '../../../primitives/icon';
import { MarkdownStream } from '../../../primitives/markdown';
import { Collapse } from '../../../primitives/motion';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { useChatDetail } from '../chat-detail';
import { SteerBubble } from '../timeline/SteerBubble';
import { createTurnBlocks, type TurnBlock, type WorkGroupBlock } from './turn-blocks';
import { WorkGroup, type WorkGroupActions } from './WorkGroup';
import { countedSteps, formatWorkTime } from './work-words';

const blockText = (block: { kind: string; text?: string }): string =>
  block.kind === 'steer' || block.kind === 'message' ? (block.text ?? '') : '';

interface ThinkingBlockProps extends WorkGroupActions {
  /** The turn is still running. */
  readonly live: boolean;
  /** The reply below is being written, so nothing up here is. */
  readonly replying?: boolean;
  readonly turnId?: string;
  /** Thinking, tool calls and the messages in between, without the reply. */
  readonly activity: readonly HydratedActivity[];
  readonly plan: readonly HydratedPlanEntry[];
  readonly thoughtText: string;
  readonly startedAt?: number;
  /** How long the whole turn took. */
  readonly duration?: number;
  readonly pendingApprovals?: readonly PendingApprovalItem[];
}

/**
 * @feature ThinkingBlock
 * @invariants
 * - Everything a turn did before its reply, in order: a `WorkGroup` for the work between two messages, and those
 *   messages as normal text. Once the turn is over it folds to one "Worked for" line, and what is inside is only built
 *   when that is opened.
 * - Blocks are keyed by position: they are only added at the end, so each keeps its open state.
 * @consumers `ReasoningPillBlock`, `SideChatPane`
 */
export function ThinkingBlock(props: ThinkingBlockProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const id = createUniqueId();
  const detail = useChatDetail();
  const split = createTurnBlocks();
  const blocks = createMemo<readonly TurnBlock[]>(() =>
    split({
      live: props.live,
      replying: props.replying === true,
      activity: props.activity,
      plan: props.plan,
      thoughtText: props.thoughtText,
      startedAt: props.startedAt,
      pendingApprovals: props.pendingApprovals,
    }),
  );
  const steps = createMemo(() =>
    blocks().reduce((sum, block) => sum + (block.kind === 'group' ? block.rows.length : 0), 0),
  );
  const live = createMemo(() => props.live);
  /** Nothing folds away while the turn runs or waits for an answer. */
  const busy = createMemo(() => props.live || (props.pendingApprovals?.length ?? 0) > 0);

  const [now, setNow] = createSignal(Date.now());
  createEffect(live, (running) => {
    if (!running) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  });

  const [override, setOverride] = createSignal<boolean>();
  const unfolded = () => override() ?? detail().chatDetail === 'verbose';

  return (
    <Show when={blocks().length > 0}>
      <div
        class="ura-thinking-stack"
        data-live={live() ? 'true' : 'false'}
        aria-busy={live() ? 'true' : undefined}
      >
        <Show when={!busy()}>
          <button
            type="button"
            class="ura-work-fold"
            aria-expanded={unfolded() ? 'true' : 'false'}
            aria-controls={id}
            onClick={() => setOverride(!unfolded())}
          >
            <span class="ura-work-fold-label">
              {props.duration === undefined
                ? t('chat.work.worked')
                : t('chat.work.workedFor', {
                    time: formatWorkTime(t, Math.max(1000, props.duration)),
                  })}
            </span>
            <span class="ura-thinking-time">{countedSteps(t, steps())}</span>
            <ChevronRight class="ura-work-arrow size-4 shrink-0" aria-hidden="true" />
          </button>
        </Show>
        <div class="ura-thinking-stack ura-thinking-items" id={id}>
          <For keyed={false} each={blocks()}>
            {(block) => (
              <Show
                when={block().kind === 'steer' ? block() : undefined}
                fallback={
                  <Collapse open={busy() || unfolded()} lazy>
                    <div class="ura-thinking-item">
                      <Show
                        when={block().kind === 'group' ? block() : undefined}
                        fallback={
                          <MarkdownStream
                            turnId={props.turnId}
                            content={blockText(block())}
                            class="ura-chat-markdown ura-work-message"
                          />
                        }
                      >
                        {(work) => (
                          <WorkGroup
                            group={work() as WorkGroupBlock}
                            now={now()}
                            only={!busy() && blocks().length === 1}
                            onRespondApproval={props.onRespondApproval}
                            asksEveryTime={props.asksEveryTime}
                            onOpenFile={props.onOpenFile}
                            onFetchToolOutput={props.onFetchToolOutput}
                          />
                        )}
                      </Show>
                    </div>
                  </Collapse>
                }
              >
                {(steer) => (
                  <div class="ura-thinking-item">
                    <SteerBubble prompt={blockText(steer())} />
                  </div>
                )}
              </Show>
            )}
          </For>
        </div>
      </div>
    </Show>
  );
}
