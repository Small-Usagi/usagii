import { afterEach, describe, expect, test } from 'bun:test';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { WorktreeBroker } from '../src/acp/worktree-broker';
import { createOpenRouterAdapter } from '../src/adapters/openrouter/adapter';
import {
  type CheckpointFolders,
  pathPresentOrUnknown,
} from '../src/checkpoints/checkpoint-folders';
import { TurnCheckpointStore } from '../src/checkpoints/turn-checkpoint-store';
import { createTempDirTracker, settle } from './helpers';

const THREAD = 'thread-1';
const tempDirs = createTempDirTracker();

afterEach(() => {
  tempDirs.cleanup();
});

function makeRoot(prefix = 'usagii-ckpt-'): string {
  return tempDirs.make(prefix);
}

/** A store writing where pre-rename builds did: `<root>/.uraura/checkpoints`. */
function legacyStore(root: string): TurnCheckpointStore {
  return new TurnCheckpointStore({ storageDir: join(root, '.uraura', 'checkpoints') });
}

/** Captures `relPath` for `(THREAD, turnId)` and then writes `next` into it (the "edit"). */
function editInTurn(
  store: TurnCheckpointStore,
  root: string,
  turnId: string,
  relPath: string,
  next: string,
): void {
  const filePath = join(root, relPath);
  store.capturePreEdit({ threadId: THREAD, turnId, worktreeRoot: root, filePath });
  writeFileSync(filePath, next, 'utf8');
}

function listFilesRecursive(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort();
}

/** Writes the attempt file an interrupted `rewindFromTurn` leaves behind (pending, not done). */
function interruptedAttempt(
  store: TurnCheckpointStore,
  root: string,
  pending: string[],
  completed: string[] = [],
): void {
  store['saveRewindAttempt'](root, {
    threadId: THREAD,
    targetTurnId: 't1',
    completedPaths: completed,
    startedAt: 1,
    turnIds: ['t1'],
    pendingPaths: pending,
  });
}

