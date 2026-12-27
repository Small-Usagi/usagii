import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { runMigrations } from '../src/db/migrations';
import { MIGRATIONS } from '../src/db/migrations/index';
import {
  type AcquireLeaseInput,
  type LeaseGrant,
  WorkerLeaseManager,
} from '../src/workers/lease-manager';
import { normalizeLeaseScope } from '../src/workers/lease-scope';

const TTL = 30_000;
const ROOT = 'C:\\Repo';
const WORKTREE = normalizeLeaseScope('worktree', ROOT);

let db: Database;
let now: number;
let leases: WorkerLeaseManager;

beforeEach(() => {
  db = new Database(':memory:', { strict: true });
  runMigrations(db, MIGRATIONS);
  now = 1_000_000;
  leases = new WorkerLeaseManager(db, { now: () => now });
});
afterEach(() => {
  leases.dispose();
  db.close();
});

const file = (path: string, workerId: string): AcquireLeaseInput => ({
  scopeKey: normalizeLeaseScope('file', `${ROOT}\\${path}`),
  parentScopeKey: WORKTREE,
  workerId,
  ownerKind: 'local',
});
const worktree = (workerId: string): AcquireLeaseInput => ({
  scopeKey: WORKTREE,
  workerId,
  ownerKind: 'local',
});
function take(input: AcquireLeaseInput, manager = leases): LeaseGrant {
  const result = manager.acquire(input);
  if (!result.ok) throw new Error(`unexpected conflict with ${result.holderWorkerId}`);
  return result;
}
const count = (): number =>
  db.query<{ n: number }, []>('SELECT count(*) AS n FROM worker_leases').get()?.n ?? -1;

describe('exclusion', () => {
  test('a second worker is refused and told who holds the scope', () => {
    const held = take(file('a.ts', 'A'));
    expect(leases.acquire(file('a.ts', 'B'))).toEqual({
      ok: false,
      holderWorkerId: 'A',
      expiresAt: held.expiresAt,
      conflictScope: 'file:c:/repo/a.ts',
      requestedScope: 'file:c:/repo/a.ts',
    });
    expect(leases.release(held.leaseId, 'B')).toBe(false);
    expect(leases.release(held.leaseId, 'A', held.fencingToken)).toBe(true);
    expect(leases.acquire(file('a.ts', 'B')).ok).toBe(true);
  });

  test('two managers on one database exclude each other', () => {
    const other = new WorkerLeaseManager(db, { now: () => now });
    take(file('a.ts', 'A'));
    expect(other.acquire(file('a.ts', 'B'))).toMatchObject({ ok: false, holderWorkerId: 'A' });
  });

  test('the same worker extends its lease and keeps the token', () => {
    const first = take(file('a.ts', 'A'));
    now += 10_000;
    const second = take(file('a.ts', 'A'));
    expect(second).toEqual({ ...first, expiresAt: now + TTL, renewed: true });
    expect(count()).toBe(1);
  });

  test('acquireAll takes nothing when one scope conflicts', () => {
    take(file('b.ts', 'A'));
    expect(leases.acquireAll([file('a.ts', 'B'), file('b.ts', 'B')])).toMatchObject({
      ok: false,
      requestedScope: 'file:c:/repo/b.ts',
    });
    expect(leases.listForWorker('B')).toEqual([]);
  });

  test('releaseAllForWorker frees only that worker', () => {
    take(file('a.ts', 'A'));
    take(file('b.ts', 'A'));
    take(file('c.ts', 'B'));
    expect(leases.releaseAllForWorker('A')).toBe(2);
    expect(count()).toBe(1);
  });
});

