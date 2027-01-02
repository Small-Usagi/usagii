import type { Database } from 'bun:sqlite';
import {
  DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS,
  DEFAULT_SUBAGENT_PROFILES,
  inferSubagentRoleKind,
  type SubagentOrchestrationSettings,
  type SubagentProfile,
  type SubagentRunState,
  subagentOrchestrationSettingsSchema,
  subagentProfileSchema,
  subagentRunStateSchema,
} from '@usagii/shared';
import type { SqliteWorkerClient } from './worker-client';

export interface SubagentStore {
  upsertProfile(profile: SubagentProfile): SubagentProfile;
  getProfile(profileId: string): SubagentProfile | null;
  listProfiles(): SubagentProfile[];
  deleteProfile(profileId: string): boolean;
  saveRun(state: SubagentRunState): void;
  getRun(runId: string): SubagentRunState | null;
  listRunsByThread(parentThreadId: string, parentTurnId?: string): SubagentRunState[];
  /** Deletes a thread's runs (thread deletion). */
  deleteThreadData(parentThreadId: string): { readonly runs: number };
  /** Retention: deletes finished runs whose `finished_at` is older than `olderThanMs` ago. */
  pruneFinishedRuns(olderThanMs: number): number;
  /** Reads orchestration settings (`subagent_settings` + `subagent_profiles`), flagging defaults. */
  getSettings(): {
    readonly settings: SubagentOrchestrationSettings;
    readonly isDefault: boolean;
  };
  /** Atomically persists `enabled` / `maxConcurrency` (v25 row) and replaces `subagent_profiles`. */
  saveSettings(settings: SubagentOrchestrationSettings): SubagentOrchestrationSettings;
}

/** Sync or async subagent store contract accepted by `SubagentOrchestrator` (direct SQLite or `SqliteWorkerClient`). */
export type SubagentStoreLike = {
  readonly [K in keyof SubagentStore]: (
    ...args: Parameters<SubagentStore[K]>
  ) => ReturnType<SubagentStore[K]> | Promise<ReturnType<SubagentStore[K]>>;
};

/**
 * @primitive SubagentStore
 * @invariants
 * - Operates on SQLite WAL STRICT tables `subagent_profiles` and `subagent_runs` (migration v23). File claims are worker leases (`claimWorktreeFiles`), not kept here.
 * - `saveRun` persists terminal snapshots once on completion/failure/cancellation rather than per-step during execution.
 * - `deleteThreadData` and `pruneFinishedRuns` bound growth (no FKs to threads, so the thread-delete path must clear the runs itself).
 * - `getSettings` / `listProfiles` never throw on a corrupt `profile_json` row: it is skipped with a `console.warn` naming only the row id (never its content). If every stored row is corrupt, `getSettings` returns the default profiles with `isDefault: false` (`isDefault` is true only when nothing was ever stored).
 * @consumers `SubagentOrchestrator`, `StepTracker`, `DurableChatService` (`subagents.settings.get`), `packages/engine/test/subagents.test.ts`, `packages/engine/test/subagent-settings-persistence.test.ts`
 */