describe('TurnCheckpointStore & OpenRouterAdapter tool-boundary steer', () => {
  test('captures first-touch pre-edit snapshots via WorktreeBroker and rewinds without touching unrelated dirty files', async () => {
    const root = makeRoot();

    const existingFile = join(root, 'src.ts');
    const unrelatedDirty = join(root, 'dirty.txt');
    const newFile = join(root, 'created.ts');
    writeFileSync(existingFile, 'export const v = 1;\n', 'utf8');
    writeFileSync(unrelatedDirty, 'keep me dirty\n', 'utf8');

    const store = new TurnCheckpointStore();
    const broker = new WorktreeBroker({
      worktreeRoot: root,
      authorizeMutation: async () => true,
      onBeforeWrite: (safePath) => {
        store.capturePreEdit({
          threadId: 'thread-1',
          turnId: 'turn-1',
          worktreeRoot: root,
          filePath: safePath,
        });
      },
    });

    // Mutate existing file twice in the same turn + create a brand-new file
    await broker.writeTextFile({ path: 'src.ts', content: 'export const v = 2;\n' });
    await broker.writeTextFile({ path: 'src.ts', content: 'export const v = 3;\n' });
    await broker.writeTextFile({ path: 'created.ts', content: 'export const added = true;\n' });

    expect(readFileSync(existingFile, 'utf8')).toBe('export const v = 3;\n');
    expect(existsSync(newFile)).toBe(true);
    expect(store.listTurnCheckpoints('thread-1', root)).toHaveLength(1);

    const res = store.rewindTurn({ threadId: 'thread-1', turnId: 'turn-1', worktreeRoot: root });
    expect(res.rewound).toBe(true);
    expect(res.restoredFiles).toEqual(['src.ts']);
    expect(res.removedFiles).toEqual(['created.ts']);

    expect(readFileSync(existingFile, 'utf8')).toBe('export const v = 1;\n');
    expect(existsSync(newFile)).toBe(false);
    expect(readFileSync(unrelatedDirty, 'utf8')).toBe('keep me dirty\n');

    const missing = store.rewindTurn({
      threadId: 'thread-1',
      turnId: 'turn-missing',
      worktreeRoot: root,
    });
    expect(missing).toEqual({ rewound: false, restoredFiles: [], removedFiles: [] });
  });

  test('a turn-created file that is now a directory is skipped with a reason, not deleted', () => {
    const root = makeRoot('usagii-ckpt-dir-');
    writeFileSync(join(root, 'src.ts'), 'v1', 'utf8');
    const store = new TurnCheckpointStore();
    for (const filePath of ['src.ts', 'created']) {
      store.capturePreEdit({ threadId: 't', turnId: 'turn-1', worktreeRoot: root, filePath });
    }
    writeFileSync(join(root, 'src.ts'), 'v2', 'utf8');
    mkdirSync(join(root, 'created'));
    writeFileSync(join(root, 'created', 'inner.txt'), 'keep', 'utf8');

    const res = store.rewindTurn({ threadId: 't', turnId: 'turn-1', worktreeRoot: root });
    expect(res.rewound).toBe(false);
    expect(res.restoredFiles).toEqual(['src.ts']);
    expect(res.removedFiles).toEqual([]);
    expect(res.skippedFiles).toEqual(['created']);
    expect(res.skippedReasons?.created).toContain('now_a_directory');
    expect(readFileSync(join(root, 'created', 'inner.txt'), 'utf8')).toBe('keep');
    expect(readFileSync(join(root, 'src.ts'), 'utf8')).toBe('v1');

    const ranged = store.rewindFromTurn({ threadId: 't', turnId: 'turn-1', worktreeRoot: root });
    expect(ranged.skippedFiles).toEqual(['created']);
    expect(ranged.skippedReasons?.created).toContain('now_a_directory');
  });

  test('hasTurnCheckpoint and rewindFromTurn restore earliest snapshot across multiple turns', async () => {
    const root = makeRoot('usagii-ckpt-range-');

    const fileA = join(root, 'a.ts');
    writeFileSync(fileA, 'v0\n', 'utf8');

    const store = new TurnCheckpointStore();
    store.capturePreEdit({
      threadId: 't-range',
      turnId: 'turn-1',
      worktreeRoot: root,
      filePath: fileA,
    });
    writeFileSync(fileA, 'v1\n', 'utf8');
    await settle(5);
    store.capturePreEdit({
      threadId: 't-range',
      turnId: 'turn-2',
      worktreeRoot: root,
      filePath: fileA,
    });
    writeFileSync(fileA, 'v2\n', 'utf8');

    expect(store.hasTurnCheckpoint('t-range', 'turn-1', root)).toBe(true);
    expect(store.hasTurnCheckpoint('t-range', 'turn-missing', root)).toBe(false);

    const convOnly = store.rewindFromTurn({
      threadId: 't-range',
      turnId: 'turn-1',
      worktreeRoot: root,
      scope: 'conversation',
    });
    expect(convOnly.rewound).toBe(true);
    expect(convOnly.turnsIncluded).toBe(2);
    expect(readFileSync(fileA, 'utf8')).toBe('v2\n');

    const both = store.rewindFromTurn({
      threadId: 't-range',
      turnId: 'turn-1',
      worktreeRoot: root,
      scope: 'both',
    });
    expect(both.rewound).toBe(true);
    expect(both.restoredFiles).toEqual(['a.ts']);
    expect(readFileSync(fileA, 'utf8')).toBe('v0\n');
  });

  test('OpenRouterAdapter injects drained steer notes at tool boundary without mutating static system prefix', async () => {
    const requestBodies: Array<{ messages: Array<{ role: string; content: unknown }> }> = [];
    let callCount = 0;

    const sseResponse = (chunks: string[]) => ({
      ok: true,
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          const enc = new TextEncoder();
          for (const c of chunks) controller.enqueue(enc.encode(c));
          controller.close();
        },
      }),
    });

    const adapter = createOpenRouterAdapter({
      model: 'openai/gpt-4.1-mini',
      apiKey: () => 'sk-or-test',
      fetchImpl: async (_url, init) => {
        callCount += 1;
        requestBodies.push(
          JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content: unknown }> },
        );
        if (callCount === 1) {
          return sseResponse([
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_1',
                        function: { name: 'render_diagram', arguments: '{"title":"Flow"}' },
                      },
                    ],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
            })}\n\n`,
            'data: [DONE]\n\n',
          ]);
        }
        return sseResponse([
          `data: ${JSON.stringify({
            choices: [{ delta: { content: 'Steered answer.' }, finish_reason: 'stop' }],
          })}\n\n`,
          'data: [DONE]\n\n',
        ]);
      },
    });

    let steerDrained = false;
    const events: string[] = [];
    for await (const ev of adapter.start(
      { turnId: 'turn-steer-1', prompt: 'Draw flow', seed: 1 },
      {
        mode: 'build',
        instructions: 'STATIC_SYSTEM_PREFIX',
        genUiTools: [
          {
            type: 'function',
            function: {
              name: 'render_diagram',
              parameters: { type: 'object', properties: { title: { type: 'string' } } },
            },
          },
        ],
        executeSemanticTool: async () => ({ rendered: true }),
        drainSteerNotes: () => {
          if (steerDrained) return null;
          steerDrained = true;
          return '[Mid-stream steer 1]: Use horizontal layout';
        },
      },
    )) {
      if (ev.kind === 'text') events.push(ev.text);
    }

    expect(events.join('')).toBe('Steered answer.');
    expect(requestBodies).toHaveLength(2);
    // Prompt cache: system prefix in messages[0] is identical across rounds.
    expect(requestBodies[1]?.messages[0]).toEqual(requestBodies[0]?.messages[0]);
    // Steer note injected right after the tool response message.
    const msgs = requestBodies[1]?.messages ?? [];
    const last = msgs[msgs.length - 1];
    expect(last).toEqual({
      role: 'user',
      content: '[Mid-stream steer 1]: Use horizontal layout',
    });
  });
});

describe('TurnCheckpointStore legacy .uraura/checkpoints read fallback', () => {
  test('rewinds a turn recorded only under the pre-rename .uraura/checkpoints', () => {
    const root = makeRoot('usagii-ckpt-legacy-');
    writeFileSync(join(root, 'a.ts'), 'v1\n', 'utf8');
    editInTurn(legacyStore(root), root, 'turn-old', 'a.ts', 'v2\n');
    editInTurn(legacyStore(root), root, 'turn-old', 'new.ts', 'created\n');
    expect(existsSync(join(root, '.usagii'))).toBe(false);

    const store = new TurnCheckpointStore();
    expect(store.hasTurnCheckpoint(THREAD, 'turn-old', root)).toBe(true);
    expect(store.listTurnCheckpoints(THREAD, root).map((m) => m.turnId)).toEqual(['turn-old']);

    const res = store.rewindTurn({ threadId: THREAD, turnId: 'turn-old', worktreeRoot: root });
    expect(res.rewound).toBe(true);
    expect(res.restoredFiles).toEqual(['a.ts']);
    expect(res.removedFiles).toEqual(['new.ts']);
    expect(readFileSync(join(root, 'a.ts'), 'utf8')).toBe('v1\n');
    expect(existsSync(join(root, 'new.ts'))).toBe(false);
    // Reads never create the new tree.
    expect(existsSync(join(root, '.usagii'))).toBe(false);
  });

  test('rewindFromTurn spans a mix of legacy and new turns; new writes go only to .usagii', async () => {
    const root = makeRoot('usagii-ckpt-legacy-');
    writeFileSync(join(root, 'a.ts'), 'v1\n', 'utf8');
    editInTurn(legacyStore(root), root, 'turn-1', 'a.ts', 'v2\n');
    const legacyBefore = listFilesRecursive(join(root, '.uraura'));
    await settle(5);

    const store = new TurnCheckpointStore();
    editInTurn(store, root, 'turn-2', 'a.ts', 'v3\n');
    editInTurn(store, root, 'turn-2', 'b.ts', 'b\n');

    expect(listFilesRecursive(join(root, '.uraura'))).toEqual(legacyBefore);
    expect(existsSync(join(root, '.usagii', 'checkpoints', 'turns', THREAD, 'turn-2.json'))).toBe(
      true,
    );
    expect(store.listTurnCheckpoints(THREAD, root).map((m) => m.turnId)).toEqual([
      'turn-1',
      'turn-2',
    ]);

    // Rewinding the newer turn alone restores its own pre-edit bytes (v2) from .usagii.
    const fromNew = store.rewindFromTurn({
      threadId: THREAD,
      turnId: 'turn-2',
      worktreeRoot: root,
    });
    expect(fromNew.turnsIncluded).toBe(1);
    expect(fromNew.rewound).toBe(true);
    expect(readFileSync(join(root, 'a.ts'), 'utf8')).toBe('v2\n');
    expect(existsSync(join(root, 'b.ts'))).toBe(false);

    // Re-apply turn 2, then rewind from the legacy turn: earliest snapshot (legacy blob) wins.
    writeFileSync(join(root, 'a.ts'), 'v3\n', 'utf8');
    writeFileSync(join(root, 'b.ts'), 'b\n', 'utf8');
    const fromOld = store.rewindFromTurn({
      threadId: THREAD,
      turnId: 'turn-1',
      worktreeRoot: root,
    });
    expect(fromOld.turnsIncluded).toBe(2);
    expect(fromOld.rewound).toBe(true);
    expect(fromOld.skippedFiles).toEqual([]);
    expect([...fromOld.restoredFiles].sort()).toEqual(['a.ts']);
    expect(fromOld.removedFiles).toEqual(['b.ts']);
    expect(readFileSync(join(root, 'a.ts'), 'utf8')).toBe('v1\n');
    expect(existsSync(join(root, 'b.ts'))).toBe(false);
  });

  test('a turn present in both trees is read from .usagii', () => {
    const root = makeRoot('usagii-ckpt-legacy-');
    writeFileSync(join(root, 'a.ts'), 'legacy-pre\n', 'utf8');
    editInTurn(legacyStore(root), root, 'turn-1', 'a.ts', 'x\n');
    writeFileSync(join(root, 'a.ts'), 'current-pre\n', 'utf8');
    editInTurn(
      new TurnCheckpointStore({ storageDir: join(root, '.usagii', 'checkpoints') }),
      root,
      'turn-1',
      'a.ts',
      'y\n',
    );

    const store = new TurnCheckpointStore();
    expect(store.listTurnCheckpoints(THREAD, root)).toHaveLength(1);
    store.rewindTurn({ threadId: THREAD, turnId: 'turn-1', worktreeRoot: root });
    expect(readFileSync(join(root, 'a.ts'), 'utf8')).toBe('current-pre\n');
  });

  test('continuing a legacy turn writes the merged manifest to .usagii and still restores legacy blobs', () => {
    const root = makeRoot('usagii-ckpt-legacy-');
    writeFileSync(join(root, 'a.ts'), 'a1\n', 'utf8');
    writeFileSync(join(root, 'b.ts'), 'b1\n', 'utf8');
    editInTurn(legacyStore(root), root, 'turn-1', 'a.ts', 'a2\n');

    const store = new TurnCheckpointStore();
    // First-touch is preserved across the location change: a.ts keeps its legacy snapshot.
    editInTurn(store, root, 'turn-1', 'a.ts', 'a3\n');
    editInTurn(store, root, 'turn-1', 'b.ts', 'b2\n');
    const merged = JSON.parse(
      readFileSync(join(root, '.usagii', 'checkpoints', 'turns', THREAD, 'turn-1.json'), 'utf8'),
    ) as { files: Record<string, unknown> };
    expect(Object.keys(merged.files).sort()).toEqual(['a.ts', 'b.ts']);

    const res = store.rewindTurn({ threadId: THREAD, turnId: 'turn-1', worktreeRoot: root });
    expect(res.rewound).toBe(true);
    expect(readFileSync(join(root, 'a.ts'), 'utf8')).toBe('a1\n');
    expect(readFileSync(join(root, 'b.ts'), 'utf8')).toBe('b1\n');
  });

  test('an explicit storageDir has no legacy fallback', () => {
    const root = makeRoot('usagii-ckpt-legacy-');
    writeFileSync(join(root, 'a.ts'), 'v1\n', 'utf8');
    editInTurn(legacyStore(root), root, 'turn-old', 'a.ts', 'v2\n');

    const store = new TurnCheckpointStore({ storageDir: join(root, 'custom') });
    expect(store.hasTurnCheckpoint(THREAD, 'turn-old', root)).toBe(false);
    expect(store.listTurnCheckpoints(THREAD, root)).toEqual([]);
    expect(
      store.rewindTurn({ threadId: THREAD, turnId: 'turn-old', worktreeRoot: root }).rewound,
    ).toBe(false);
    expect(readFileSync(join(root, 'a.ts'), 'utf8')).toBe('v2\n');
  });
});

describe('legacy rewind write-ahead pending paths', () => {
  test('an interrupted path the user edited since resets the attempt without writing', () => {
    const root = makeRoot('usagii-ckpt-pending-');
    const store = new TurnCheckpointStore();
    writeFileSync(join(root, 'a.txt'), 'v1\n', 'utf8');
    editInTurn(store, root, 't1', 'a.txt', 'v2\n');
    interruptedAttempt(store, root, ['a.txt']);
    writeFileSync(join(root, 'a.txt'), 'user edit\n', 'utf8');

    const res = store.rewindFromTurn({
      threadId: THREAD,
      turnId: 't1',
      worktreeRoot: root,
      scope: 'code',
    });
    expect(res.rewound).toBe(false);
    expect(res.skippedReasons?._).toBe('rewind_attempt_reset');
    expect(res.skippedFiles).toEqual(['a.txt']);
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('user edit\n');

    // The attempt is gone: the next request runs fresh.
    const fresh = store.rewindFromTurn({
      threadId: THREAD,
      turnId: 't1',
      worktreeRoot: root,
      scope: 'code',
    });
    expect(fresh.rewound).toBe(true);
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('v1\n');
  });

  test('a reset lists the paths the attempt already restored, which lose their retry protection', () => {
    const root = makeRoot('usagii-ckpt-pending-');
    const store = new TurnCheckpointStore();
    writeFileSync(join(root, 'a.txt'), 'v1\n', 'utf8');
    writeFileSync(join(root, 'b.txt'), 'b1\n', 'utf8');
    editInTurn(store, root, 't1', 'a.txt', 'v2\n');
    editInTurn(store, root, 't1', 'b.txt', 'b2\n');
    writeFileSync(join(root, 'b.txt'), 'b1\n', 'utf8');
    interruptedAttempt(store, root, ['a.txt'], ['b.txt']);
    writeFileSync(join(root, 'a.txt'), 'user edit\n', 'utf8');

    const res = store.rewindFromTurn({
      threadId: THREAD,
      turnId: 't1',
      worktreeRoot: root,
      scope: 'code',
    });
    expect(res.skippedReasons?._).toBe('rewind_attempt_reset');
    expect(res.skippedFiles).toEqual(['a.txt', 'b.txt']);
  });

  test('a range-change reset reports pending paths too (PR #49 round 3, R5)', () => {
    const root = makeRoot('usagii-ckpt-pending-');
    const store = new TurnCheckpointStore();
    writeFileSync(join(root, 'a.txt'), 'v1\n', 'utf8');
    writeFileSync(join(root, 'b.txt'), 'b1\n', 'utf8');
    editInTurn(store, root, 't1', 'a.txt', 'v2\n');
    editInTurn(store, root, 't1', 'b.txt', 'b2\n');
    interruptedAttempt(store, root, ['b.txt'], ['a.txt']);
    // The checkpoint range gained a turn since the attempt started.
    editInTurn(store, root, 't2', 'c.txt', 'c\n');
    const res = store.rewindFromTurn({
      threadId: THREAD,
      turnId: 't1',
      worktreeRoot: root,
      scope: 'code',
    });
    expect(res.skippedReasons?._).toBe('rewind_attempt_reset');
    expect(res.skippedFiles).toEqual(['a.txt', 'b.txt']);
  });

  test('an open attempt whose only target manifest became unreadable is retired (outside-diff)', () => {
    const root = makeRoot('usagii-ckpt-pending-');
    const store = new TurnCheckpointStore();
    writeFileSync(join(root, 'a.txt'), 'v1\n', 'utf8');
    editInTurn(store, root, 't1', 'a.txt', 'v2\n');
    interruptedAttempt(store, root, ['a.txt']);
    const manifestFile = store['findManifestFile'](root, THREAD, 't1') as string;
    writeFileSync(manifestFile, '{not json', 'utf8');
    const res = store.rewindFromTurn({
      threadId: THREAD,
      turnId: 't1',
      worktreeRoot: root,
      scope: 'code',
    });
    expect(res.rewound).toBe(false);
    expect(res.skippedReasons?._).toBe('rewind_attempt_reset');
    expect(res.skippedFiles).toEqual(['a.txt']);
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('v2\n');
    expect(store['loadRewindAttempt'](root, THREAD)).toBeNull();
    // Without an attempt the missing target is the plain no-checkpoint result.
    const again = store.rewindFromTurn({
      threadId: THREAD,
      turnId: 't1',
      worktreeRoot: root,
      scope: 'code',
    });
    expect(again).toMatchObject({ rewound: false, turnsIncluded: 0 });
    expect(again.skippedReasons).toBeUndefined();
  });

  test('a reset whose journal cleanup fails still reports the reset and its paths (header gone)', () => {
    const root = makeRoot('usagii-ckpt-pending-');
    const store = new TurnCheckpointStore();
    writeFileSync(join(root, 'a.txt'), 'v1\n', 'utf8');
    writeFileSync(join(root, 'b.txt'), 'b1\n', 'utf8');
    editInTurn(store, root, 't1', 'a.txt', 'v2\n');
    editInTurn(store, root, 't1', 'b.txt', 'b2\n');
    writeFileSync(join(root, 'b.txt'), 'b1\n', 'utf8');
    interruptedAttempt(store, root, ['a.txt'], ['b.txt']);
    writeFileSync(join(root, 'a.txt'), 'user edit\n', 'utf8');
    // Only the journal unlink fails (the header unlink succeeds).
    let journalFails = true;
    const removeJournal = store['removeRewindJournal'].bind(store);
    store['removeRewindJournal'] = (r: string, t: string) => {
      if (journalFails) throw new Error('EBUSY');
      removeJournal(r, t);
    };

    const res = store.rewindFromTurn({
      threadId: THREAD,
      turnId: 't1',
      worktreeRoot: root,
      scope: 'code',
    });
    expect(res.skippedReasons?._).toBe('rewind_attempt_reset');
    expect(res.skippedFiles).toEqual(['a.txt', 'b.txt']);
    expect(store.hasOpenRewindAttempt(root, THREAD)).toBe(false);
    // A new attempt never publishes its header over the stale journal.
    expect(() =>
      store.rewindFromTurn({ threadId: THREAD, turnId: 't1', worktreeRoot: root, scope: 'code' }),
    ).toThrow();
    expect(store.hasOpenRewindAttempt(root, THREAD)).toBe(false);
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('user edit\n');
    journalFails = false;
    expect(
      store.rewindFromTurn({ threadId: THREAD, turnId: 't1', worktreeRoot: root, scope: 'code' })
        .rewound,
    ).toBe(true);
  });

  test('an interrupted path already at its snapshot counts as done and the rest continues', () => {
    const root = makeRoot('usagii-ckpt-pending-');
    const store = new TurnCheckpointStore();
    writeFileSync(join(root, 'a.txt'), 'v1\n', 'utf8');
    writeFileSync(join(root, 'b.txt'), 'b1\n', 'utf8');
    editInTurn(store, root, 't1', 'a.txt', 'v2\n');
    editInTurn(store, root, 't1', 'b.txt', 'b2\n');
    // The restore of a.txt landed, then the engine stopped before recording it.
    writeFileSync(join(root, 'a.txt'), 'v1\n', 'utf8');
    interruptedAttempt(store, root, ['a.txt']);

    const res = store.rewindFromTurn({
      threadId: THREAD,
      turnId: 't1',
      worktreeRoot: root,
      scope: 'code',
    });
    expect(res.rewound).toBe(true);
    expect(res.restoredFiles).toEqual(['b.txt']);
    expect(readFileSync(join(root, 'b.txt'), 'utf8')).toBe('b1\n');
  });

  test('a removed-file snapshot is verified by absence', () => {
    const root = makeRoot('usagii-ckpt-pending-');
    const store = new TurnCheckpointStore();
    editInTurn(store, root, 't1', 'new.txt', 'created\n');
    interruptedAttempt(store, root, ['new.txt']);
    // Re-created by the user after the interrupted removal: outcome unverifiable.
    const res = store.rewindFromTurn({
      threadId: THREAD,
      turnId: 't1',
      worktreeRoot: root,
      scope: 'code',
    });
    expect(res.skippedReasons?._).toBe('rewind_attempt_reset');
    expect(readFileSync(join(root, 'new.txt'), 'utf8')).toBe('created\n');
  });
});

describe('round 11: write-ahead journal produced by the restore loop', () => {
  type Attempt = { completedPaths: string[]; pendingPaths?: string[] };
  const journal = (store: TurnCheckpointStore, root: string): Attempt | null => {
    const loaded = store['loadRewindAttempt'](root, THREAD);
    return loaded && loaded !== 'unreadable' ? loaded : null;
  };

  test('a failed pending save prevents the restore', () => {
    const root = makeRoot('usagii-ckpt-pending-');
    const store = new TurnCheckpointStore();
    writeFileSync(join(root, 'a.txt'), 'v1\n', 'utf8');
    editInTurn(store, root, 't1', 'a.txt', 'v2\n');
    const append = store['appendRewindStep'].bind(store);
    store['appendRewindStep'] = (
      r: string,
      tid: string,
      op: 'pending' | 'done' | 'clear_pending',
      relPath: string,
      attemptId?: string,
    ) => {
      if (op === 'pending') throw new Error('disk full');
      append(r, tid, op, relPath, attemptId);
    };
    expect(() =>
      store.rewindFromTurn({ threadId: THREAD, turnId: 't1', worktreeRoot: root, scope: 'code' }),
    ).toThrow('disk full');
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('v2\n');
  });

  test('a failed completion save after a real restore leaves the path pending', () => {
    const root = makeRoot('usagii-ckpt-pending-');
    const store = new TurnCheckpointStore();
    writeFileSync(join(root, 'a.txt'), 'v1\n', 'utf8');
    editInTurn(store, root, 't1', 'a.txt', 'v2\n');
    const append = store['appendRewindStep'].bind(store);
    store['appendRewindStep'] = (
      r: string,
      tid: string,
      op: 'pending' | 'done' | 'clear_pending',
      relPath: string,
      attemptId?: string,
    ) => {
      if (op === 'done') throw new Error('disk full');
      append(r, tid, op, relPath, attemptId);
    };
    expect(() =>
      store.rewindFromTurn({ threadId: THREAD, turnId: 't1', worktreeRoot: root, scope: 'code' }),
    ).toThrow('disk full');
    // The file was restored, and the journal still records it as pending (outcome unrecorded).
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('v1\n');
    expect(journal(store, root)).toMatchObject({ completedPaths: [], pendingPaths: ['a.txt'] });

    // The retry verifies it at its snapshot and finishes.
    const retry = new TurnCheckpointStore().rewindFromTurn({
      threadId: THREAD,
      turnId: 't1',
      worktreeRoot: root,
      scope: 'code',
    });
    expect(retry.rewound).toBe(true);
    expect(journal(store, root)).toBeNull();
  });

  test('a reset reports the paths the cleared attempt already restored too', () => {
    const root = makeRoot('usagii-ckpt-pending-');
    const store = new TurnCheckpointStore();
    writeFileSync(join(root, 'a.txt'), 'v1\n', 'utf8');
    writeFileSync(join(root, 'b.txt'), 'b1\n', 'utf8');
    editInTurn(store, root, 't1', 'a.txt', 'v2\n');
    editInTurn(store, root, 't1', 'b.txt', 'b2\n');
    store['saveRewindAttempt'](root, {
      threadId: THREAD,
      targetTurnId: 't1',
      completedPaths: ['a.txt'],
      startedAt: 1,
      turnIds: ['t1'],
      pendingPaths: ['b.txt'],
    });
    const res = store.rewindFromTurn({
      threadId: THREAD,
      turnId: 't1',
      worktreeRoot: root,
      scope: 'code',
    });
    expect(res.skippedReasons?._).toBe('rewind_attempt_reset');
    expect(res.skippedFiles).toEqual(['a.txt', 'b.txt']);
  });

  test('a pending path that is now a link to a file with the saved digest is not at its snapshot', () => {
    const root = makeRoot('usagii-ckpt-pending-');
    const store = new TurnCheckpointStore();
    writeFileSync(join(root, 'a.txt'), 'v1\n', 'utf8');
    editInTurn(store, root, 't1', 'a.txt', 'v2\n');
    writeFileSync(join(root, 'copy.txt'), 'v1\n', 'utf8');
    rmSync(join(root, 'a.txt'));
    try {
      symlinkSync(join(root, 'copy.txt'), join(root, 'a.txt'));
    } catch {
      // File symlinks need a privilege on Windows without Developer Mode: nothing to check.
      return;
    }
    interruptedAttempt(store, root, ['a.txt']);
    const res = store.rewindFromTurn({
      threadId: THREAD,
      turnId: 't1',
      worktreeRoot: root,
      scope: 'code',
    });
    expect(res.skippedReasons?._).toBe('rewind_attempt_reset');
    expect(lstatSync(join(root, 'a.txt')).isSymbolicLink()).toBe(true);
  });

  test('isAtSnapshot judges the recorded entry, not a final-entry link target', () => {
    const root = makeRoot('usagii-ckpt-pending-');
    const store = new TurnCheckpointStore();
    writeFileSync(join(root, 'a.txt'), 'v1\n', 'utf8');
    editInTurn(store, root, 't1', 'a.txt', 'v2\n');
    const snap = store.listTurnCheckpoints(THREAD, root)[0]?.files['a.txt'];
    if (!snap) throw new Error('expected a snapshot');
    writeFileSync(join(root, 'a.txt'), 'v1\n', 'utf8');
    expect(store.isAtSnapshot(root, snap)).toBe(true);
    rmSync(join(root, 'a.txt'));
    mkdirSync(join(root, 'a.txt'));
    expect(store.isAtSnapshot(root, snap)).toBe(false);
  });

  test('discardPreEdit removes exactly the capture-time key', () => {
    const root = makeRoot('usagii-ckpt-pending-');
    const store = new TurnCheckpointStore();
    writeFileSync(join(root, 'a.txt'), 'a\n', 'utf8');
    writeFileSync(join(root, 'b.txt'), 'b\n', 'utf8');
    const a = store.capturePreEditDetailed({
      threadId: THREAD,
      turnId: 't1',
      worktreeRoot: root,
      filePath: join(root, 'a.txt'),
    });
    store.capturePreEdit({
      threadId: THREAD,
      turnId: 't1',
      worktreeRoot: root,
      filePath: join(root, 'b.txt'),
    });
    expect(a.created).toBe(true);
    expect(
      store.discardPreEdit({
        threadId: THREAD,
        turnId: 't1',
        worktreeRoot: root,
        relativePath: a.snapshot.relativePath,
      }),
    ).toBe(true);
    expect(Object.keys(store.listTurnCheckpoints(THREAD, root)[0]?.files ?? {})).toEqual(['b.txt']);
  });
});

test.skipIf(process.platform === 'win32')(
  'preserves literal backslashes in POSIX snapshot keys instead of rewriting them as directories',
  () => {
    const root = makeRoot('usagii-ckpt-pending-');
    const store = new TurnCheckpointStore();
    const name = 'dir\\notes.txt ';
    const file = join(root, name);
    writeFileSync(file, 'v1\n', 'utf8');
    const captured = store.capturePreEditDetailed({
      threadId: THREAD,
      turnId: 't1',
      worktreeRoot: root,
      filePath: file,
    });
    expect(captured.snapshot.relativePath).toBe(name);
    writeFileSync(file, 'v2\n', 'utf8');
    const res = store.rewindTurn({ threadId: THREAD, turnId: 't1', worktreeRoot: root });
    expect(res.rewound).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe('v1\n');
  },
);

describe('an open rewind attempt that cannot be checked', () => {
  const failingStat = (code: string) => () => {
    throw Object.assign(new Error(code), { code });
  };

  test('counts as open, so a delete waits instead of hiding it', () => {
    // existsSync reports a path it may not read as absent; a permission or I/O failure is unknown.
    for (const code of ['EACCES', 'EPERM', 'EIO']) {
      expect(pathPresentOrUnknown('/x/rewinds/t.json', failingStat(code))).toBe(true);
    }
    expect(pathPresentOrUnknown('/x/rewinds/t.json', () => ({}))).toBe(true);
  });

  test('a missing path, parent or share still counts as no attempt', () => {
    for (const code of ['ENOENT', 'ENOTDIR', 'UNKNOWN']) {
      expect(pathPresentOrUnknown('/x/rewinds/t.json', failingStat(code))).toBe(false);
    }
    const store = new TurnCheckpointStore();
    expect(store.hasOpenRewindAttempt(makeRoot('usagii-ckpt-pending-'), THREAD)).toBe(false);
  });

  test('a check that throws outright counts as open', () => {
    const store = new TurnCheckpointStore();
    const { folders } = store as unknown as { folders: CheckpointFolders };
    folders.attempt = () => {
      throw new Error('unreadable');
    };
    expect(store.hasOpenRewindAttempt(makeRoot('usagii-ckpt-pending-'), THREAD)).toBe(true);
  });
});

describe('legacy rewind progress persistence, symlinks, and orphan journals', () => {
  test('progress survives a restart, binds the target, and skips finished paths', () => {
    const root = makeRoot('usagii-ckpt-pending-');
    const a = join(root, 'a.txt');
    const d = join(root, 'd.txt');
    writeFileSync(a, 'a0');
    const store = new TurnCheckpointStore();
    store.capturePreEdit({ threadId: THREAD, turnId: 't1', worktreeRoot: root, filePath: a });
    store.capturePreEdit({ threadId: THREAD, turnId: 't1', worktreeRoot: root, filePath: d });
    store.capturePreEdit({ threadId: THREAD, turnId: 't2', worktreeRoot: root, filePath: a });
    writeFileSync(a, 'a1');
    mkdirSync(d);
    const first = store.rewindFromTurn({ threadId: THREAD, turnId: 't1', worktreeRoot: root });
    expect(first.rewound).toBe(false);
    expect(readFileSync(a, 'utf8')).toBe('a0');

    writeFileSync(a, 'a-user');
    rmSync(d, { recursive: true });
    const restarted = new TurnCheckpointStore();
    const other = restarted.rewindFromTurn({ threadId: THREAD, turnId: 't2', worktreeRoot: root });
    expect(other.rewound).toBe(false);
    expect(other.skippedReasons?._).toBe('rewind_attempt_reset');
    expect(other.skippedFiles).toEqual(['a.txt']);
    expect(readFileSync(a, 'utf8')).toBe('a-user');

    // Attempt was reset: the next rewind runs fresh and restores from t2.
    const fresh = restarted.rewindFromTurn({ threadId: THREAD, turnId: 't2', worktreeRoot: root });
    expect(fresh.rewound).toBe(true);
    expect(readFileSync(a, 'utf8')).toBe('a0');
  });

  test('a retry over the same range skips finished paths; a range that gained a turn resets', async () => {
    const root = makeRoot('usagii-ckpt-pending-');
    const a = join(root, 'a.txt');
    const d = join(root, 'd.txt');
    writeFileSync(a, 'a0');
    const store = new TurnCheckpointStore();
    store.capturePreEdit({ threadId: THREAD, turnId: 't1', worktreeRoot: root, filePath: a });
    store.capturePreEdit({ threadId: THREAD, turnId: 't1', worktreeRoot: root, filePath: d });
    writeFileSync(a, 'a1');
    mkdirSync(d);
    const first = store.rewindFromTurn({ threadId: THREAD, turnId: 't1', worktreeRoot: root });
    expect(first.rewound).toBe(false);
    expect(readFileSync(a, 'utf8')).toBe('a0');

    // Same range: the finished path is skipped (never rewritten), the obstructed one still fails.
    writeFileSync(a, 'a-user');
    const same = store.rewindFromTurn({ threadId: THREAD, turnId: 't1', worktreeRoot: root });
    expect(same.rewound).toBe(false);
    expect(same.skippedReasons?._).toBeUndefined();
    expect(readFileSync(a, 'utf8')).toBe('a-user');

    // A later turn edits the finished path: the range changed, so the attempt resets unwritten.
    // Manifests sort by creation time; keep t2 strictly later than t1.
    await settle(5);
    writeFileSync(a, 'a-before-t2');
    store.capturePreEdit({ threadId: THREAD, turnId: 't2', worktreeRoot: root, filePath: a });
    writeFileSync(a, 'a-t2');
    rmSync(d, { recursive: true });
    const grown = store.rewindFromTurn({ threadId: THREAD, turnId: 't1', worktreeRoot: root });
    expect(grown.rewound).toBe(false);
    expect(grown.skippedReasons?._).toBe('rewind_attempt_reset');
    expect(readFileSync(a, 'utf8')).toBe('a-t2');

    // The fresh attempt undoes t2's edit too.
    const fresh = store.rewindFromTurn({ threadId: THREAD, turnId: 't1', worktreeRoot: root });
    expect(fresh.rewound).toBe(true);
    expect(readFileSync(a, 'utf8')).toBe('a0');
  });

  test('TurnCheckpointStore refuses final-entry symlink on legacy restore and does not delete target', () => {
    if (process.platform === 'win32') return;
    const root = makeRoot('usagii-ckpt-pending-');
    const store = new TurnCheckpointStore();
    const notes = join(root, 'notes.txt');
    const draft = join(root, 'draft.txt');
    writeFileSync(notes, 'important notes');
    store.capturePreEdit({
      threadId: 'th-1',
      turnId: 'turn-1',
      worktreeRoot: root,
      filePath: draft,
    });
    symlinkSync(notes, draft);
    const res = store.rewindFromTurn({
      threadId: 'th-1',
      turnId: 'turn-1',
      worktreeRoot: root,
    });
    expect(res.rewound).toBe(false);
    expect(res.skippedFiles).toContain('draft.txt');
    expect(existsSync(notes)).toBe(true);
    expect(readFileSync(notes, 'utf8')).toBe('important notes');
    expect(store.hasOpenRewindAttempt(root, 'th-1')).toBe(true);
  });

  test('TurnCheckpointStore clears orphan .jsonl journals before starting a new rewind attempt', () => {
    const root = makeRoot('usagii-ckpt-pending-');
    const store = new TurnCheckpointStore();
    const target = join(root, 'a.txt');
    writeFileSync(target, 'v1\n', 'utf8');
    store.capturePreEdit({
      threadId: 'th-orphan',
      turnId: 't1',
      worktreeRoot: root,
      filePath: target,
    });
    writeFileSync(target, 'v2\n', 'utf8');
    // Plant an orphan `.jsonl` with no `.json` header marking `a.txt` already done.
    const rewindsDir = join(root, '.usagii', 'checkpoints', 'rewinds');
    mkdirSync(rewindsDir, { recursive: true });
    writeFileSync(
      join(rewindsDir, 'th-orphan.jsonl'),
      `${JSON.stringify({ attemptId: 'old-attempt', op: 'done', path: 'a.txt' })}\n`,
      'utf8',
    );
    const res = store.rewindFromTurn({ threadId: 'th-orphan', turnId: 't1', worktreeRoot: root });
    expect(res.rewound).toBe(true);
    expect(res.restoredFiles).toContain('a.txt');
    expect(readFileSync(target, 'utf8')).toBe('v1\n');
  });
});
