import type { JSX } from '@solidjs/web';
import type { PendingApprovalItem } from '@usagii/shared';
import { createEffect, createSignal, Show, useContext } from 'solid-js';
import { cn } from '../../lib/cn';
import { Button } from '../../primitives/controls/Button';
import { ShieldAlert } from '../../primitives/icon';
import { usePrimitiveTranslate } from '../../primitives/shared';
import { InlineApprovalsContext } from './inline-approvals';
import { SettingsChangeView, settingsChangeTag, settingsChangeTitle } from './SettingsChangeView';

export type ApprovalDecisionChoice = 'allow_once' | 'allow_tool_in_thread' | 'reject_once';

/** One waiting request: what the agent wants to do, and the answers. The same row beside a tool call and on the composer. */
export function ApprovalRow(props: {
  readonly item: PendingApprovalItem;
  /** Permission "Ask every time": no answer is remembered, so none is offered. */
  readonly asksEveryTime?: boolean;
  /** Docked on the composer, away from its tool call. Otherwise the row reports when its buttons are on screen. */
  readonly docked?: boolean;
  readonly onRespond?: (requestId: string, decision: ApprovalDecisionChoice) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const inline = useContext(InlineApprovalsContext);
  const [actions, setActions] = createSignal<HTMLElement>();
  const size = () => (props.docked ? 'sm' : 'xs');
  const respond = (decision: ApprovalDecisionChoice): void =>
    props.onRespond?.(props.item.requestId, decision);

  createEffect(
    () => ({ el: props.docked ? undefined : actions(), requestId: props.item.requestId }),
    ({ el, requestId }) => {
      if (!el || !inline) return;
      inline.report(requestId, true);
      const observer =
        typeof IntersectionObserver === 'function'
          ? new IntersectionObserver(
              (entries) => {
                const last = entries.at(-1);
                if (last) inline.report(requestId, last.intersectionRatio >= 0.5);
              },
              { threshold: 0.5 },
            )
          : undefined;
      observer?.observe(el);
      return () => {
        observer?.disconnect();
        inline.report(requestId, false);
      };
    },
  );

  return (
    <div data-pending-approval={props.item.requestId} class="ura-tool-approval-row">
      <div class="ura-tool-approval-info">
        <ShieldAlert class="size-4 shrink-0 text-safety-warning-fg" aria-hidden="true" />
        <span
          class={cn(
            'ura-tool-approval-title smart-scroll',
            props.item.toolKind === 'execute' && 'font-code',
          )}
        >
          {props.item.change ? settingsChangeTitle(t, props.item.change) : props.item.title}
        </span>
        <Show when={props.docked && props.item.change}>
          {(change) => <span class="ura-tool-approval-tag">{settingsChangeTag(t, change())}</span>}
        </Show>
      </div>
      <Show when={props.item.change}>{(change) => <SettingsChangeView change={change()} />}</Show>
      <div ref={setActions} class="ura-tool-approval-actions">
        <Button variant="destructive" size={size()} onClick={() => respond('reject_once')}>
          {t('chat.timeline.approvalReject')}
        </Button>
        <Show when={!props.item.change && !props.asksEveryTime}>
          <Button variant="secondary" size={size()} onClick={() => respond('allow_tool_in_thread')}>
            {t('chat.timeline.approvalAllowThread')}
          </Button>
        </Show>
        <Button variant="primary" size={size()} onClick={() => respond('allow_once')}>
          {t('chat.timeline.approvalAllowOnce')}
        </Button>
      </div>
    </div>
  );
}