export function createSubagentStore(db: Database, now: () => number = Date.now): SubagentStore {
  const upsertProfileStmt = db.query(`
    INSERT INTO subagent_profiles (
      profile_id, name, role, role_kind, harness_id, provider_id, model_id, workspace_mode, profile_json, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(profile_id) DO UPDATE SET
      name = excluded.name,
      role = excluded.role,
      role_kind = excluded.role_kind,
      harness_id = excluded.harness_id,
      provider_id = excluded.provider_id,
      model_id = excluded.model_id,
      workspace_mode = excluded.workspace_mode,
      profile_json = excluded.profile_json,
      updated_at = excluded.updated_at
  `);

  const getProfileStmt = db.query<{ profile_json: string }, [string]>(
    'SELECT profile_json FROM subagent_profiles WHERE profile_id = ?',
  );
  const listProfilesStmt = db.query<{ profile_id: string; profile_json: string }, []>(
    'SELECT profile_id, profile_json FROM subagent_profiles ORDER BY profile_id ASC',
  );
  const deleteProfileStmt = db.query('DELETE FROM subagent_profiles WHERE profile_id = ?');
  const deleteAllProfilesStmt = db.query('DELETE FROM subagent_profiles');
  const getSettingsRowStmt = db.query<{ enabled: number; max_concurrency: number }, []>(
    'SELECT enabled, max_concurrency FROM subagent_settings WHERE id = 1',
  );
  const upsertSettingsRowStmt = db.query(`
    INSERT INTO subagent_settings (id, enabled, max_concurrency, updated_at)
    VALUES (1, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      enabled = excluded.enabled,
      max_concurrency = excluded.max_concurrency,
      updated_at = excluded.updated_at
  `);

  /**
   * Parses stored `profile_json` rows, skipping (and warning about, by row id only) any row that
   * is not valid JSON or fails `subagentProfileSchema`, so one corrupt row cannot break every
   * settings read or engine startup.
   */
  const parseStoredProfiles = (
    rows: readonly { readonly profile_id: string; readonly profile_json: string }[],
  ): SubagentProfile[] => {
    const profiles: SubagentProfile[] = [];
    for (const row of rows) {
      let raw: unknown;
      try {
        raw = JSON.parse(row.profile_json);
      } catch {
        raw = undefined;
      }
      const parsed = subagentProfileSchema.safeParse(raw);
      if (parsed.success) {
        profiles.push(withDefaultInstructions(parsed.data));
      } else {
        console.warn(`[subagent-store] skipping corrupt subagent_profiles row "${row.profile_id}"`);
      }
    }
    return profiles;
  };

  const defaultReviewInstructions = DEFAULT_SUBAGENT_PROFILES.find(
    (profile) => profile.id === 'review',
  )?.instructions;

  const withDefaultInstructions = (profile: SubagentProfile): SubagentProfile =>
    profile.id === 'review' && !profile.instructions?.trim() && defaultReviewInstructions
      ? { ...profile, instructions: defaultReviewInstructions }
      : profile;

  const cloneDefaultProfiles = (): SubagentProfile[] =>
    DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS.profiles.map((p) => ({
      ...p,
      ...(p.toolPolicies ? { toolPolicies: { ...p.toolPolicies } } : {}),
    }));

  const upsertRunStmt = db.query(`
    INSERT INTO subagent_runs (
      run_id, parent_thread_id, parent_turn_id, profile_id, role_kind, execution_mode,
      status, current_step, total_steps, steps_json, return_envelope, started_at, finished_at,
      ran_on_harness_id, ran_on_model_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(run_id) DO UPDATE SET
      status = excluded.status,
      current_step = excluded.current_step,
      total_steps = excluded.total_steps,
      steps_json = excluded.steps_json,
      return_envelope = excluded.return_envelope,
      finished_at = excluded.finished_at,
      ran_on_harness_id = excluded.ran_on_harness_id,
      ran_on_model_id = excluded.ran_on_model_id
  `);

  interface RunRow {
    run_id: string;
    parent_thread_id: string;
    parent_turn_id: string;
    profile_id: string;
    role_kind: string;
    execution_mode: string;
    status: string;
    current_step: number;
    total_steps: number;
    steps_json: string;
    return_envelope: string | null;
    started_at: number;
    finished_at: number | null;
    ran_on_harness_id: string | null;
    ran_on_model_id: string | null;
  }

  const getRunStmt = db.query<RunRow, [string]>('SELECT * FROM subagent_runs WHERE run_id = ?');
  const listRunsByThreadStmt = db.query<RunRow, [string]>(
    'SELECT * FROM subagent_runs WHERE parent_thread_id = ? ORDER BY started_at ASC, run_id ASC',
  );
  const listRunsByTurnStmt = db.query<RunRow, [string, string]>(
    'SELECT * FROM subagent_runs WHERE parent_thread_id = ? AND parent_turn_id = ? ORDER BY started_at ASC, run_id ASC',
  );

  const deleteRunsByThreadStmt = db.query('DELETE FROM subagent_runs WHERE parent_thread_id = ?');
  const pruneFinishedRunsStmt = db.query(
    'DELETE FROM subagent_runs WHERE finished_at IS NOT NULL AND finished_at < ?',
  );
  const hydrateRun = (row: RunRow): SubagentRunState =>
    subagentRunStateSchema.parse({
      runId: row.run_id,
      profileId: row.profile_id,
      roleKind: row.role_kind,
      parentThreadId: row.parent_thread_id,
      parentTurnId: row.parent_turn_id,
      executionMode: row.execution_mode,
      ...(row.ran_on_harness_id !== null && row.ran_on_model_id !== null
        ? { ranOn: { harnessId: row.ran_on_harness_id, modelId: row.ran_on_model_id } }
        : {}),
      status: row.status,
      currentStep: row.current_step,
      totalSteps: row.total_steps,
      steps: JSON.parse(row.steps_json) as unknown,
      ...(row.return_envelope !== null ? { returnEnvelope: row.return_envelope } : {}),
      startedAt: row.started_at,
      ...(row.finished_at !== null ? { finishedAt: row.finished_at } : {}),
    });

  return {
    upsertProfile(rawProfile) {
      const profile = subagentProfileSchema.parse(rawProfile);
      const roleKind = inferSubagentRoleKind(profile);
      upsertProfileStmt.run(
        profile.id,
        profile.name,
        profile.role,
        roleKind,
        profile.harnessId,
        profile.providerId,
        profile.modelId,
        profile.workspaceMode,
        JSON.stringify(profile),
        now(),
      );
      return profile;
    },

    getProfile(profileId) {
      const row = getProfileStmt.get(profileId);
      if (!row) return null;
      return withDefaultInstructions(
        subagentProfileSchema.parse(JSON.parse(row.profile_json) as unknown),
      );
    },

    listProfiles() {
      return parseStoredProfiles(listProfilesStmt.all());
    },

    deleteProfile(profileId) {
      const result = deleteProfileStmt.run(profileId);
      return result.changes > 0;
    },

    saveRun(rawState) {
      const state = subagentRunStateSchema.parse(rawState);
      const ts = now();
      upsertRunStmt.run(
        state.runId,
        state.parentThreadId ?? 'unbound-thread',
        state.parentTurnId ?? 'unbound-turn',
        state.profileId,
        state.roleKind ?? 'explore',
        state.executionMode ?? 'in_process',
        state.status,
        state.currentStep,
        state.totalSteps,
        JSON.stringify(state.steps),
        state.returnEnvelope ?? null,
        state.startedAt ?? ts,
        state.finishedAt ?? (state.status === 'running' || state.status === 'pending' ? null : ts),
        state.ranOn?.harnessId ?? null,
        state.ranOn?.modelId ?? null,
      );
    },

    getRun(runId) {
      const row = getRunStmt.get(runId);
      return row ? hydrateRun(row) : null;
    },

    listRunsByThread(parentThreadId, parentTurnId) {
      const rows =
        parentTurnId !== undefined
          ? listRunsByTurnStmt.all(parentThreadId, parentTurnId)
          : listRunsByThreadStmt.all(parentThreadId);
      return rows.map(hydrateRun);
    },

    deleteThreadData(parentThreadId) {
      return { runs: deleteRunsByThreadStmt.run(parentThreadId).changes };
    },

    pruneFinishedRuns(olderThanMs) {
      return pruneFinishedRunsStmt.run(now() - Math.max(0, olderThanMs)).changes;
    },

    getSettings() {
      const row = getSettingsRowStmt.get();
      const profileRows = listProfilesStmt.all();
      const storedProfiles = parseStoredProfiles(profileRows);
      // `isDefault` means "nothing was ever stored" (it invites the UI's one-time legacy import),
      // so rows that exist but are all corrupt fall back to default profiles with isDefault=false.
      if (!row && profileRows.length === 0) {
        return {
          settings: {
            enableSubagents: DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS.enableSubagents,
            maxConcurrency: DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS.maxConcurrency,
            profiles: cloneDefaultProfiles(),
          },
          isDefault: true,
        };
      }
      return {
        settings: subagentOrchestrationSettingsSchema.parse({
          // SQL column stays `enabled` (v26); the wire/schema name is `enableSubagents`.
          enableSubagents: row
            ? row.enabled === 1
            : DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS.enableSubagents,
          maxConcurrency:
            row?.max_concurrency ?? DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS.maxConcurrency,
          profiles: storedProfiles.length > 0 ? storedProfiles : cloneDefaultProfiles(),
        }),
        isDefault: false,
      };
    },

    saveSettings(rawSettings) {
      const parsed = subagentOrchestrationSettingsSchema.parse(rawSettings);
      const ts = now();
      db.run('BEGIN IMMEDIATE');
      try {
        upsertSettingsRowStmt.run(parsed.enableSubagents ? 1 : 0, parsed.maxConcurrency, ts);
        deleteAllProfilesStmt.run();
        for (const profile of parsed.profiles) {
          const roleKind = inferSubagentRoleKind(profile);
          upsertProfileStmt.run(
            profile.id,
            profile.name,
            profile.role,
            roleKind,
            profile.harnessId,
            profile.providerId,
            profile.modelId,
            profile.workspaceMode,
            JSON.stringify(profile),
            ts,
          );
        }
        db.run('COMMIT');
        return parsed;
      } catch (err) {
        db.run('ROLLBACK');
        throw err;
      }
    },
  };
}

