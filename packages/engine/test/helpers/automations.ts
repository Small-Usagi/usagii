import { Database } from 'bun:sqlite';
import {
  type AutomationRuleDraft,
  type AutomationRun,
  type AutomationTarget,
  BUILTIN_AGENTS,
  defaultAutomationTarget,
  newAgent,
  type ProjectRecord,
} from '@usagii/shared';
import type { ExecutionInput } from '../../src/automations/automation-executor';
import type { ExecutionResult } from '../../src/automations/outcome';
import type { ScheduleClock } from '../../src/automations/schedule-runner';
import { AutomationService, type AutomationServiceDeps } from '../../src/automations/service';
import { AutomationTargets, type AutomationTargetsDeps } from '../../src/automations/targets';
import { createAutomationStore } from '../../src/db/automation-store';
import { runMigrations } from '../../src/db/migrations';
import { MIGRATIONS } from '../../src/db/migrations/index';
import { createThreadOpsStore } from '../../src/db/thread-ops-store';
import { createTurnStore } from '../../src/db/turn-store';

export const NOW = Date.UTC(2026, 0, 20, 12, 0);

/** What a rule in `PROJECT` gets by default, with some parts changed. */
export function target(
  patch: Partial<AutomationTarget> = {},
  trigger: AutomationRuleDraft['trigger'] = SCHEDULE,
): AutomationTarget {
  const usual = defaultAutomationTarget(trigger, 'p1');
  const { projectScope } = usual;
  return {
    ...usual,
    ...(projectScope.type === 'pinned' ? { projectScope: pinned() } : {}),
    ...patch,
  };
}
export const pinned = (projectId = 'p1') =>
  ({
    type: 'pinned',
    projectId,
    ...(projectId === 'p1' ? { projectNameSnapshot: 'Usagii' } : {}),
  }) as const;

const SCHEDULE: AutomationRuleDraft['trigger'] = {
  kind: 'schedule',
  timezone: 'UTC',
  schedule: { type: 'interval', every: 1, unit: 'hours' },
};

export function draft(patch: Partial<AutomationRuleDraft> = {}): AutomationRuleDraft {
  return {
    name: 'Nightly check',
    enabled: true,
    target: target({}, patch.trigger),
    trigger: SCHEDULE,
    conditions: { matchMode: 'all', predicates: [] },
    action: { type: 'prompt', prompt: 'Look around.' },
    concurrencyPolicy: 'skip',
    ...patch,
  };
}

export const OWNER = 'owner';
export const MOMO = {
  ...newAgent('momo', 'Momo'),
  model: { harnessId: 'claude-code', providerId: null, modelId: 'opus', effort: 'high' },
} as const;

function fakeClock(start = NOW) {
  let now = start;
  const timers = new Set<{ readonly at: number; readonly run: () => void }>();
  const clock: ScheduleClock = {
    now: () => now,
    after(ms, run) {
      const timer = { at: now + ms, run };
      timers.add(timer);
      return () => timers.delete(timer);
    },
    random: () => 0.5,
  };
  return {
    clock,
    timers,
    /** The computer was off: time moves, no timer runs. */
    jump(ms: number) {
      now += ms;
    },
    async advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = [...timers].filter(({ at }) => at <= end).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        timers.delete(due);
        now = Math.max(now, due.at);
        due.run();
        await Bun.sleep(0);
      }
      now = end;
      await Bun.sleep(0);
    },
  };
}

export const PROJECT: ProjectRecord = {
  projectId: 'p1',
  name: 'Usagii',
  rootPath: 'C:\\work\\usagii',
  envKind: 'windows',
  distro: null,
  defaultBranch: 'main',
  createdAt: 1,
  updatedAt: 1,
};

/** The real service and store, with a clock that only moves when told and runs that end when told. */
export function setup(
  patch: Partial<AutomationServiceDeps> = {},
  places: Partial<AutomationTargetsDeps> = {},
) {
  const time = fakeClock();
  const db = new Database(':memory:');
  runMigrations(db, MIGRATIONS);
  const store = createAutomationStore(db, time.clock.now);
  const started: (ExecutionInput & { finish(result?: Partial<ExecutionResult>): void })[] = [];
  const events: AutomationRun[] = [];
  let paused = false;
  const worker = {
    automationOp: async <T>(method: string, input?: unknown) =>
      (store as unknown as Record<string, (input: unknown) => T>)[method]?.(input) as T,
  };
  const targets = new AutomationTargets({
    worker,
    principalId: OWNER,
    projects: async () => [PROJECT],
    agents: async () => ({ defaultId: 'builder', agents: [...BUILTIN_AGENTS, MOMO] }),
    projectAgents: async () => null,
    lastSettings: async () => null,
    defaultHarnessId: () => 'codex',
    ...places,
  });
  const turns = createTurnStore(db, time.clock.now);
  const threads = createThreadOpsStore(db, time.clock.now);
  /** A session in the database; returns its id. */
  const session = async (title: string, side = false) =>
    (
      await turns.createThread({
        principalId: OWNER,
        title,
        commandId: crypto.randomUUID(),
        ...(side ? { side: { parentThreadId: null } } : {}),
      })
    ).threadId;
  const deps: AutomationServiceDeps = {
    worker,
    snapshot: (rule) => targets.snapshot(rule),
    clock: time.clock,
    executor: {
      execute: (input) =>
        new Promise((resolve) => {
          const finish = (result: Partial<ExecutionResult> = {}) =>
            resolve({ status: 'succeeded', reason: null, output: null, ...result });
          input.signal.addEventListener('abort', () => finish({ status: 'cancelled' }));
          started.push({ ...input, finish });
        }),
    },
    activeTurns: () => 0,
    quotaRemainingPct: async () => () => null,
    project: async () => PROJECT,
    repository: async () => ({ branch: 'main', headSha: 'abc', files: [] }),
    threadTitle: async () => 'A chat',
    paused: {
      get: async () => paused,
      set: async (value) => {
        paused = value;
      },
    },
    devInstance: false,
    onChanged: () => undefined,
    onRun: (run) => events.push(run),
    ...patch,
  };
  /** A new process on the same database. */
  const boot = async () => {
    const service = new AutomationService(deps);
    await service.start();
    return service;
  };
  return { time, db, store, worker, targets, threads, session, started, events, boot };
}
