import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test';
import { DEFAULT_SUBAGENT_PROFILES } from '@usagii/shared';
import { runMigrations } from '../src/db/migrations';
import { MIGRATIONS } from '../src/db/migrations/index';
import {
  SUBAGENT_ABORT_DEADLINE_MS,
  SubagentOrchestrator,
} from '../src/orchestrator/subagent-orchestrator';
import {
  claimWorktreeFiles,
  normalizeClaimPath,
  SubagentClaimPathError,
  SubagentFileClaimConflictError,
} from '../src/workers/file-claims';
import { LEASE_TTL_MS, WorkerLeaseManager } from '../src/workers/lease-manager';

const ROOT = 'C:\\Repo';

let db: Database;
let now: number;
let leases: WorkerLeaseManager;

beforeEach(() => {
  db = new Database(':memory:', { strict: true });
  runMigrations(db, MIGRATIONS);
  now = 1_000_000;
  leases = new WorkerLeaseManager(db, { now: () => now });
});
afterEach(() => db.close());

const claim = (workerId: string, filePaths: string[], onLost?: () => void, worktreeRoot = ROOT) =>
  claimWorktreeFiles(leases, { workerId, worktreeRoot, filePaths, ...(onLost ? { onLost } : {}) });

describe('normalizeClaimPath', () => {
  test('cleans relative paths', () => {
    expect(normalizeClaimPath('SRC\\a.ts')).toBe('SRC/a.ts');
    expect(normalizeClaimPath('./src//b/../a.ts')).toBe('src/a.ts');
    expect(normalizeClaimPath(' src/dir/ ')).toBe('src/dir');
  });

  test.each([
    '../secret',
    'src/../../x',
    '/etc/passwd',
    'C:\\repo\\a.ts',
    '\\\\server\\share',
    '',
    '.',
  ])('rejects %p', (bad) => {
    expect(() => normalizeClaimPath(bad)).toThrow(SubagentClaimPathError);
  });
});

describe('claimWorktreeFiles', () => {
  test('spellings of one file, and folders around it, conflict; a sibling does not', async () => {
    const a = await claim('A', ['src/a.ts']);
    for (const path of ['SRC/A.ts', 'src/../src/a.ts', './src//a.ts', 'src']) {
      await expect(claim('B', [path])).rejects.toBeInstanceOf(SubagentFileClaimConflictError);
    }
    await expect(claim('B', ['b.ts', './src/a.ts'])).rejects.toMatchObject({
      filePath: 'src/a.ts',
      conflictingRunId: 'A',
    });
    const b = await claim('B', ['src/a.tsx']);
    await a.release();
    await (await claim('C', ['src/a.ts'])).release();
    await b.release();
  });

  test('the same path in another worktree is another file', async () => {
    const a = await claim('A', ['a.ts']);
    const b = await claim('B', ['a.ts'], undefined, 'C:\\Repo-2');
    await a.release();
    await b.release();
  });

  test('Linux files that differ only by case are two files', async () => {
    const a = await claim('A', ['a.ts'], undefined, '/home/me/repo');
    const b = await claim('B', ['A.ts'], undefined, '/home/me/repo');
    await a.release();
    await b.release();
  });

  test('a lapsed claim nobody took is taken again', async () => {
    let lost = 0;
    const a = await claim('A', ['a.ts', 'b.ts'], () => {
      lost += 1;
    });
    now += 60_000;
    leases.reapExpired();
    expect(await a.stillHeld()).toBe(true);
    expect(lost).toBe(0);
    await expect(claim('B', ['a.ts'])).rejects.toBeInstanceOf(SubagentFileClaimConflictError);
    await a.release();
  });

  test('a lapsed claim another worker took is lost for good', async () => {
    const a = await claim('A', ['a.ts']);
    now += 60_000;
    const b = await claim('B', ['a.ts']);
    expect(await a.stillHeld()).toBe(false);
    await b.release();
    expect(await a.stillHeld()).toBe(false);
    await a.release();
  });

  test('the heartbeat reports a takeover once', async () => {
    const lost = Promise.withResolvers<void>();
    let calls = 0;
    const a = await claimWorktreeFiles(leases, {
      workerId: 'A',
      worktreeRoot: ROOT,
      filePaths: ['a.ts'],
      ttlMs: 30,
      onLost: () => {
        calls += 1;
        lost.resolve();
      },
    });
    now += 60_000;
    const b = await claim('B', ['a.ts']);
    await lost.promise;
    await Bun.sleep(30);
    expect(calls).toBe(1);
    await a.release();
    await b.release();
  });

  test('a database that cannot answer counts as not held', async () => {
    const a = await claimWorktreeFiles(
      {
        acquireAll: (inputs) => leases.acquireAll(inputs),
        renewAll: () => Promise.reject(new Error('busy')),
        releaseAllForWorker: (workerId) => leases.releaseAllForWorker(workerId),
      },
      { workerId: 'A', worktreeRoot: ROOT, filePaths: ['a.ts'] },
    );
    expect(await a.stillHeld()).toBe(false);
    await a.release();
  });

  test.each(['C:\\', '/'])('files can be claimed in a project at the root %s', async (root) => {
    const a = await claim('A', ['a.ts'], undefined, root);
    await expect(claim('B', ['a.ts'], undefined, root)).rejects.toBeInstanceOf(
      SubagentFileClaimConflictError,
    );
    await a.release();
  });

  test.each(['renewAll', 'acquireAll'] as const)(
    'a release during %s means the files are no longer held',
    async (slow) => {
      const gate = Promise.withResolvers<void>();
      const reached = Promise.withResolvers<void>();
      let isSlow = false;
      const hold = async (step: string) => {
        if (!isSlow || step !== slow) return;
        reached.resolve();
        await gate.promise;
      };
      const a = await claimWorktreeFiles(
        {
          acquireAll: async (inputs) => {
            const result = leases.acquireAll(inputs);
            await hold('acquireAll');
            return result;
          },
          renewAll: async (workerId, grants, ttlMs) => {
            const result = leases.renewAll(workerId, grants, ttlMs);
            await hold('renewAll');
            return result;
          },
          releaseAllForWorker: (workerId) => leases.releaseAllForWorker(workerId),
        },
        { workerId: 'A', worktreeRoot: ROOT, filePaths: ['a.ts'] },
      );
      isSlow = true;
      if (slow === 'acquireAll') now += 60_000;
      const held = a.stillHeld();
      await reached.promise;
      await a.release();
      gate.resolve();
      expect(await held).toBe(false);
      expect(leases.listForWorker('A')).toEqual([]);
    },
  );

  test('nothing is taken again after release', async () => {
    const a = await claim('A', ['a.ts']);
    await a.release();
    expect(await a.stillHeld()).toBe(false);
    expect(leases.listForWorker('A')).toEqual([]);
  });
});

