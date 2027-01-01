import type { PendingApprovalItem } from '@usagii/shared';
import type { HydratedActivity, HydratedPlanEntry } from '../../../lib/chat-session';
import { finishSentences } from './finish-sentences';
import {
  mapToolSteps,
  type StepKind,
  type ThinkingStep,
  type ToolActivity,
} from './thinking-steps';
import { withLiveText } from './turn-text';

/** One row of a work group. */
export type WorkRow =
  | {
      readonly kind: 'thought';
      readonly text: string;
      readonly live: boolean;
      readonly startedAt?: number;
      readonly endedAt?: number;
    }
  | { readonly kind: 'step'; readonly step: ThinkingStep }
  | {
      /** A subagent the agent's own program started, with what that one did. */
      readonly kind: 'subagent';
      readonly step: ThinkingStep;
      readonly rows: readonly WorkRow[];
    }
  | { readonly kind: 'plan'; readonly entries: readonly HydratedPlanEntry[] };

export type WorkKind = StepKind | 'thought' | 'subagent' | 'plan';

/** Everything the agent did between two of its messages. */
export interface WorkGroupBlock {
  readonly kind: 'group';
  readonly rows: readonly WorkRow[];
  /** What it holds, by kind, in the order the kinds first appeared. */
  readonly counts: ReadonlyMap<WorkKind, number>;
  readonly failures: number;
  readonly active: boolean;
  readonly startedAt?: number;
  readonly endedAt?: number;
  readonly approvals: readonly PendingApprovalItem[];
}

export type TurnBlock = WorkGroupBlock | { readonly kind: 'message'; readonly text: string };

export interface TurnBlocksSource {
  readonly live: boolean;
  /** The reply is being written, so the group before it is done. */
  readonly replying: boolean;
  readonly activity: readonly HydratedActivity[];
  readonly plan: readonly HydratedPlanEntry[];
  readonly thoughtText: string;
  readonly startedAt?: number;
  readonly pendingApprovals?: readonly PendingApprovalItem[];
}

const NONE: readonly never[] = [];

function sameList<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

export const rowKind = (row: WorkRow): WorkKind => (row.kind === 'step' ? row.step.kind : row.kind);
export const rowRunning = (row: WorkRow): boolean =>
  row.kind === 'thought' ? row.live : row.kind !== 'plan' && row.step.state === 'current';
const rowSize = (row: WorkRow): number =>
  row.kind === 'step' ? (row.step.count ?? row.step.toolCallCount ?? 1) : 1;

