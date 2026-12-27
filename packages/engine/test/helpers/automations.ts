import { Database } from 'bun:sqlite';
import type { AutomationRuleDraft, AutomationRun, ProjectRecord } from '@usagii/shared';
import type { ExecutionInput, ExecutionResult } from '../../src/automations/automation-executor';
import type { ScheduleClock } from '../../src/automations/schedule-runner';
import { AutomationService, type AutomationServiceDeps } from '../../src/automations/service';
import { createAutomationStore } from '../../src/db/automation-store';
import { runMigrations } from '../../src/db/migrations';
import { MIGRATIONS } from '../../src/db/migrations/index';

export const NOW = Date.UTC(2026, 0, 20, 12, 0);

export function draft(patch: Partial<AutomationRuleDraft> = {}): AutomationRuleDraft {
  return {
    name: 'Nightly check',
    enabled: true,
    projectId: null,
    trigger: {
      kind: 'schedule',
      timezone: 'UTC',
      schedule: { type: 'interval', every: 1, unit: 'hours' },
    },
    conditions: { matchMode: 'all', predicates: [] },
    action: {
      type: 'prompt',
      prompt: 'Look around.',
      executionMode: 'new_thread',
      sandboxPolicy: 'read-only',
    },
    concurrencyPolicy: 'skip',
    ...patch,
  };
}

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
export function setup(patch: Partial<AutomationServiceDeps> = {}) {
  const time = fakeClock();
  const db = new Database(':memory:');
  runMigrations(db, MIGRATIONS);
  const store = createAutomationStore(db, time.clock.now);
  const started: (ExecutionInput & { finish(result?: Partial<ExecutionResult>): void })[] = [];
  const events: AutomationRun[] = [];
  let paused = false;
  const deps: AutomationServiceDeps = {
    worker: {
      automationOp: async <T>(method: string, input?: unknown) =>
        (store as unknown as Record<string, (input: unknown) => T>)[method]?.(input) as T,
    },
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
  return { time, store, started, events, boot };
}