/**
 * @primitive createWorkerSubagentStore
 * @invariants Routes every subagent profile/run SQLite operation through the engine's single
 * serialized `SqliteWorkerClient` (`subagentOp`) so no second SQLite handle contends for write
 * locks.
 * @consumers `main.ts`, `SubagentOrchestrator`, `DurableChatService`, `packages/engine/test/subagent-worker-store.test.ts`
 */
export function createWorkerSubagentStore(
  worker: Pick<SqliteWorkerClient, 'subagentOp'>,
): SubagentStoreLike {
  return {
    upsertProfile: (profile) => worker.subagentOp<SubagentProfile>('upsertProfile', profile),
    getProfile: (profileId) =>
      worker.subagentOp<SubagentProfile | null>('getProfile', { profileId }),
    listProfiles: () => worker.subagentOp<SubagentProfile[]>('listProfiles'),
    deleteProfile: (profileId) => worker.subagentOp<boolean>('deleteProfile', { profileId }),
    saveRun: (state) => worker.subagentOp<void>('saveRun', state),
    getRun: (runId) => worker.subagentOp<SubagentRunState | null>('getRun', { runId }),
    listRunsByThread: (parentThreadId, parentTurnId) =>
      worker.subagentOp<SubagentRunState[]>('listRunsByThread', {
        parentThreadId,
        ...(parentTurnId ? { parentTurnId } : {}),
      }),
    deleteThreadData: (parentThreadId) =>
      worker.subagentOp<{ readonly runs: number }>('deleteThreadData', { parentThreadId }),
    pruneFinishedRuns: (olderThanMs) =>
      worker.subagentOp<number>('pruneFinishedRuns', { olderThanMs }),
    getSettings: () =>
      worker.subagentOp<{
        readonly settings: SubagentOrchestrationSettings;
        readonly isDefault: boolean;
      }>('getSettings'),
    saveSettings: (settings) =>
      worker.subagentOp<SubagentOrchestrationSettings>('saveSettings', settings),
  };
}
