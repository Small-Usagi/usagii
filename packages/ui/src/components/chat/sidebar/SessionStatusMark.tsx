import type { JSX } from '@solidjs/web';
import type { ThreadListItem, ThreadReviewStatus } from '@usagii/shared';
import { Match, Switch, useContext } from 'solid-js';
import { DevServersContext } from '../../../features/devserver/host';
import { AlertCircle, CircleCheck, SourceCodeCircle } from '../../../primitives/icon';
import { usePrimitiveTranslate } from '../../../primitives/shared';

export interface SessionStatusMarkProps {
  readonly item: Pick<ThreadListItem, 'activeTurnId' | 'threadId'>;
  readonly status: ThreadReviewStatus;
  /** Set where a label beside the mark already names the status. */
  readonly decorative?: boolean;
}

/**
 * A session's status as one 14px mark: waiting for an answer, running, stopped with an error, finished. An
 * idle session shows whether a dev server it started is up, or no mark. */
export function SessionStatusMark(props: SessionStatusMarkProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const devServers = useContext(DevServersContext);
  const needsAttention = (): boolean => props.status === 'needs_input';
  const isRunning = (): boolean =>
    !needsAttention() && (props.item.activeTurnId !== null || props.status === 'running');
  const named = (label: string) =>
    props.decorative
      ? ({ 'aria-hidden': 'true' } as const)
      : ({ role: 'img', 'aria-label': label, title: label } as const);
  return (
    <Switch>
      <Match when={needsAttention()}>
        <span
          class="ura-thread-status-indicator"
          data-status="needs_input"
          {...named(t('chat.threads.status.attention'))}
        >
          <span class="ura-thread-attention-pulse" aria-hidden="true" />
          <AlertCircle class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        </span>
      </Match>
      <Match when={isRunning()}>
        <span class="ura-thread-running-indicator" {...named(t('chat.threads.runningBadge'))}>
          <span class="ura-thread-running-spinner" aria-hidden="true" />
        </span>
      </Match>
      <Match when={props.status === 'error' || props.status === 'needs_review'}>
        <span
          class="ura-thread-status-indicator"
          data-status="error"
          {...named(t('chat.threads.status.error'))}
        >
          <AlertCircle class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        </span>
      </Match>
      <Match when={props.status === 'completed'}>
        <span
          class="ura-thread-status-indicator"
          data-status="completed"
          {...named(t('chat.threads.status.completed'))}
        >
          <CircleCheck class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        </span>
      </Match>
      <Match when={devServers?.store.servesThread(props.item.threadId)}>
        <span
          class="ura-thread-status-indicator"
          data-status="dev-server"
          {...named(t('devserver.button.running'))}
        >
          <SourceCodeCircle class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        </span>
      </Match>
    </Switch>
  );
}
