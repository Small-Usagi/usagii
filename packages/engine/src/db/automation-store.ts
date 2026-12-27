import type { Database } from 'bun:sqlite';
import {
  type AutomationOrigin,
  type AutomationProposal,
  type AutomationRule,
  type AutomationRuleDraft,
  type AutomationRun,
  automationProposalSchema,
  automationRuleSchema,
  automationRunSchema,
  type ConcurrencyPolicy,
} from '@usagii/shared';

/** Runs kept per rule. */
const MAX_RUNS = 100;
/** Proposals kept per chat. */
const MAX_PROPOSALS = 100;
const ACTIVE = `('running', 'waiting')`;

export interface AutomationRow {
  readonly rule: AutomationRule;
  /** Where interval runs are counted from. */
  readonly anchorAt: number;
}

/** A session as automations see it. `temporary` ones are hidden from the list. */
export interface SessionInfo {
  readonly threadId: string;
  readonly title: string;
  readonly updatedAt: number;
  readonly state: 'temporary' | 'session' | 'deleted';
}

export type BeginRunResult =
  | { readonly decision: 'start'; readonly cancel: readonly string[] }
  /** `replaced` waited in the queue until this run took its place. */
  | { readonly decision: 'queued'; readonly replaced: readonly AutomationRun[] }
  | { readonly decision: 'skip' };

/** Synchronous store for rules, runs and origins (runs inside the SQLite worker). */
export interface AutomationStore {
  list(input: Record<string, never>): AutomationRow[];
  save(input: {
    readonly id: string;
    readonly rule: AutomationRuleDraft;
    readonly nextRunAt: number | null;
    /** Left out: the plan stays anchored where it was. */
    readonly anchorAt?: number;
  }): AutomationRow;
  remove(input: { readonly id: string }): null;
  /** Moves the plan on, only if nobody else did. True when this caller owns the run that was due. */
  claim(input: {
    readonly id: string;
    readonly due: number;
    readonly nextRunAt: number | null;
    readonly disable: boolean;
  }): boolean;
  beginRun(input: {
    readonly run: AutomationRun;
    /** `always`: several may run at once, for guards of parallel tool calls. */
    readonly policy: ConcurrencyPolicy | 'always';
  }): BeginRunResult;
  putRun(input: AutomationRun): null;
  listRuns(input: { readonly automationId: string; readonly limit: number }): AutomationRun[];
  /** The run waiting for its turn, now marked as running. */
  takeQueued(input: { readonly automationId: string }): AutomationRun | null;
  /** Runs an earlier process left open can't finish any more. */
  closeInterrupted(input: Record<string, never>): number;
  /** Writes all of them or none. */
  saveProposals(input: { readonly proposals: readonly AutomationProposal[] }): null;
  getProposal(input: { readonly id: string }): AutomationProposal | null;
  /** Oldest first. */
  listProposals(input: { readonly threadId: string }): AutomationProposal[];
  /** Unknown ids are left out. */
  sessions(input: {
    readonly principalId: string;
    readonly threadIds: readonly string[];
  }): SessionInfo[];
  /** Up to five that aren't deleted or temporary, newest first. Capitals don't matter. */
  sessionsCalled(input: { readonly principalId: string; readonly title: string }): SessionInfo[];
  /** Makes the temporary session of a run an ordinary one. Null without a run or session. */
  promoteRun(input: { readonly principalId: string; readonly runId: string }): AutomationRun | null;
  putOrigin(input: AutomationOrigin & { readonly threadId: string }): null;
  getOrigin(input: { readonly threadId: string }): AutomationOrigin | null;
}

interface RuleRow {
  id: string;
  rule_json: string;
  enabled: number;
  anchor_at: number;
  next_run_at: number | null;
  last_run_at: number | null;
  created_at: number;
  updated_at: number;
}

interface RunRow {
  id: string;
  automation_id: string;
  trigger_name: string;
  status: string;
  conditions_json: string;
  thread_id: string | null;
  reason: string | null;
  output: string | null;
  target_json: string | null;
  started_at: number;
  finished_at: number | null;
}