describe('expiry and fencing', () => {
  test('a lease holds through its last millisecond', () => {
    take(file('a.ts', 'A'));
    now += TTL;
    expect(leases.acquire(file('a.ts', 'B')).ok).toBe(false);
    now += 1;
    expect(leases.acquire(file('a.ts', 'B')).ok).toBe(true);
  });

  test('a worker that slept through its TTL can neither renew nor verify', () => {
    const a = take(file('a.ts', 'A'));
    const { scopeKey } = file('a.ts', 'A');
    expect(leases.verifyFencingToken(scopeKey, 'A', a.fencingToken)).toBe(true);
    now += TTL + 1;
    expect(leases.verifyFencingToken(scopeKey, 'A', a.fencingToken)).toBe(false);
    expect(leases.renew(a.leaseId, 'A', a.fencingToken)).toEqual({ ok: false, reason: 'expired' });

    const b = take(file('a.ts', 'B'));
    expect(b.fencingToken).toBeGreaterThan(a.fencingToken);
    expect(leases.renew(a.leaseId, 'A', a.fencingToken)).toEqual({ ok: false, reason: 'stolen' });
    expect(leases.verifyFencingToken(scopeKey, 'A', a.fencingToken)).toBe(false);
    expect(leases.verifyFencingToken(scopeKey, 'B', b.fencingToken)).toBe(true);
  });

  test('renew extends, rejects a wrong token and does not know foreign leases', () => {
    const a = take(file('a.ts', 'A'));
    now += 20_000;
    expect(leases.renew(a.leaseId, 'A', a.fencingToken)).toEqual({
      ok: true,
      expiresAt: now + TTL,
    });
    expect(leases.renew(a.leaseId, 'A', a.fencingToken + 1)).toMatchObject({ reason: 'stolen' });
    expect(leases.renew('nope', 'A', 1)).toEqual({ ok: false, reason: 'not_found' });
  });

  test.each(['expired', 'stolen'] as const)(
    'renewAll extends nothing when one lease is %s',
    (reason) => {
      const short = take({ ...file('b.ts', 'A'), ttlMs: 10_000 });
      const long = take(file('a.ts', 'A'));
      now += 10_001;
      if (reason === 'stolen') take(file('b.ts', 'B'));
      expect(leases.renewAll('A', [long, short])).toEqual({ ok: false, reason });
      expect(leases.listForWorker('A')).toMatchObject([
        { leaseId: long.leaseId, expiresAt: long.expiresAt },
      ]);
    },
  );

  test('renewAll gives every lease the expiry it returns', () => {
    let clock = now;
    const ticking = new WorkerLeaseManager(db, { now: () => clock++ });
    const grants = [take(file('a.ts', 'A'), ticking), take(file('b.ts', 'A'), ticking)];
    const renewed = ticking.renewAll('A', grants);
    if (!renewed.ok) throw new Error(renewed.reason);
    expect(ticking.listForWorker('A').map((lease) => lease.expiresAt)).toEqual([
      renewed.expiresAt,
      renewed.expiresAt,
    ]);
  });

  test('tokens keep growing after every lease is gone and the engine restarted', () => {
    const a = take(file('a.ts', 'A'));
    leases.releaseAllForWorker('A');
    const next = new WorkerLeaseManager(db, { now: () => now });
    expect(take(file('a.ts', 'B'), next).fencingToken).toBeGreaterThan(a.fencingToken);
  });

  test('reapExpired returns what it evicted and keeps live leases', () => {
    const a = take(file('a.ts', 'A'));
    now += 20_000;
    take(file('b.ts', 'B'));
    now += 10_001;
    expect(leases.reapExpired()).toMatchObject([{ leaseId: a.leaseId, workerId: 'A' }]);
    expect(count()).toBe(1);
  });

  test('startHeartbeat reports a lost lease once', async () => {
    const a = take({ ...file('a.ts', 'A'), ttlMs: 30 });
    const lost = Promise.withResolvers<string>();
    let calls = 0;
    leases.startHeartbeat({ ...a, workerId: 'A', ttlMs: 30 }, 1, (reason) => {
      calls += 1;
      lost.resolve(reason);
    });
    now += TTL;
    take(file('a.ts', 'B'));
    expect(await lost.promise).toBe('stolen');
    await Bun.sleep(5);
    expect(calls).toBe(1);
  });
});

describe('engine restarts', () => {
  test('a new boot drops crashed local leases at once and leaves remote ones to their TTL', () => {
    take(file('a.ts', 'crashed'));
    take({ ...file('b.ts', 'phone'), ownerKind: 'remote' });
    const next = new WorkerLeaseManager(db, { now: () => now });
    expect(next.hostBootId).not.toBe(leases.hostBootId);
    expect(next.reapStaleBootLeases()).toBe(1);
    expect(next.acquire(file('a.ts', 'B')).ok).toBe(true);
    expect(next.acquire(file('b.ts', 'B'))).toMatchObject({ holderWorkerId: 'phone' });
    now += TTL + 1;
    expect(next.acquire(file('b.ts', 'B')).ok).toBe(true);
  });

  test('its own boot leases survive reaping; dispose gives them up but keeps remote ones', () => {
    take(file('a.ts', 'A'));
    take({ ...file('b.ts', 'phone'), ownerKind: 'remote' });
    expect(leases.reapStaleBootLeases()).toBe(0);
    leases.dispose();
    expect(leases.listForWorker('A')).toEqual([]);
    expect(leases.listForWorker('phone')).toHaveLength(1);
  });

  test('releasing on a closed database does not throw', () => {
    const closed = new Database(':memory:');
    runMigrations(closed, MIGRATIONS);
    const manager = new WorkerLeaseManager(closed);
    closed.close();
    expect(manager.releaseAllForWorker('A')).toBe(0);
    expect(manager.release('x', 'A')).toBe(false);
  });
});