/** How many of each kind the rows hold. An edited file counts once, however often it was edited. */
export function countRows(rows: readonly WorkRow[]): ReadonlyMap<WorkKind, number> {
  const counts = new Map<WorkKind, number>();
  const edited = new Set<string>();
  for (const row of rows) {
    const kind = rowKind(row);
    if (row.kind === 'step' && kind === 'edit') {
      const paths = row.step.paths?.length
        ? row.step.paths
        : row.step.filePath
          ? [row.step.filePath]
          : NONE;
      if (paths.length > 0) {
        let added = 0;
        for (const path of paths) {
          if (edited.has(path)) continue;
          edited.add(path);
          added += 1;
        }
        if (added > 0) counts.set(kind, (counts.get(kind) ?? 0) + added);
        continue;
      }
    }
    counts.set(kind, (counts.get(kind) ?? 0) + rowSize(row));
  }
  return counts;
}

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
function findChildCalls(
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

/** Neighbouring items drawn together: one joined thought, a row of tool calls, or a subagent followed by its calls. */
interface Run {
  readonly kind: 'thought' | 'tools' | 'subagent';
  readonly items: HydratedActivity[];
}

const firstTime = (items: readonly HydratedActivity[] | undefined): number | undefined =>
  items?.find((item) => item.createdAt !== undefined)?.createdAt;
function lastTime(items: readonly HydratedActivity[]): number | undefined {
  let time: number | undefined;
  for (const item of items) {
    const at = item.updatedAt ?? item.createdAt;
    if (at !== undefined) time = Math.max(time ?? 0, at);
  }
  return time;
}
const isTool = (item: HydratedActivity): item is ToolActivity => item.kind === 'tool';

function runRows(run: Run, live: boolean, endedAt: number | undefined): readonly WorkRow[] {
  if (run.kind === 'thought') {
    let text = '';
    for (const item of run.items) if (item.kind !== 'tool') text += item.text;
    return [{ kind: 'thought', text, live, startedAt: firstTime(run.items), endedAt }];
  }
  if (run.kind === 'tools') {
    return mapToolSteps(run.items.filter(isTool), live).map((step) => ({ kind: 'step', step }));
  }
  const [agent, ...calls] = run.items.filter(isTool);
  if (!agent) return NONE;
  const [raw] = mapToolSteps([agent], live);
  if (!raw) return NONE;
  const step: ThinkingStep =
    agent.toolKind === 'think' && (agent.summary || agent.fullOutput)
      ? {
          ...raw,
          ...(agent.summary && !raw.summary ? { summary: agent.summary } : {}),
          ...(agent.fullOutput && !raw.fullOutput ? { fullOutput: agent.fullOutput } : {}),
        }
      : raw;
  const running = step.state === 'current';
  return [
    {
      kind: 'subagent',
      step,
      rows: mapToolSteps(calls, running).map((child) => ({ kind: 'step', step: child })),
    },
  ];
}

/**
 * Splits a turn into messages and the work between them, keeping the object of every block and row that did not change
 * since the last call. While the model thinks, only the row being written is worked out and drawn again, however long
 * the turn already is.
 */
export function createTurnBlocks(): (source: TurnBlocksSource) => readonly TurnBlock[] {
  interface KeptRun {
    readonly run: Run;
    readonly live: boolean;
    readonly endedAt?: number;
    readonly rows: readonly WorkRow[];
  }
  interface Kept {
    readonly runs: readonly KeptRun[];
    readonly block: TurnBlock;
  }
  let kept: readonly Kept[] = [];

  const buildRuns = (
    items: readonly HydratedActivity[],
    children: ReadonlyMap<ToolActivity, readonly ToolActivity[]>,
  ): Run[] => {
    const runs: Run[] = [];
    for (const item of items) {
      const calls = item.kind === 'tool' ? children.get(item) : undefined;
      const kind = item.kind !== 'tool' ? 'thought' : calls ? 'subagent' : 'tools';
      const last = runs.at(-1);
      if (last?.kind === kind && kind !== 'subagent') last.items.push(item);
      else runs.push({ kind, items: calls ? [item, ...calls] : [item] });
    }
    return runs;
  };

  return (source) => {
    const activity = finishSentences(withLiveText(source.activity, source.thoughtText, ''));
    const approvals = source.pendingApprovals ?? NONE;
    const children = findChildCalls(activity);
    const nested = new Set([...children.values()].flat().map((call) => call.id));

    // Neighbouring messages are one, and blank text shows nothing, so neither splits a group.
    const parts: { kind: TurnBlock['kind']; items: HydratedActivity[] }[] = [];
    for (const item of activity) {
      if (item.kind === 'tool' ? nested.has(item.id) : !item.text.trim()) continue;
      const kind = item.kind === 'message' ? 'message' : 'group';
      const last = parts.at(-1);
      if (last?.kind === kind) last.items.push(item);
      else parts.push({ kind, items: [item] });
    }
    // The agent waits for the user, or has only just started: that shows as a group, also without steps yet.
    const unlisted = approvals.some(
      (approval) =>
        !activity.some((item) => item.kind === 'tool' && item.toolCallId === approval.toolCallId),
    );
    const lastGroup = parts.findLastIndex((part) => part.kind === 'group');
    if (
      (approvals.length > 0 && (lastGroup < 0 || (unlisted && lastGroup < parts.length - 1))) ||
      (parts.length === 0 && ((source.live && !source.replying) || source.plan.length > 0))
    ) {
      parts.push({ kind: 'group', items: [] });
    }
    const newestGroup = parts.findLastIndex((part) => part.kind === 'group');

    const next = parts.map((part, index): Kept => {
      const old = kept[index];
      if (part.kind === 'message') {
        let text = '';
        for (const item of part.items) if (item.kind !== 'tool') text += item.text;
        const same = old?.block.kind === 'message' && old.block.text === text;
        return same ? old : { runs: NONE, block: { kind: 'message', text } };
      }
      const newest = index === newestGroup;
      const atEnd = source.live && index === parts.length - 1 && !source.replying;
      const waiting = newest ? approvals : NONE;
      const after = firstTime(parts[index + 1]?.items);
      const all = buildRuns(part.items, children);
      const runs = all.map((run, at): KeptRun => {
        const last = at === all.length - 1;
        const live = run.kind === 'thought' ? atEnd && last && approvals.length === 0 : source.live;
        const endedAt =
          run.kind === 'thought' && !live
            ? (firstTime(all[at + 1]?.items) ?? after ?? lastTime(run.items))
            : undefined;
        const before = old?.runs[at];
        return before &&
          before.run.kind === run.kind &&
          before.live === live &&
          before.endedAt === endedAt &&
          sameList(before.run.items, run.items)
          ? before
          : { run, live, endedAt, rows: runRows(run, live, endedAt) };
      });
      const active =
        atEnd ||
        waiting.length > 0 ||
        (source.live &&
          part.items.some((item) => item.kind === 'tool' && item.status === 'in_progress'));
      const plan = newest && source.plan.length > 0 ? source.plan : undefined;
      const before = old?.block.kind === 'group' ? old.block : undefined;
      const oldPlan = before?.rows.find((row) => row.kind === 'plan');
      const startedAt =
        index === 0 ? (source.startedAt ?? firstTime(part.items)) : firstTime(part.items);
      const endedAt = active ? undefined : (lastTime(part.items) ?? after);
      if (
        before &&
        before.active === active &&
        before.startedAt === startedAt &&
        before.endedAt === endedAt &&
        sameList(before.approvals, waiting) &&
        sameList(oldPlan?.kind === 'plan' ? oldPlan.entries : NONE, plan ?? NONE) &&
        sameList(old?.runs ?? NONE, runs)
      ) {
        return old as Kept;
      }
      const rows: WorkRow[] = runs.flatMap((run) => run.rows);
      if (plan) rows.push({ kind: 'plan', entries: [...plan] });
      const block: WorkGroupBlock = {
        kind: 'group',
        rows,
        counts: countRows(rows),
        failures: rows.filter(
          (row) => (row.kind === 'step' || row.kind === 'subagent') && row.step.failed,
        ).length,
        active,
        startedAt,
        endedAt,
        approvals: waiting,
      };
      return { runs, block };
    });
    kept = next;
    return next.map((entry) => entry.block);
  };
}
