import type { SubagentRunState, SubagentStep } from '@usagii/shared';
import { createMemo } from 'solid-js';
import type { HydratedActivity, HydratedThread, HydratedTurn } from './chat-session/types';

type ToolActivity = Extract<HydratedActivity, { kind: 'tool' }>;

/** `SubagentRunState.profileId` of a subagent the agent's own program runs. */
const HARNESS_PROFILE = 'harness';
/** A run shows its latest steps; the chat has them all. */
const MAX_STEPS = 5;

const CHILD_CALL_RE = /^(ses_[^:]+):/;
const isSubagent = (tool: ToolActivity): boolean =>
  /^(?:subagent|task|agent)$/i.test(tool.title) &&
  !['execute', 'read', 'edit', 'search', 'fetch'].includes(tool.toolKind);

/** The call without its subagent's name in front of the title; the same object every time. */
const childCalls = new WeakMap<ToolActivity, ToolActivity>();
function childCall(tool: ToolActivity, owner: ToolActivity): ToolActivity {
  const known = childCalls.get(tool);
  if (known) return known;
  const start = `${owner.description}: `;
  const child = tool.title.startsWith(start)
    ? { ...tool, title: tool.title.slice(start.length) }
    : tool;
  childCalls.set(tool, child);
  return child;
}

/**
 * OpenCode mixes the calls of its subagents into the turn as `ses_<subagent>:<call>`, titled `<task>: <title>`. This
 * finds the call that started each of them. Without a stable parent id in the stream, sessions whose title matches
 * multiple parents with the same description stay unattached rather than guessing by arrival order.
 */
export function findChildCalls(
  activity: readonly HydratedActivity[],
): ReadonlyMap<ToolActivity, readonly ToolActivity[]> {
  const agents = new Map<ToolActivity, ToolActivity[]>();
  const bySession = new Map<string, ToolActivity>();
  for (const item of activity) {
    if (item.kind !== 'tool') continue;
    const session = CHILD_CALL_RE.exec(item.toolCallId)?.[1];
    if (!session) {
      if (isSubagent(item)) agents.set(item, []);
      continue;
    }
    let owner = bySession.get(session);
    if (!owner) {
      const taken = new Set(bySession.values());
      const matches = [...agents.keys()].filter(
        (agent) => agent.description && item.title.startsWith(`${agent.description}: `),
      );
      if (matches.length !== 1) continue;
      const [candidate] = matches;
      if (!candidate || taken.has(candidate)) continue;
      owner = candidate;
      bySession.set(session, owner);
    }
    agents.get(owner)?.push(childCall(item, owner));
  }
  return agents;
}

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
const fileName = (path: string): string => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

function stepLabel(tool: ToolActivity): string {
  const target = tool.command ?? tool.query ?? (tool.paths?.[0] && fileName(tool.paths[0]));
  const label = !target || tool.title.includes(target) ? tool.title : `${tool.title} ${target}`;
  return capital(label).slice(0, 160);
}

/** A call that never ended in a turn that did was cut off with it. */
function statusOf(tool: ToolActivity, live: boolean): 'running' | 'completed' | 'failed' | 'cut' {
  if (tool.status === 'completed' || tool.status === 'failed') return tool.status;
  return live ? 'running' : 'cut';
}

function toStep(tool: ToolActivity, index: number, live: boolean): SubagentStep {
  const status = statusOf(tool, live);
  return {
    index,
    label: stepLabel(tool),
    status: status === 'cut' ? 'skipped' : status,
    ...(tool.createdAt !== undefined ? { startedAt: tool.createdAt } : {}),
    ...(status !== 'running' && tool.updatedAt !== undefined ? { finishedAt: tool.updatedAt } : {}),
  };
}

const known = new WeakMap<HydratedTurn, readonly SubagentRunState[]>();
function turnRuns(turn: HydratedTurn): readonly SubagentRunState[] {
  const before = known.get(turn);
  if (before) return before;
  const live = turn.status === 'open';
  const runs = [...findChildCalls(turn.activity)].map(([agent, calls]): SubagentRunState => {
    const status = statusOf(agent, live);
    const task = agent.description?.trim() || capital(agent.title);
    const shown = calls.slice(-MAX_STEPS);
    const steps =
      shown.length > 0
        ? shown.map((call, at) => toStep(call, at + 1, live && status === 'running'))
        : [{ ...toStep(agent, 1, live), label: task.slice(0, 160) }];
    const report = agent.fullOutput ?? agent.summary;
    return {
      runId: `call:${turn.turnId}:${agent.toolCallId}`,
      profileId: HARNESS_PROFILE,
      profileName: task.slice(0, 80),
      parentTurnId: turn.turnId,
      status: status === 'cut' ? 'cancelled' : status,
      currentStep: steps.length,
      totalSteps: steps.length,
      steps,
      ...(report ? { returnEnvelope: report.slice(0, 1200) } : {}),
      ...(agent.createdAt !== undefined ? { startedAt: agent.createdAt } : {}),
      ...(status !== 'running' && agent.updatedAt !== undefined
        ? { finishedAt: agent.updatedAt }
        : {}),
    };
  });
  known.set(turn, runs);
  return runs;
}

/** Whether the agent's own program runs this subagent, so Usagii can neither stop nor retry it alone. */
export const isHarnessRun = (run: SubagentRunState): boolean => run.profileId === HARNESS_PROFILE;

const sameRuns = (a: readonly SubagentRunState[], b: readonly SubagentRunState[]): boolean =>
  a.length === b.length && a.every((run, at) => run === b[at]);

/**
 * @primitive createActiveSubagentRuns (`packages/ui/src/lib/harness-subagents.ts`)
 * @invariants
 * - The open session's subagents: the ones Usagii runs, and the ones the agent's own program runs (OpenCode's
 *   `subagent` call, a `task` call), which are read from the turns and so also show in an old session.
 * - The list and the runs in it stay the same objects until something about them changes.
 * @consumers `createShellSessions`, `packages/ui/test/harness-subagents.test.ts`
 */
export function createActiveSubagentRuns(
  own: { runsForThread(threadId: string | null): readonly SubagentRunState[] },
  chat: { activeThreadId(): string | null; activeThread(): HydratedThread | null },
): () => readonly SubagentRunState[] {
  return createMemo(
    () => {
      const mine = own.runsForThread(chat.activeThreadId());
      const theirs = (chat.activeThread()?.turns ?? []).flatMap(turnRuns);
      if (theirs.length === 0) return mine;
      return [...mine, ...theirs].sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0));
    },
    { equals: sameRuns },
  );
}
