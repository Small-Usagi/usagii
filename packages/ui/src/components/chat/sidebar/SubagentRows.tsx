import type { JSX } from '@solidjs/web';
import type { SubagentRunState } from '@usagii/shared';
import { createMemo, For, Show } from 'solid-js';
import { cn } from '../../../lib/cn';
import { Bot, CircleCheck, X } from '../../../primitives/icon';
import { Collapse } from '../../../primitives/motion';
import { usePrimitiveTranslate } from '../../../primitives/shared';

export interface SubagentRowsProps {
  /** Id of the nested list, named by the session row's disclosure pill (`aria-controls`). */
  readonly id: string;
  /** The parent session's name, for the list's accessible name. */
  readonly parentTitle: string;
  readonly open: boolean;
  readonly runs: readonly SubagentRunState[];
  /** The run shown in the Subagent Side Chat pane right now (null: none). */
  readonly activeRunId: string | null;
  readonly onOpenRun: (runId: string) => void;
}

/** The name a run shows: its profile's name, else the profile id. */
export function subagentRunLabel(run: SubagentRunState): string {
  return run.profileName ?? run.profileId;
}

const isLive = (run: SubagentRunState): boolean =>
  run.status === 'running' || run.status === 'pending';

/**
 * A session's subagents, nested under its row in the sessions pane: one 28px row per run (robot,
 * name, progress or status, status mark), newest last, inside `<Collapse>` so it opens and closes
 * with the accordion timing. A plain `<li>` after the session's row holds it, so the session row
 * itself stays the drag source and FLIP item. Clicking a row opens that run in the Subagent Side
 * Chat pane.
 */
export function SubagentRows(props: SubagentRowsProps): JSX.Element {
  const t = usePrimitiveTranslate();
  // Keyed by runId: live `subagent.update` frames replace run objects, and an identity-keyed
  // <For> would remount every row.
  const runsById = createMemo(() => new Map(props.runs.map((run) => [run.runId, run] as const)));
  const runIds = createMemo(() => props.runs.map((run) => run.runId));

  const meta = (run: SubagentRunState): string =>
    isLive(run)
      ? `${run.currentStep}/${run.totalSteps}`
      : t(`subagents.status.${run.status}` as 'subagents.status.completed');

  return (
    <li class="ura-thread-subagents">
      <Collapse open={props.open} lazy>
        <ul
          id={props.id}
          class="ura-thread-list ura-thread-subagent-list"
          aria-label={t('chat.threads.subagentsList', { title: props.parentTitle })}
        >
          <For each={runIds()}>
            {(runId) => (
              <Show when={runsById().get(runId)}>
                {(run) => (
                  <li
                    class={cn('ura-thread-row ura-thread-subagent-row', {
                      'is-selected': props.activeRunId === runId,
                    })}
                    data-status={run().status}
                  >
                    <button
                      type="button"
                      class="ura-thread-row-main"
                      aria-current={props.activeRunId === runId ? 'true' : undefined}
                      onClick={() => props.onOpenRun(runId)}
                    >
                      <span class="ura-thread-row-title font-label text-fg-secondary">
                        <Bot class="stroke-icon ura-thread-subagent-icon" aria-hidden="true" />
                        <span class="ura-fade-end">{subagentRunLabel(run())}</span>
                      </span>
                    </button>
                    <span class="ura-thread-subagent-trail">
                      <span class="ura-thread-subagent-meta">{meta(run())}</span>
                      <span class="ura-thread-subagent-mark" aria-hidden="true">
                        <Show when={isLive(run())}>
                          <span class="ura-thread-running-spinner" />
                        </Show>
                        <Show when={run().status === 'completed'}>
                          <CircleCheck class="stroke-icon" data-tone="success" />
                        </Show>
                        <Show when={run().status === 'failed'}>
                          <X class="stroke-icon" data-tone="error" />
                        </Show>
                      </span>
                    </span>
                  </li>
                )}
              </Show>
            )}
          </For>
        </ul>
      </Collapse>
    </li>
  );
}
