import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { runMigrations } from '../src/db/migrations';
import { MIGRATIONS } from '../src/db/migrations/index';
import { createProjectStore } from '../src/db/project-store';
import { createThreadOpsStore } from '../src/db/thread-ops-store';
import { createTurnStore } from '../src/db/turn-store';

const OWNER = 'owner-1';

function setup() {
  const db = new Database(':memory:');
  runMigrations(db, MIGRATIONS);
  let clock = 1_700_000_000_000;
  const now = () => ++clock;
  return { db, turns: createTurnStore(db, now), ops: createThreadOpsStore(db, now), now };
}

describe('thread.delete (soft delete)', () => {
  test('a deleted session leaves the list, reads as not found and logs thread.deleted', async () => {
    const { db, turns, ops } = setup();
    const keep = await turns.createThread({ principalId: OWNER, title: 'Keep', commandId: 'c-1' });
    const gone = await turns.createThread({ principalId: OWNER, title: 'Gone', commandId: 'c-2' });

    ops.deleteThread({ principalId: OWNER, threadId: gone.threadId, commandId: 'c-3' });

    const ids = ops
      .listThreads({ principalId: OWNER, cursor: null, limit: 50 })
      .items.map((item) => item.threadId);
    expect(ids).toContain(keep.threadId);
    expect(ids).not.toContain(gone.threadId);
    expect(() =>
      ops.pinThread({
        principalId: OWNER,
        threadId: gone.threadId,
        pinned: true,
        commandId: 'c-4',
      }),
    ).toThrow(/not_found|not found/i);
    const kinds = db
      .query<{ kind: string }, [string]>('SELECT kind FROM event_log WHERE thread_id = ?1')
      .all(gone.threadId)
      .map((row) => row.kind);
    expect(kinds).toContain('thread.deleted');
    db.close();
  });

  test('the same command id is idempotent and another owner cannot delete', async () => {
    const { db, turns, ops } = setup();
    const t = await turns.createThread({ principalId: OWNER, title: 'Mine', commandId: 'c-1' });
    expect(() =>
      ops.deleteThread({ principalId: 'someone-else', threadId: t.threadId, commandId: 'c-x' }),
    ).toThrow(/not_found|not found|forbidden/i);
    const first = ops.deleteThread({ principalId: OWNER, threadId: t.threadId, commandId: 'c-2' });
    const again = ops.deleteThread({ principalId: OWNER, threadId: t.threadId, commandId: 'c-2' });
    expect(again).toEqual(first);
    db.close();
  });

  test('a command id that deleted one session cannot be reused to report another as deleted', async () => {
    const { db, turns, ops } = setup();
    const a = await turns.createThread({ principalId: OWNER, title: 'A', commandId: 'c-1' });
    const b = await turns.createThread({ principalId: OWNER, title: 'B', commandId: 'c-2' });
    ops.deleteThread({ principalId: OWNER, threadId: a.threadId, commandId: 'c-3' });
    expect(() =>
      ops.deleteThread({ principalId: OWNER, threadId: b.threadId, commandId: 'c-3' }),
    ).toThrow(/another operation/);
    const ids = ops
      .listThreads({ principalId: OWNER, cursor: null, limit: 50 })
      .items.map((item) => item.threadId);
    expect(ids).toContain(b.threadId);
    db.close();
  });
});