function toRule(row: RuleRow): AutomationRow[] {
  const parsed = automationRuleSchema.safeParse({
    ...(JSON.parse(row.rule_json) as object),
    id: row.id,
    enabled: row.enabled === 1,
    nextRunAt: row.next_run_at,
    lastRunAt: row.last_run_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
  // A rule from a newer version must not take the others down with it.
  if (!parsed.success) {
    console.warn(`automation ${row.id} is not readable; it stays off`);
    return [];
  }
  return [{ rule: parsed.data, anchorAt: row.anchor_at }];
}

interface ProposalRow {
  proposal_json: string;
}

/** One from a newer version is left out. */
function toProposal({ proposal_json }: ProposalRow): AutomationProposal[] {
  const parsed = automationProposalSchema.safeParse(JSON.parse(proposal_json));
  return parsed.success ? [parsed.data] : [];
}

interface SessionRow {
  thread_id: string;
  title: string;
  updated_at: number;
  state: SessionInfo['state'];
}
const SESSION = `SELECT thread_id, title, updated_at, CASE WHEN deleted_at IS NOT NULL THEN 'deleted'
  WHEN kind = 'side' THEN 'temporary' ELSE 'session' END AS state FROM thread`;
const toSession = ({ thread_id, title, updated_at, state }: SessionRow): SessionInfo => ({
  threadId: thread_id,
  title,
  updatedAt: updated_at,
  state,
});

const toRun = (row: RunRow): AutomationRun =>
  automationRunSchema.parse({
    id: row.id,
    automationId: row.automation_id,
    trigger: row.trigger_name,
    status: row.status,
    conditions: JSON.parse(row.conditions_json),
    threadId: row.thread_id,
    reason: row.reason,
    output: row.output,
    target: row.target_json === null ? null : JSON.parse(row.target_json),
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  });

/**
 * @primitive AutomationStore
 * @invariants
 * - `claim` compares and sets `next_run_at`, so one due time starts at most one run.
 * - `beginRun` checks the concurrency policy and records the run in one transaction. A rule has at most one queued
 *   run; a newer one takes its place.
 * - Keeps the newest 100 runs of each rule. Origins outlive their rule, so an old thread stays marked.
 * @consumers `sqlite-worker.ts` (`automationOp`), `AutomationService`
 */
export function createAutomationStore(db: Database, now: () => number = Date.now): AutomationStore {
  const one = db.query<RuleRow, [string]>('SELECT * FROM automations WHERE id = ?1');
  const insertRun = db.query<never, (string | number | null)[]>(
    `INSERT INTO automation_runs (id, automation_id, trigger_name, status, conditions_json, thread_id, reason,
       output, started_at, finished_at, target_json) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
     ON CONFLICT(id) DO UPDATE SET status = excluded.status, conditions_json = excluded.conditions_json,
       thread_id = excluded.thread_id, reason = excluded.reason, output = excluded.output,
       finished_at = excluded.finished_at, target_json = excluded.target_json`,
  );
  const active = db.query<{ id: string }, [string]>(
    `SELECT id FROM automation_runs WHERE automation_id = ?1 AND status IN ${ACTIVE}`,
  );
  const queued = db.query<RunRow, [string]>(
    `SELECT * FROM automation_runs WHERE automation_id = ?1 AND status = 'queued'`,
  );

  const putRun = (run: AutomationRun): null => {
    // The rule may have been deleted while it ran.
    if (!one.get(run.automationId)) return null;
    insertRun.run(
      run.id,
      run.automationId,
      run.trigger,
      run.status,
      JSON.stringify(run.conditions),
      run.threadId,
      run.reason,
      run.output,
      run.startedAt,
      run.finishedAt,
      run.target ? JSON.stringify(run.target) : null,
    );
    db.query<never, [string, number]>(
      `DELETE FROM automation_runs WHERE finished_at IS NOT NULL AND id IN (
         SELECT id FROM automation_runs WHERE automation_id = ?1
         ORDER BY started_at DESC, rowid DESC LIMIT -1 OFFSET ?2)`,
    ).run(run.automationId, MAX_RUNS);
    return null;
  };

  const markStarted = db.query<never, [string, number]>(
    'UPDATE automations SET last_run_at = ?2 WHERE id = ?1',
  );

  return {
    list: () =>
      db
        .query<RuleRow, []>('SELECT * FROM automations ORDER BY created_at, rowid')
        .all()
        .flatMap(toRule),

    save({ id, rule, nextRunAt, anchorAt }) {
      const ts = now();
      db.query<never, [string, string, number, number, number | null, number, number | null]>(
        `INSERT INTO automations (id, rule_json, enabled, anchor_at, next_run_at, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)
         ON CONFLICT(id) DO UPDATE SET rule_json = excluded.rule_json, enabled = excluded.enabled,
           anchor_at = coalesce(?7, anchor_at), next_run_at = excluded.next_run_at,
           updated_at = excluded.updated_at`,
      ).run(
        id,
        JSON.stringify(rule),
        rule.enabled ? 1 : 0,
        anchorAt ?? ts,
        nextRunAt,
        ts,
        anchorAt ?? null,
      );
      const saved = one.get(id);
      const [row] = saved ? toRule(saved) : [];
      if (!row) throw new Error('automation not saved');
      return row;
    },

    remove({ id }) {
      db.query<never, [string]>('DELETE FROM automation_runs WHERE automation_id = ?1').run(id);
      db.query<never, [string]>('DELETE FROM automations WHERE id = ?1').run(id);
      return null;
    },

    claim: ({ id, due, nextRunAt, disable }) =>
      db
        .query<never, [string, number, number | null, number]>(
          `UPDATE automations SET next_run_at = ?3, enabled = CASE WHEN ?4 = 1 THEN 0 ELSE enabled END
           WHERE id = ?1 AND enabled = 1 AND next_run_at = ?2`,
        )
        .run(id, due, nextRunAt, disable ? 1 : 0).changes > 0,

    beginRun: ({ run, policy }) =>
      db.transaction((): BeginRunResult => {
        const running = active.all(run.automationId).map(({ id }) => id);
        if (running.length > 0 && policy === 'skip') return { decision: 'skip' };
        if (running.length > 0 && policy === 'queue_one') {
          const replaced = queued.all(run.automationId).map(
            (row): AutomationRun => ({
              ...toRun(row),
              status: 'skipped',
              reason: 'replaced',
              finishedAt: now(),
            }),
          );
          for (const old of replaced) putRun(old);
          putRun({ ...run, status: 'queued' });
          return { decision: 'queued', replaced };
        }
        putRun({ ...run, status: 'running' });
        markStarted.run(run.automationId, run.startedAt);
        return { decision: 'start', cancel: policy === 'cancel_previous' ? running : [] };
      })(),

    putRun,

    listRuns: ({ automationId, limit }) =>
      db
        .query<RunRow, [string, number]>(
          `SELECT * FROM automation_runs WHERE automation_id = ?1
           ORDER BY started_at DESC, rowid DESC LIMIT ?2`,
        )
        .all(automationId, limit)
        .map(toRun),

    takeQueued: ({ automationId }) =>
      db.transaction((): AutomationRun | null => {
        const row = queued.get(automationId);
        if (!row || active.get(automationId)) return null;
        const run: AutomationRun = { ...toRun(row), status: 'running' };
        putRun(run);
        markStarted.run(automationId, now());
        return run;
      })(),

    closeInterrupted: () =>
      db
        .query<never, [number]>(
          `UPDATE automation_runs SET status = 'failed', reason = 'interrupted', finished_at = ?1
           WHERE status IN ('queued', 'running', 'waiting')`,
        )
        .run(now()).changes,

    saveProposals: ({ proposals }) =>
      db.transaction((): null => {
        for (const proposal of proposals) {
          const { id, threadId, status, createdAt, resolvedAt } = proposal;
          db.query<never, [string, string, string, string, number, number | null]>(
            `INSERT INTO automation_proposals (id, thread_id, proposal_json, status, created_at, resolved_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(id) DO UPDATE SET proposal_json = excluded.proposal_json, status = excluded.status,
               resolved_at = excluded.resolved_at`,
          ).run(id, threadId, JSON.stringify(proposal), status, createdAt, resolvedAt);
          db.query<never, [string, number]>(
            `DELETE FROM automation_proposals WHERE status != 'pending' AND id IN (
               SELECT id FROM automation_proposals WHERE thread_id = ?1
               ORDER BY (status = 'pending') DESC, created_at DESC, rowid DESC LIMIT -1 OFFSET ?2)`,
          ).run(threadId, MAX_PROPOSALS);
        }
        return null;
      })(),

    getProposal({ id }) {
      const row = db
        .query<ProposalRow, [string]>(
          'SELECT proposal_json FROM automation_proposals WHERE id = ?1',
        )
        .get(id);
      return row ? (toProposal(row)[0] ?? null) : null;
    },

    listProposals: ({ threadId }) =>
      db
        .query<ProposalRow, [string]>(
          `SELECT proposal_json FROM automation_proposals WHERE thread_id = ?1 ORDER BY created_at, rowid`,
        )
        .all(threadId)
        .flatMap(toProposal),

    sessions: ({ principalId, threadIds }) =>
      db
        .query<SessionRow, [string, string]>(
          `${SESSION} WHERE owner_id = ?1 AND thread_id IN (SELECT value FROM json_each(?2))`,
        )
        .all(principalId, JSON.stringify(threadIds))
        .map(toSession),

    sessionsCalled: ({ principalId, title }) =>
      db
        .query<SessionRow, [string, string]>(
          `${SESSION} WHERE owner_id = ?1 AND kind = 'session' AND deleted_at IS NULL
             AND title = ?2 COLLATE NOCASE ORDER BY updated_at DESC LIMIT 5`,
        )
        .all(principalId, title)
        .map(toSession),

    promoteRun({ principalId, runId }) {
      const row = db
        .query<RunRow, [string]>('SELECT * FROM automation_runs WHERE id = ?1')
        .get(runId);
      if (!row?.thread_id) return null;
      const { changes } = db
        .query<never, [string, string]>(
          `UPDATE thread SET kind = 'session', parent_thread_id = NULL
           WHERE thread_id = ?1 AND owner_id = ?2 AND deleted_at IS NULL`,
        )
        .run(row.thread_id, principalId);
      return changes > 0 ? toRun(row) : null;
    },

    putOrigin({ threadId, automationId, runId, depth }) {
      db.query<never, [string, string, string, number]>(
        `INSERT OR REPLACE INTO automation_origin (thread_id, automation_id, run_id, depth)
         VALUES (?1, ?2, ?3, ?4)`,
      ).run(threadId, automationId, runId, depth);
      return null;
    },

    getOrigin: ({ threadId }) =>
      db
        .query<AutomationOrigin, [string]>(
          `SELECT automation_id AS automationId, run_id AS runId, depth FROM automation_origin
           WHERE thread_id = ?1`,
        )
        .get(threadId),
  };
}