describe('normalizeLeaseScope', () => {
  test('Windows, forward-slash and WSL mount spellings are one key and collide', () => {
    const spellings = ['C:\\Repo\\Src\\A.ts', 'c:/repo/src/a.ts', '/mnt/c/Repo/Src/A.ts'];
    const keys = spellings.map((path) => normalizeLeaseScope('file', path));
    expect(new Set(keys)).toEqual(new Set(['file:c:/repo/src/a.ts']));
    const [first = '', ...rest] = keys;
    take({ scopeKey: first, workerId: 'A', ownerKind: 'local' });
    for (const scopeKey of rest) {
      expect(leases.acquire({ scopeKey, workerId: 'B', ownerKind: 'local' }).ok).toBe(false);
    }
  });

  test.each([
    ['\\\\?\\C:\\Repo\\\\x\\..\\a.ts', 'file:c:/repo/a.ts'],
    ['\\\\wsl$\\Ubuntu\\mnt\\c\\Repo\\a.ts', 'file:c:/repo/a.ts'],
    ['/mnt/c', 'file:c:/'],
    ['C:\\', 'file:c:/'],
    ['/home/Me//Repo/A.ts', 'file:/home/Me/Repo/A.ts'],
    ['/mnt/data/A.ts', 'file:/mnt/data/A.ts'],
    ['\\\\wsl$\\Ubuntu\\home\\Me\\A.ts', 'file:wsl:ubuntu:/home/Me/A.ts'],
    ['\\\\wsl.localhost\\Ubuntu\\home\\Me\\A.ts', 'file:wsl:ubuntu:/home/Me/A.ts'],
    ['\\\\Server\\Share\\A.ts', 'file://server/share/a.ts'],
  ])('%s', (raw, key) => {
    expect(normalizeLeaseScope('file', raw)).toBe(key);
  });

  test('thread ids keep their case; empty and relative targets throw', () => {
    expect(normalizeLeaseScope('thread', ' T-1 ')).toBe('thread:T-1');
    expect(() => normalizeLeaseScope('file', ' ')).toThrow();
    expect(() => normalizeLeaseScope('file', 'src/a.ts')).toThrow();
  });
});

describe('hierarchy', () => {
  test('a worktree lease blocks files in it, and a file blocks its worktree', () => {
    const whole = take(worktree('A'));
    expect(leases.acquire(file('a.ts', 'B'))).toMatchObject({
      holderWorkerId: 'A',
      conflictScope: WORKTREE,
    });
    expect(leases.acquire(file('a.ts', 'A')).ok).toBe(true);
    leases.releaseAllForWorker('A');
    expect(leases.verifyFencingToken(WORKTREE, 'A', whole.fencingToken)).toBe(false);

    take(file('a.ts', 'B'));
    expect(leases.acquire(worktree('A'))).toMatchObject({
      holderWorkerId: 'B',
      conflictScope: 'file:c:/repo/a.ts',
    });
    now += TTL + 1;
    expect(leases.acquire(worktree('A')).ok).toBe(true);
  });

  test.each([
    ['C:\\', 'C:\\Repo\\a.ts'],
    ['/', '/home/me/a.ts'],
  ])('the root %s conflicts both ways with a file below it', (root, path) => {
    const lease = (target: string, workerId: string): AcquireLeaseInput => ({
      scopeKey: normalizeLeaseScope('file', target),
      workerId,
      ownerKind: 'local',
    });
    take(lease(root, 'A'));
    expect(leases.acquire(lease(path, 'B')).ok).toBe(false);
    leases.releaseAllForWorker('A');
    take(lease(path, 'B'));
    expect(leases.acquire(lease(root, 'A')).ok).toBe(false);
  });

  test('a folder and the files in it conflict both ways; a name with the same start does not', () => {
    take(file('src/foo', 'A'));
    expect(leases.acquire(file('src/foo/bar.ts', 'B')).ok).toBe(false);
    expect(leases.acquire(file('src', 'B')).ok).toBe(false);
    expect(leases.acquire(file('src/foobar.ts', 'B')).ok).toBe(true);
  });
});