describe('project.remove', () => {
  test('forgets the project record and reports whether one was removed', () => {
    const { db, now } = setup();
    const projects = createProjectStore(db, now);
    projects.upsertProject({
      projectId: 'p-1',
      name: 'One',
      rootPath: 'C:\\code\\one',
      envKind: 'windows',
      distro: null,
      defaultBranch: 'main',
    });
    expect(projects.removeProject({ projectId: 'p-1' })).toBe(true);
    expect(projects.getProject({ projectId: 'p-1' })).toBeNull();
    expect(projects.removeProject({ projectId: 'p-1' })).toBe(false);
    db.close();
  });

  test('deleteThread clears subagent runs and file claims atomically', async () => {
    const { db, turns, ops, now } = setup();
    const { createSubagentStore } = await import('../src/db/subagent-store');
    const subagents = createSubagentStore(db, now);
    const t = await turns.createThread({ principalId: OWNER, title: 'Sub', commandId: 'c-1' });
    subagents.saveRun({
      runId: 'run-1',
      profileId: 'explore',
      parentThreadId: t.threadId,
      parentTurnId: 'turn-1',
      status: 'completed',
      currentStep: 1,
      totalSteps: 1,
      steps: [{ index: 1, label: 'Done', status: 'completed' }],
      startedAt: now(),
      finishedAt: now(),
    });
    subagents.acquireFileClaims({
      runId: 'run-1',
      parentThreadId: t.threadId,
      filePaths: ['src/a.ts'],
    });
    expect(subagents.listRunsByThread(t.threadId)).toHaveLength(1);
    expect(subagents.listFileClaims(t.threadId)).toHaveLength(1);

    ops.deleteThread({ principalId: OWNER, threadId: t.threadId, commandId: 'c-2' });
    expect(subagents.listRunsByThread(t.threadId)).toHaveLength(0);
    expect(subagents.listFileClaims(t.threadId)).toHaveLength(0);
    db.close();
  });

  test('DurableChatService rejects worktree rebind and subagent dispatch on a deleted thread, and blocks delete during pending self-heal', async () => {
    const { createAcpStore } = await import('../src/db/acp-store');
    const { createSubagentStore } = await import('../src/db/subagent-store');
    const { DurableChatService } = await import('../src/turns/durable-chat');
    const { db, turns, ops, now } = setup();
    const acp = createAcpStore(db, now);
    const subagents = createSubagentStore(db, now);
    subagents.saveSettings({
      ...subagents.getSettings().settings,
      enableSubagents: true,
    });
    const worker = {
      turn: async (method: string, input: unknown) =>
        (turns as unknown as Record<string, (arg: unknown) => unknown>)[method]?.(input),
      threadOp: async (method: string, input: unknown) =>
        (ops as unknown as Record<string, (arg: unknown) => unknown>)[method]?.(input),
      acpOp: async (method: string, input: unknown) =>
        (acp as unknown as Record<string, (arg: unknown) => unknown>)[method]?.(input),
      subagentOp: async (method: string, input: unknown) => {
        if (method === 'getSettings') return subagents.getSettings();
        if (method === 'listProfiles') return subagents.listProfiles();
        if (method === 'getProfile')
          return subagents.getProfile((input as { profileId: string }).profileId);
        return (subagents as unknown as Record<string, (arg: unknown) => unknown>)[method]?.(input);
      },
    };
    const chat = new DurableChatService({
      worker: worker as never,
      blobStore: {} as never,
      profileId: 'default',
      principalId: OWNER,
      defaultWorktreeRoot: 'C:\\repo',
      subagentBridgeEnvOverride: true,
    });

    const created = await turns.createThread({
      principalId: OWNER,
      title: 'Live',
      commandId: 'c-1',
    });
    const priv = chat as unknown as {
      selfHealSendsInFlight: Map<string, string>;
    };
    // While Auto-Verify holds a deferred self-heal send, thread.delete must refuse with thread_busy.
    priv.selfHealSendsInFlight.set('heal-1', created.threadId);
    const busyRes = await chat.handleCommand({
      v: 1,
      id: 'del-busy',
      type: 'thread.delete',
      payload: { threadId: created.threadId },
    });
    expect(busyRes).toMatchObject({ type: 'error', payload: { code: 'thread_busy' } });
    priv.selfHealSendsInFlight.delete('heal-1');

    // Once idle, delete succeeds.
    const delRes = await chat.handleCommand({
      v: 1,
      id: 'del-ok',
      type: 'thread.delete',
      payload: { threadId: created.threadId },
    });
    expect(delRes.type).toBe('thread.accepted');

    // Rebinding a deleted thread is refused with not_found and writes no binding.
    const rebindRes = await chat.handleCommand({
      v: 1,
      id: 'rebind-deleted',
      type: 'thread.worktree.set',
      payload: { threadId: created.threadId, rootPath: 'C:\\other' },
    });
    expect(rebindRes).toMatchObject({ type: 'error', payload: { code: 'not_found' } });
    expect(acp.getThreadWorktree({ threadId: created.threadId })).toBeNull();

    // Standalone subagent dispatch on a deleted thread is refused with not_found.
    const dispatchRes = await chat.handleCommand({
      v: 1,
      id: 'dispatch-deleted',
      type: 'subagent.dispatch',
      payload: {
        threadId: created.threadId,
        profileId: 'explore',
        task: 'inspect',
      },
    });
    expect(dispatchRes).toMatchObject({
      type: 'subagent.dispatch.result',
      payload: { ok: false, status: 'refused', errorCode: 'not_found' },
    });
    db.close();
  });
  test('message parts are read only through the session that holds the turn', async () => {
    const { db, turns, ops } = setup();
    const a = await turns.createThread({ principalId: OWNER, title: 'A', commandId: 'c-1' });
    const b = await turns.createThread({ principalId: OWNER, title: 'B', commandId: 'c-2' });
    const started = await turns.startTurn({
      principalId: OWNER,
      threadId: a.threadId,
      commandId: 'c-3',
      prompt: 'private words',
      presetId: 'builder',
      route: 'fake',
    });
    ops.saveMessageParts({
      principalId: OWNER,
      threadId: a.threadId,
      turnId: started.turnId,
      parts: [{ kind: 'text', text: 'private words' }],
      profile: 'default',
    });
    const read = (threadId: string) =>
      ops.getMessageParts({
        principalId: OWNER,
        threadId,
        turnId: started.turnId,
        afterOrdinal: 0,
        profile: 'default',
      });
    expect(read(a.threadId)).toEqual([{ ordinal: 0, kind: 'text', text: 'private words' }]);
    // Another live session can't reach A's parts by naming A's turn, before or after A is deleted.
    expect(read(b.threadId)).toEqual([]);
    ops.deleteThread({ principalId: OWNER, threadId: a.threadId, commandId: 'c-4' });
    expect(read(b.threadId)).toEqual([]);
    expect(() => read(a.threadId)).toThrow(/not_found|not found/i);
    db.close();
  });
  test('DurableChatService waits for an unfinished rewind before a delete, and refuses rewinds of a deleted session', async () => {
    const { createAcpStore } = await import('../src/db/acp-store');
    const { DurableChatService } = await import('../src/turns/durable-chat');
    const { db, turns, ops, now } = setup();
    const acp = createAcpStore(db, now);
    const worker = {
      turn: async (method: string, input: unknown) =>
        (turns as unknown as Record<string, (arg: unknown) => unknown>)[method]?.(input),
      threadOp: async (method: string, input: unknown) =>
        (ops as unknown as Record<string, (arg: unknown) => unknown>)[method]?.(input),
      acpOp: async (method: string, input: unknown) =>
        (acp as unknown as Record<string, (arg: unknown) => unknown>)[method]?.(input),
    };
    const chat = new DurableChatService({
      worker: worker as never,
      blobStore: {} as never,
      profileId: 'default',
      principalId: OWNER,
      defaultWorktreeRoot: 'C:\\repo',
    });
    const created = await turns.createThread({ principalId: OWNER, title: 'R', commandId: 'c-1' });
    const started = await turns.startTurn({
      principalId: OWNER,
      threadId: created.threadId,
      commandId: 'c-2',
      prompt: 'hi',
      presetId: 'builder',
      route: 'fake',
    });
    const manager = (chat as unknown as { checkpointManager: Record<string, unknown> })
      .checkpointManager;
    let open: { threadId: string; worktreeRoot: string }[] = [
      { threadId: created.threadId, worktreeRoot: 'C:\\repo' },
    ];
    manager.listOpenRewindAttempts = async () => open;

    // A partial rewind's durable attempt keeps the session from being deleted.
    const busy = await chat.handleCommand({
      v: 1,
      id: 'del-busy',
      type: 'thread.delete',
      payload: { threadId: created.threadId },
    });
    expect(busy).toMatchObject({ type: 'error', payload: { code: 'thread_busy' } });

    open = [];
    const deleted = await chat.handleCommand({
      v: 1,
      id: 'del-ok',
      type: 'thread.delete',
      payload: { threadId: created.threadId },
    });
    expect(deleted.type).toBe('thread.accepted');

    // Once deleted, neither rewind reads its checkpoints or writes files.
    let checkpointsRead = 0;
    manager.listCheckpoints = async () => {
      checkpointsRead += 1;
      return [];
    };
    manager.getCheckpoint = async () => {
      checkpointsRead += 1;
      return null;
    };
    const full = await chat.handleCommand({
      v: 1,
      id: 'rewind-deleted',
      type: 'turn.rewind',
      payload: { threadId: created.threadId, turnId: started.turnId, scope: 'code' },
    });
    expect(full).toMatchObject({ type: 'error', payload: { code: 'not_found' } });
    const symbol = await chat.handleCommand({
      v: 1,
      id: 'rewind-symbol-deleted',
      type: 'turn.rewind.symbol',
      payload: {
        threadId: created.threadId,
        turnId: started.turnId,
        filePath: 'a.ts',
        symbolName: 'f',
      },
    });
    expect(symbol).toMatchObject({ type: 'error', payload: { code: 'not_found' } });
    expect(checkpointsRead).toBe(0);

    // A resent delete still gets its stored receipt, even when the attempt list can't be read.
    manager.listOpenRewindAttempts = async () => {
      throw new Error('inventory unreadable');
    };
    const resent = await chat.handleCommand({
      v: 1,
      id: 'del-ok',
      type: 'thread.delete',
      payload: { threadId: created.threadId },
    });
    expect(resent).toMatchObject({ type: 'thread.accepted', payload: deleted.payload });
    db.close();
  });
});