describe('SubagentOrchestrator', () => {
  const profile = DEFAULT_SUBAGENT_PROFILES.find((p) => p.id === 'implement');
  if (!profile) throw new Error('missing implement profile');
  const run = {
    runId: 'run-1',
    profile,
    task: 'task',
    stepLabels: ['Step'],
    staticInstructions: '',
    parentThreadId: 'thread',
    parentTurnId: 'turn',
    hookCwd: ROOT,
    claimFilePaths: ['a.ts'],
    prepareWorktree: async () => 'C:\\Repo-wt',
  };
  const untilAborted = (signal: AbortSignal) =>
    new Promise<void>((resolve) => {
      if (signal.aborted) resolve();
      signal.addEventListener('abort', () => resolve(), { once: true });
    });

  test('a run whose files were taken over fails and is stopped', async () => {
    jest.useFakeTimers();
    try {
      const orchestrator = new SubagentOrchestrator({ leases });
      const result = await orchestrator.executeRun({
        ...run,
        worker: async (ctx) => {
          now += 60_000;
          leases.acquireAll([
            { scopeKey: 'file:c:/repo/a.ts', workerId: 'other', ownerKind: 'local' },
          ]);
          jest.advanceTimersByTime(LEASE_TTL_MS / 3);
          await untilAborted(ctx.signal);
          expect(await ctx.claimsHeld()).toBe(false);
          return 'late';
        },
      });
      expect(result.state.status).toBe('failed');
      expect(result.state.returnEnvelope).toContain('another worker took them over');
      expect(leases.listForWorker('other')).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });

  test('a lease release that hangs delays neither the kill nor, for long, the run', async () => {
    let released = 0;
    const orchestrator = new SubagentOrchestrator({
      leases: {
        acquireAll: (inputs) => leases.acquireAll(inputs),
        renewAll: (workerId, grants, ttlMs) => leases.renewAll(workerId, grants, ttlMs),
        releaseAllForWorker: () => {
          released += 1;
          return new Promise<number>(() => undefined);
        },
      },
    });
    const started = Promise.withResolvers<void>();
    let releasedAtKill = -1;
    const running = orchestrator.executeRun({
      ...run,
      onAbortTeardown: () => {
        releasedAtKill = released;
      },
      worker: async (ctx) => {
        started.resolve();
        await untilAborted(ctx.signal);
        return '';
      },
    });
    await started.promise;
    const before = performance.now();
    expect(await orchestrator.abortRun('run-1')).toBe(true);
    expect(performance.now() - before).toBeLessThan(SUBAGENT_ABORT_DEADLINE_MS);
    expect(releasedAtKill).toBe(0);
    expect((await running).state.status).toBe('cancelled');
    expect(released).toBe(1);
  });
});
