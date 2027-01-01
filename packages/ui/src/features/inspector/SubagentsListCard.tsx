import type { JSX } from '@solidjs/web';
import type { SubagentProfile, SubagentRunState } from '@usagii/shared';
import { createMemo, createSignal, For, Show } from 'solid-js';
import type { ChatSession } from '../../lib/chat-session';
import { isHarnessRun } from '../../lib/harness-subagents';
import { SectionCard } from '../../primitives/display';
import { createFlipList } from '../../primitives/motion';
import { usePrimitiveTranslate } from '../../primitives/shared';
import { matchPendingApprovalForRun, SubagentInspectorCard } from '../subagents';

export interface SubagentsListCardProps {
  readonly session: ChatSession;
  readonly subagentRuns?: readonly SubagentRunState[];
  readonly subagentProfiles?: readonly SubagentProfile[];
  readonly activeSubagentSideChatId?: string | null;
  readonly onOpenSubagentSideChat?: (runId: string) => void;
  readonly onAbortSubagent?: (run: SubagentRunState) => void;
  readonly onRetrySubagent?: (run: SubagentRunState) => void;
}

function sameIdList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

/** Collapsible Inspector card listing the session's subagent runs via shared {@link SectionCard}. */
export function SubagentsListCard(props: SubagentsListCardProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [subagentsExpanded, setSubagentsExpanded] = createSignal(true);
  const subagentsFlipRef = createFlipList();

  const subagentRuns = (): readonly SubagentRunState[] => props.subagentRuns ?? [];
  // Keyed by runId (not object identity): live `subagent.update` frames replace run objects every
  // ~16 ms, and an identity-keyed <For> would remount every card (losing collapse/popover state).
  const subagentRunsById = createMemo(
    () => new Map(subagentRuns().map((run) => [run.runId, run] as const)),
  );
  const subagentRunIds = createMemo(() => subagentRuns().map((run) => run.runId), {
    equals: sameIdList,
  });
  const subagentProfilesById = createMemo(
    () => new Map((props.subagentProfiles ?? []).map((p) => [p.id, p] as const)),
  );

  const activeSubagentCount = (): number =>
    subagentRuns().filter((run) => run.status === 'running' || run.status === 'pending').length;

  return (
    <SectionCard
      ariaLabel={t('chat.inspector.subagentsHeading')}
      title={t('chat.inspector.subagentsHeading')}
      idle={subagentRuns().length === 0}
      collapsible
      open={subagentsExpanded()}
      onOpenChange={setSubagentsExpanded}
      trailing={
        <Show
          when={activeSubagentCount() > 0}
          fallback={
            <span class="font-ui tabular-nums ura-ctx-count">{String(subagentRuns().length)}</span>
          }
        >
          <span class="ura-ctx-active-count">
            {t('chat.inspector.subagentsActive', { count: String(activeSubagentCount()) })}
          </span>
        </Show>
      }
    >
      <div ref={subagentsFlipRef} class="relative flex flex-col gap-2 pt-2">
        <For each={subagentRunIds()}>
          {(runId) => (
            <Show when={subagentRunsById().get(runId)}>
              {(run) => (
                <SubagentInspectorCard
                  run={run()}
                  defaultCollapsed
                  profile={subagentProfilesById().get(run().profileId)}
                  pendingApproval={matchPendingApprovalForRun(
                    run(),
                    props.session.pendingApprovals(),
                  )}
                  sideChatActive={props.activeSubagentSideChatId === runId}
                  onOpenSideChat={(id) => props.onOpenSubagentSideChat?.(id)}
                  onRespondApproval={(requestId, decision) => {
                    void props.session.respondToApproval(requestId, decision);
                  }}
                  onAbort={isHarnessRun(run()) ? undefined : props.onAbortSubagent}
                  onRetry={isHarnessRun(run()) ? undefined : props.onRetrySubagent}
                />
              )}
            </Show>
          )}
        </For>
      </div>
    </SectionCard>
  );
}
