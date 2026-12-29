import { Database } from 'bun:sqlite';
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createContextStore } from '../src/db/context-store';
import { runMigrations } from '../src/db/migrations';
import { MIGRATIONS } from '../src/db/migrations/index';
import { createRewindStore } from '../src/db/rewind-store';
import { keyOf } from '../src/db/shared-projects';
import { createSharedSessions } from '../src/db/shared-sessions';
import { createThreadOpsStore } from '../src/db/thread-ops-store';
import { createTurnStore } from '../src/db/turn-store';
import { createTempDirTracker } from './helpers/temp-dir';

const temps = createTempDirTracker();
const databases: Database[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  temps.cleanup();
});

/** A file database that never waits for the disk: about 150 migrations and writes run here. */
function openFile(path: string): Database {
  const db = new Database(path, { create: true, strict: true });
  databases.push(db);
  db.run('PRAGMA journal_mode = MEMORY');
  db.run('PRAGMA synchronous = OFF');
  return db;
}

const OWNER = 'principal-1';

/** Two profiles that share the sessions of one project. */
function profiles() {
  const dir = temps.make('usagii-shared-rewinds-');
  const project = join(dir, 'project');
  mkdirSync(project);
  const sharedPath = join(dir, 'shared.db');
  const shared = openFile(sharedPath);
  runMigrations(shared, MIGRATIONS);
  shared.close();
  let last = 1_000;
  const now = (): number => ++last;
  const open = (me: string) => {
    const blobsDir = join(dir, me);
    const sharedBlobsDir = join(dir, 'blobs');
    mkdirSync(blobsDir);
    mkdirSync(sharedBlobsDir, { recursive: true });
    const db = openFile(join(dir, `${me}.db`));
    db.run('PRAGMA foreign_keys = ON');
    runMigrations(db, MIGRATIONS);
    db.query('ATTACH DATABASE ?1 AS shared').run(sharedPath);
    db.run('PRAGMA shared.journal_mode = MEMORY');
    db.run('PRAGMA shared.synchronous = OFF');
    db.query(
      `INSERT INTO project (project_id, name, root_path, env_kind, distro, default_branch, created_at, updated_at)
       VALUES (?1, 'p', ?2, 'windows', NULL, 'main', 1, 1)`,
    ).run(`p-${me}`, project);
    return {
      db,
      sessions: createSharedSessions(db, now, {
        me,
        profiles: ['a', 'b'],
        blobsDir,
        sharedBlobsDir,
      }),
      turns: createTurnStore(db, now),
      threads: createThreadOpsStore(db, now),
      context: createContextStore(db, now),
      rewinds: createRewindStore(db, now, () => undefined),
    };
  };
  const key = keyOf({ root_path: project, distro: null });
  return { a: open('a'), b: open('b'), project, key, now };
}

test('a rewind and a pruned item reach the other profile, and so does taking them back', async () => {
  const { a, b, project, key, now } = profiles();
  a.sessions.setSharing(key, true);
  const { threadId } = await a.turns.createThread({
    principalId: OWNER,
    title: 'shared',
    commandId: 'c-0',
  });
  a.db
    .query(
      `INSERT INTO thread_worktree (thread_id, root_path, env_kind, distro, updated_at)
       VALUES (?1, ?2, 'windows', NULL, ?3)`,
    )
    .run(threadId, project, now());
  const turnIds: string[] = [];
  for (const n of [1, 2]) {
    const { turnId } = await a.turns.startTurn({
      principalId: OWNER,
      threadId,
      commandId: `c-${n}`,
      prompt: `turn ${n}`,
      presetId: 'builder',
      route: 'fake',
    });
    await a.turns.finishTurn({
      principalId: OWNER,
      threadId,
      turnId,
      commandId: `f-${n}`,
      status: 'completed',
      needsReview: false,
      reason: 'completed',
      usage: null,
    } as never);
    turnIds.push(turnId);
  }
  const sync = (from: typeof a, to: typeof a): void => {
    for (const id of from.sessions.toPush()) expect(from.sessions.push(id)).toBe(true);
    const { known, fresh } = to.sessions.toPull();
    for (const id of [...known, ...fresh]) expect(to.sessions.pull(id)).toBe(true);
  };
  const shown = (of: typeof a): string[] =>
    of.threads
      .openThreadFull({ principalId: OWNER, threadId, afterSeq: null, limit: 16 })
      .rows.filter((r) => r.kind === 'turn.started')
      .map((r) => JSON.parse(r.payloadJson ?? '{}').prompt);
  sync(a, b);
  expect(shown(b)).toEqual(['turn 1', 'turn 2']);

  const [first] = a.db
    .query<{ event_id: string }, []>("SELECT event_id FROM event_log WHERE kind = 'turn.started'")
    .all();
  a.context.putContextExclusion({
    threadId,
    eventId: first?.event_id ?? '',
    partKey: '',
    state: 'active',
    recallPolicy: 'block_recall',
    unpinned: false,
    tokenSavedEst: 5,
  });
  const rewind = a.rewinds.recordRewind({
    id: crypto.randomUUID(),
    threadId,
    targetTurnId: turnIds[1] ?? '',
    scope: 'both',
    worktreeRoot: project,
    undoCheckpointId: null,
    checkpointIds: [],
    hiddenTurnIds: [turnIds[1] ?? ''],
    rewoundByTurnId: turnIds[1] ?? '',
  });
  sync(a, b);
  expect(shown(b)).toEqual(['turn 1']);
  expect(b.context.listContextExclusions({ threadId })).toHaveLength(1);
  // Only the profile that has the snapshots could undo the rewind.
  expect(b.rewinds.getUndoableRewind({ threadId })).toBeNull();

  a.rewinds.markRewindUndone({ id: rewind.id });
  a.context.endContextExclusion({ threadId, eventId: first?.event_id ?? '', partKey: '' });
  sync(a, b);
  expect(shown(b)).toEqual(['turn 1', 'turn 2']);
  expect(b.context.listContextExclusions({ threadId })).toEqual([]);
  expect(a.sessions.toPush()).toEqual([]);
});
