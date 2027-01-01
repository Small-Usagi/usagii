import type { JSX } from '@solidjs/web';
import type { PendingApprovalItem } from '@usagii/shared';
import { createEffect, createSignal, For, Show } from 'solid-js';
import { Check, ListTree } from '../../../primitives/icon';
import { BounceDots } from '../../../primitives/motion';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { ApprovalRow } from '../ApprovalRow';
import { useChatDetail } from '../chat-detail';
import { ToolCard } from './ToolCard';
import type { ToolRowActions } from './ToolRow';
import type { WorkGroupBlock } from './turn-blocks';
import { WorkKindIcon } from './WorkKindIcon';
import { FailureMark } from './WorkRowFrame';
import { WorkRows } from './WorkRows';
import { workGroupLabel } from './work-words';

export type ThinkingApprovalDecision = 'allow_once' | 'allow_tool_in_thread' | 'reject_once';

export interface WorkGroupActions extends ToolRowActions {
  readonly onRespondApproval?: (requestId: string, decision: ThinkingApprovalDecision) => void;
  /** Permission "Ask every time": no answer is remembered, so none is offered. */
  readonly asksEveryTime?: boolean;
}

const SHOWN_KINDS = 3;

/**
 * What stands before a group's title. Closed: the kinds of work as stacked icons. Open: the stack folds into one list
 * icon above the row icons. Working: bouncing dots take that place.
 */
function GroupLead(props: { readonly group: WorkGroupBlock }): JSX.Element {
  const kinds = () => [...props.group.counts.keys()];
  const more = () => kinds().length - SHOWN_KINDS;
  return (
    <>
      <span class="ura-work-dots" aria-hidden="true">
        <BounceDots active={props.group.active} />
      </span>
      <span class="ura-work-stack" aria-hidden="true">
        <span class="ura-tool-icon-stack">
          <For each={kinds().slice(0, SHOWN_KINDS)}>
            {(kind) => (
              <span class="ura-tool-icon-badge">
                <WorkKindIcon kind={kind} class="size-3 shrink-0" />
              </span>
            )}
          </For>
          <Show when={more() > 0}>
            <span class="ura-tool-icon-badge ura-tool-icon-more">+{more()}</span>
          </Show>
        </span>
        <span class="ura-work-list-icon">
          <ListTree class="size-4 shrink-0" />
        </span>
      </span>
    </>
  );
}

/**
 * @feature WorkGroup
 * @invariants
 * - Everything the agent did between two of its messages, thinking and tool calls alike, in the order it happened.
 * - Opens by itself while it is worked on (chat detail "normal") or always ("verbose"), folds when the agent starts to
 *   write, and stays how the user put it. A question to the user opens it again.
 * - The tick stays when a step failed: the agent went on. A yellow triangle counts the failed steps.
 * @consumers `ThinkingBlock`
 */
export function WorkGroup(
  props: WorkGroupActions & {
    readonly group: WorkGroupBlock;
    /** Ticks once a second while the turn runs. */
    readonly now: number;
    /** The only thing in the turn, so it is open once the turn is unfolded. */
    readonly only: boolean;
  },
): JSX.Element {
  const t = usePrimitiveTranslate();
  const detail = useChatDetail();
  const [override, setOverride] = createSignal<boolean>();
  const approvals = (): readonly PendingApprovalItem[] => props.group.approvals;
  const open = () =>
    override() ??
    (approvals().length > 0 ||
      detail().chatDetail === 'verbose' ||
      props.only ||
      (detail().chatDetail === 'normal' && props.group.active));

  // Each question opens the group once, also after the user closed it; closing it again is respected.
  let seen: ReadonlySet<string> = new Set();
  createEffect(
    () => approvals().map((item) => item.requestId),
    (ids) => {
      const isNew = ids.some((id) => !seen.has(id));
      seen = new Set(ids);
      if (isNew) setOverride(undefined);
    },
  );

  const time = (): number | undefined => {
    const { active, startedAt, endedAt } = props.group;
    const until = active ? props.now : endedAt;
    if (startedAt === undefined || until === undefined) return undefined;
    return active ? Math.max(0, until - startedAt) : Math.max(1000, until - startedAt);
  };
  const failed = (count: number): string =>
    count === 1 ? t('chat.work.failedOne') : t('chat.work.failedMany', { count });

  return (
    <ToolCard
      lead={<GroupLead group={props.group} />}
      label={workGroupLabel(t, props.group)}
      marks={
        <Show when={props.group.failures}>
          {(count) => <FailureMark label={failed(count())} count={count()} />}
        </Show>
      }
      active={props.group.active}
      time={time()}
      status={
        <Show when={!props.group.active}>
          <Check class="size-3 text-status-success-fg shrink-0" aria-hidden="true" />
        </Show>
      }
      open={open()}
      empty={props.group.rows.length === 0 && approvals().length === 0}
      onToggle={() => setOverride(!open())}
    >
      <Show when={props.group.rows.length > 0}>
        <WorkRows
          rows={props.group.rows}
          now={props.now}
          onOpenFile={props.onOpenFile}
          onFetchToolOutput={props.onFetchToolOutput}
        />
      </Show>
      <Show when={approvals().length > 0}>
        <section class="ura-tool-approvals" aria-label={t('chat.timeline.approvalHeading')}>
          <For each={approvals()}>
            {(item) => (
              <ApprovalRow
                item={item}
                asksEveryTime={props.asksEveryTime}
                onRespond={props.onRespondApproval}
              />
            )}
          </For>
        </section>
      </Show>
    </ToolCard>
  );
}
