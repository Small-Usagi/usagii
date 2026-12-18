import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DEFAULT_SUBAGENT_PROFILES, type SubagentProfile } from '@usagii/shared';
import { ApprovalPolicyEngine } from '../src/acp/approvals';
import { HarnessRegistry } from '../src/acp/registry';
import type { WritePreparation } from '../src/acp/worktree-broker';
import type { AcpApprovedPermissionCall } from '../src/adapters/acp/acp-adapter';
import { DiskBlobStore } from '../src/blobs/disk-store';
import type { TurnCheckpointStore } from '../src/checkpoints/turn-checkpoint-store';
import {
  type AsyncCheckpointStore,
  asAsyncCheckpointStore,
  type CheckpointRecord,
  type CheckpointStore,
  createCheckpointStore,
} from '../src/db/checkpoint-store';
import { runMigrations } from '../src/db/migrations';
import { MIGRATIONS } from '../src/db/migrations/index';
import type { SqliteWorkerClient } from '../src/db/worker-client';
import { CheckpointManager, type CheckpointRewindResult } from '../src/git/checkpoint-manager';
import type { GitExecFn } from '../src/git/service';
import type { GitRoute } from '../src/git/which-git';
import { canonicalWorktreeKey } from '../src/git/worktree-key';
import type { TurnQueue } from '../src/orchestrator/turn-queue';
import { DurableChatService, subagentProfileRunsHookCommands } from '../src/turns/durable-chat';

describe('DurableChatService rewind without a known worktree root', () => {
  function makeChat(): DurableChatService {
    // Construct with no `defaultWorktreeRoot`. The rewind wrappers never touch the
    // worker or blob store, so lean stubs keep this test free of real SQLite I/O.
    return new DurableChatService({
      worker: {} as SqliteWorkerClient,
      blobStore: {} as DiskBlobStore,
      principalId: 'principal-rewind',
      profileId: 'profile-rewind',
    });
  }

  test('hasTurnCheckpoint returns false without consulting the checkpoint store', () => {
    const chat = makeChat();
    const store = chat.getCheckpointStore();
    (store as unknown as { hasTurnCheckpoint: () => boolean }).hasTurnCheckpoint = () => {
      throw new Error('store must not be consulted without a worktree root');
    };
    expect(chat.hasTurnCheckpoint('thread-1', 'turn-1')).toBe(false);
  });

  test('rewindTurn returns a no-op result without consulting the checkpoint store', () => {
    const chat = makeChat();
    const store = chat.getCheckpointStore();
    (store as unknown as { rewindTurn: () => unknown }).rewindTurn = () => {
      throw new Error('store must not be consulted without a worktree root');
    };
    expect(chat.rewindTurn({ threadId: 'thread-1', turnId: 'turn-1' })).toEqual({
      rewound: false,
      restoredFiles: [],
      removedFiles: [],
    });
  });

  test('rewindFromTurn returns a no-op result carrying the resolved scope', () => {
    const chat = makeChat();
    const store = chat.getCheckpointStore();
    (store as unknown as { rewindFromTurn: () => unknown }).rewindFromTurn = () => {
      throw new Error('store must not be consulted without a worktree root');
    };
    expect(chat.rewindFromTurn({ threadId: 'thread-1', turnId: 'turn-1' })).toEqual({
      rewound: false,
      restoredFiles: [],
      removedFiles: [],
      scope: 'both',
      turnsIncluded: 0,
    });
    expect(chat.rewindFromTurn({ threadId: 'thread-1', turnId: 'turn-1', scope: 'code' })).toEqual({
      rewound: false,
      restoredFiles: [],
      removedFiles: [],
      scope: 'code',
      turnsIncluded: 0,
    });
  });
});

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  const res = Bun.spawnSync(['git', '-C', cwd, ...args], { stdout: 'pipe', stderr: 'pipe' });
  if (res.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${res.stderr.toString()}`);
  return res.stdout.toString();
}

function makeRepo(files: Record<string, string>): string {
  const repo = tempDir('usagii-r4-repo-');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.invalid');
  git(repo, 'config', 'user.name', 'test');
  git(repo, 'config', 'core.autocrlf', 'false');
  for (const [name, body] of Object.entries(files)) writeFileSync(join(repo, name), body);
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'init');
  return repo;
}

const nativeExec: GitExecFn = async (argv, options = {}) => {
  const proc = Bun.spawn([...argv], {
    stdin: options.stdin !== undefined ? new TextEncoder().encode(options.stdin) : 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, ...options.env },
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stdout, stderr };
};
const nativeRoute = (root: string): GitRoute => ({ env: 'windows', command: ['git', '-C', root] });

function freshStore(): CheckpointStore {
  const db = new Database(':memory:', { strict: true });
  db.run('PRAGMA foreign_keys = ON');
  runMigrations(db, MIGRATIONS);
  return createCheckpointStore(db);
}

function managerOverAsync(store: AsyncCheckpointStore): CheckpointManager {
  return new CheckpointManager({
    store,
    execGit: nativeExec,
    resolveRoute: nativeRoute,
    log: () => undefined,
  });
}

function managerOver(store: CheckpointStore): CheckpointManager {
  return managerOverAsync(asAsyncCheckpointStore(store));
}

const THREAD = '11111111-1111-4111-8111-111111111111';
const THREAD_B = '33333333-3333-4333-8333-333333333333';
const T1 = '22222222-2222-4222-8222-222222222221';
const T2 = '22222222-2222-4222-8222-222222222222';
const T3 = '22222222-2222-4222-8222-222222222223';

interface Priv {
  checkpointManager: CheckpointManager;
  checkpointStore: TurnCheckpointStore;
  activeTurns: Map<string, { worktreeRootKey?: string }>;
  rewindingRoots: Set<string>;
  rewindingThreads: Set<string>;
  rebindingThreads: Set<string>;
  worktreeHolds: Map<number, unknown>;
  deferredQueueThreads: Set<string>;
  turnQueue: TurnQueue;
  buildCheckpointHooks(input: { threadId: string; turnId: string; worktreeRoot: string }): {
    onBeforeWrite(path: string): Promise<WritePreparation>;
    onBeforeTerminal(cmd: string): Promise<WritePreparation | undefined>;
    onBeforeApprovedPermission(call: AcpApprovedPermissionCall): Promise<void>;
    onApprovedPermissionReleased(call: AcpApprovedPermissionCall): void;
    onApprovedPermissionCancelled(call: AcpApprovedPermissionCall): Promise<void>;
  };
  admitTurnLaunch(threadId: string, root: string | undefined): () => void;
  acquireWorktreeHold(hold: { kind: string; key?: string; settled?: Promise<void> }): () => void;
  beginRewind(threadId: string): void;
  dispatchNextQueuedTurn(threadId: string): void;
  launchTurnExecution(input: Record<string, unknown>): void;
  planLegacyFallback(input: Record<string, unknown>): Promise<unknown>;
  runSubagentForParent(
    parent: unknown,
    input: unknown,
  ): Promise<{ status: string; errorCode?: string }>;
}

function stubWorker(
  opts: {
    bindingRoot?: string;
    binding?: () => Promise<unknown>;
    turn?: (method: string, input: unknown) => Promise<unknown>;
  } = {},
): SqliteWorkerClient {
  return {
    acpOp: async (method: string) => {
      if (method !== 'getThreadWorktree') return null;
      if (opts.binding) return opts.binding();
      return opts.bindingRoot
        ? { threadId: THREAD, rootPath: opts.bindingRoot, distro: null }
        : null;
    },
    threadOp: async () => null,
    contextOp: async () => null,
    providerOp: async () => [],
    turn: opts.turn ?? (async () => null),
  } as unknown as SqliteWorkerClient;
}

function makeRewindChat(
  root: string,
  extra: Partial<ConstructorParameters<typeof DurableChatService>[0]> = {},
): { chat: DurableChatService; priv: Priv } {
  const chat = new DurableChatService({
    worker: stubWorker(),
    blobStore: new DiskBlobStore(join(root, '.blobs')),
    principalId: 'p',
    profileId: 'prof',
    defaultWorktreeRoot: root,
    ...extra,
  });
  return { chat, priv: chat as unknown as Priv };
}

const editCall = (callId: string, paths?: string[]): AcpApprovedPermissionCall => ({
  callId,
  name: 'edit:file',
  title: 'Edit file',
  kind: 'edit',
  turnId: T1,
  ...(paths ? { paths } : {}),
});

describe('DurableChatService checkpoint hooks & provisional snapshots', () => {
  function hooksWithUncapturedShadow(root: string) {
    const record = { checkpointId: 'cp-1', kind: 'blobs' } as unknown as CheckpointRecord;
    const manager = {
      ensureCheckpoint: async () => record,
      capturePreEditDetailed: async () => ({ record, captured: false }),
      discardIfUnreleased: async () => true,
      markReleased: () => undefined,
    } as unknown as CheckpointManager;
    const { chat, priv } = makeRewindChat(root, { checkpointManager: manager });
    return {
      chat,
      hooks: priv.buildCheckpointHooks({ threadId: THREAD, turnId: T1, worktreeRoot: root }),
    };
  }

  test('#1 brokered writes fall back to the legacy store when the shadow checkpoint did not capture the file; terminals release; native permissions ensure → release/discard', async () => {
    const root = tempDir('usagii-hooks-');
    writeFileSync(join(root, 'a.txt'), 'a0');
    const calls: string[] = [];
    const record = { checkpointId: 'cp-1', kind: 'blobs' } as unknown as CheckpointRecord;
    const manager = {
      ensureCheckpoint: async (i: { release?: boolean }) => {
        calls.push(`ensure:${i.release === true}`);
        return record;
      },
      capturePreEditDetailed: async (i: { release?: boolean }) => {
        calls.push(`capture:${i.release === true}`);
        return { record, captured: false };
      },
      discardIfUnreleased: async () => {
        calls.push('discard');
        return true;
      },
      markReleased: () => {
        calls.push('release');
      },
    } as unknown as CheckpointManager;
    const { chat, priv } = makeRewindChat(root, { checkpointManager: manager });
    const hooks = priv.buildCheckpointHooks({ threadId: THREAD, turnId: T1, worktreeRoot: root });

    // Shadow row exists but the file was not captured -> legacy store saves it (before the
    // write); the capture stays provisional until the broker commits the write.
    const prep = await hooks.onBeforeWrite(join(root, 'a.txt'));
    expect(calls).toEqual(['capture:false']);
    expect(chat.getCheckpointStore().hasTurnCheckpoint(THREAD, T1, root)).toBe(true);
    prep.commit?.();
    expect(calls).toEqual(['capture:false', 'release']);

    calls.length = 0;
    const termPrep = await hooks.onBeforeTerminal('rm -rf build');
    expect(await hooks.onBeforeTerminal('git status')).toBeUndefined();
    expect(calls).toEqual(['ensure:false']);
    termPrep?.commit?.();
    expect(calls).toEqual(['ensure:false', 'release']);

    // Two concurrent native edits: cancelling one must not discard the other's baseline.
    calls.length = 0;
    const c1 = editCall('c1', [join(root, 'a.txt')]);
    const c2 = editCall('c2');
    await hooks.onBeforeApprovedPermission(c1);
    await hooks.onBeforeApprovedPermission(c2);
    expect(calls).toEqual(['ensure:false', 'capture:false', 'ensure:false']);
    calls.length = 0;
    await hooks.onApprovedPermissionCancelled(c1);
    expect(calls).toEqual([]);
    // The release is a synchronous commit: no new capture after the final cancellation check.
    hooks.onApprovedPermissionReleased(c2);
    expect(calls).toEqual(['release']);

    // A lone cancelled native request discards its unreleased checkpoint.
    calls.length = 0;
    const c3 = editCall('c3');
    await hooks.onBeforeApprovedPermission(c3);
    await hooks.onApprovedPermissionCancelled(c3);
    expect(calls).toEqual(['ensure:false', 'discard']);

    // Read-only native permissions never checkpoint.
    calls.length = 0;
    await hooks.onBeforeApprovedPermission({ ...editCall('c4'), kind: 'read', name: 'read:x' });
    expect(calls).toEqual([]);
  });

  test('#8 a native edit in a non-Git root is rewindable when its paths are known, and not offered as a rewind point otherwise', async () => {
    const root = tempDir('usagii-native-blobs-');
    const fileA = join(root, 'a.txt');
    writeFileSync(fileA, 'a0');
    const { chat, priv } = makeRewindChat(root);

    // Paths known: blob captured before approval, released on approval.
    const hooks = priv.buildCheckpointHooks({ threadId: THREAD, turnId: T1, worktreeRoot: root });
    const call = editCall('c1', [fileA]);
    await hooks.onBeforeApprovedPermission(call);
    hooks.onApprovedPermissionReleased(call);
    writeFileSync(fileA, 'a-native-edit');
    expect(await chat.listCheckpointTurnIds(THREAD)).toEqual([T1]);
    const rew = await chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 });
    expect(rew.rewound).toBe(true);
    expect(readFileSync(fileA, 'utf8')).toBe('a0');

    // Paths unknown: an empty `blobs` checkpoint is neither listed nor reported as rewound.
    const hooksB = priv.buildCheckpointHooks({
      threadId: THREAD_B,
      turnId: T2,
      worktreeRoot: root,
    });
    await hooksB.onBeforeApprovedPermission(editCall('c2'));
    hooksB.onApprovedPermissionReleased(editCall('c2'));
    writeFileSync(fileA, 'a-unknown-edit');
    expect(await chat.listCheckpointTurnIds(THREAD_B)).toEqual([]);
    const rewB = await chat.rewindThreadFromTurn({ threadId: THREAD_B, turnId: T2 });
    expect(rewB.rewound).toBe(false);
    expect(rewB.skippedReasons?._).toBe('no_checkpoint');
    expect(readFileSync(fileA, 'utf8')).toBe('a-unknown-edit');

    // Cancelled before release: the checkpoint (and its blob) is discarded.
    const hooksC = priv.buildCheckpointHooks({ threadId: THREAD, turnId: T3, worktreeRoot: root });
    await hooksC.onBeforeApprovedPermission(editCall('c3', [fileA]));
    await hooksC.onApprovedPermissionCancelled(editCall('c3', [fileA]));
    expect(await priv.checkpointManager.getCheckpoint(THREAD, T3)).toBeNull();
  });

  test('DurableChatService hooks: a cancelled write discards only an unshared provisional checkpoint', async () => {
    const root = tempDir('usagii-r4-hooks-');
    const a = join(root, 'a.txt');
    const b = join(root, 'b.txt');
    writeFileSync(a, 'a0');
    writeFileSync(b, 'b0');
    const { priv } = makeRewindChat(root);
    const manager = priv.checkpointManager;

    // Lone cancelled write: nothing was mutated, so the checkpoint is dropped.
    const h1 = priv.buildCheckpointHooks({ threadId: THREAD, turnId: T1, worktreeRoot: root });
    const p1 = await h1.onBeforeWrite(a);
    await p1.cancel?.();
    expect(await manager.getCheckpoint(THREAD, T1)).toBeNull();

    // One write committed, a concurrent one cancelled: the baseline is kept.
    const h2 = priv.buildCheckpointHooks({ threadId: THREAD, turnId: T2, worktreeRoot: root });
    const pa = await h2.onBeforeWrite(a);
    const pb = await h2.onBeforeWrite(b);
    pa.commit?.();
    await pb.cancel?.();
    expect(await manager.getCheckpoint(THREAD, T2)).not.toBeNull();

    // A cancelled write while a native request of the turn is still pending keeps it; the
    // request's own cancel then drops it.
    const h3 = priv.buildCheckpointHooks({ threadId: THREAD, turnId: T3, worktreeRoot: root });
    await h3.onBeforeApprovedPermission(editCall('n1', [a]));
    const p3 = await h3.onBeforeWrite(b);
    await p3.cancel?.();
    expect(await manager.getCheckpoint(THREAD, T3)).not.toBeNull();
    await h3.onApprovedPermissionCancelled(editCall('n1', [a]));
    expect(await manager.getCheckpoint(THREAD, T3)).toBeNull();
  });

  test('native permissions capture the named files for Git checkpoints too (an ignored file is restorable)', async () => {
    const repo = makeRepo({ 'a.txt': 'a\n', '.gitignore': 'secret.env\n' });
    writeFileSync(join(repo, 'secret.env'), 'S0');
    const { chat, priv } = makeRewindChat(repo, { checkpointManager: managerOver(freshStore()) });
    const hooks = priv.buildCheckpointHooks({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    const call = editCall('c1', [join(repo, 'secret.env')]);
    await hooks.onBeforeApprovedPermission(call);
    hooks.onApprovedPermissionReleased(call);
    const cp = (await priv.checkpointManager.getCheckpoint(THREAD, T1)) as CheckpointRecord;
    expect(cp.kind).toBe('git');
    const blobs = await priv.checkpointManager.listCheckpointBlobs(cp.checkpointId);
    expect(blobs.map((x) => [x.relPath, x.source])).toContainEqual(['secret.env', 'touched']);
    writeFileSync(join(repo, 'secret.env'), 'S1');
    const rew = await chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 });
    expect(rew.rewound).toBe(true);
    expect(readFileSync(join(repo, 'secret.env'), 'utf8')).toBe('S0');
  });

  test('mixed backtick execute title is classified as mutating (does not skip checkpoint)', async () => {
    const root = tempDir('usagii-r13-exec-title-');
    let ensured = 0;
    const record = { checkpointId: 'cp-1', kind: 'blobs' } as unknown as CheckpointRecord;
    const manager = {
      ensureCheckpoint: async () => {
        ensured += 1;
        return record;
      },
      capturePreEditDetailed: async () => ({ record, captured: true }),
      discardIfUnreleased: async () => true,
      markReleased: () => undefined,
    } as unknown as CheckpointManager;
    const { priv } = makeRewindChat(root, { checkpointManager: manager });
    const hooks = priv.buildCheckpointHooks({ threadId: THREAD, turnId: T1, worktreeRoot: root });
    // First backtick span is read-only, second is mutating: must still trigger checkpointing.
    await hooks.onBeforeApprovedPermission({
      callId: 'c1',
      name: 'shell',
      title: 'Run `cat a.txt` then `rm -f b.txt`',
      kind: 'execute',
      turnId: T1,
    });
    expect(ensured).toBe(1);
    // A title that is solely one read-only backticked command stays non-mutating.
    await hooks.onBeforeApprovedPermission({
      callId: 'c2',
      name: 'shell',
      title: '`git status`',
      kind: 'execute',
      turnId: T1,
    });
    expect(ensured).toBe(1);
  });

  test('a cancelled write removes the legacy snapshot it captured', async () => {
    const root = tempDir('usagii-r10-legacy-cancel-');
    writeFileSync(join(root, 'a.txt'), 'a0');
    const { chat, hooks } = hooksWithUncapturedShadow(root);
    const prep = await hooks.onBeforeWrite(join(root, 'a.txt'));
    expect(chat.getCheckpointStore().hasTurnCheckpoint(THREAD, T1, root)).toBe(true);
    await prep.cancel?.();
    expect(chat.getCheckpointStore().hasTurnCheckpoint(THREAD, T1, root)).toBe(false);
  });

  test('a snapshot shared with a committed write survives the other write being cancelled', async () => {
    const root = tempDir('usagii-r10-legacy-shared-');
    writeFileSync(join(root, 'a.txt'), 'a0');
    const { chat, hooks } = hooksWithUncapturedShadow(root);
    const first = await hooks.onBeforeWrite(join(root, 'a.txt'));
    const second = await hooks.onBeforeWrite(join(root, 'a.txt'));
    first.commit?.();
    await second.cancel?.();
    expect(chat.getCheckpointStore().hasTurnCheckpoint(THREAD, T1, root)).toBe(true);
  });

  test('a released native edit keeps the snapshot a cancelled brokered write created', async () => {
    const root = tempDir('usagii-r11-native-legacy-');
    writeFileSync(join(root, 'a.txt'), 'a0');
    const { chat, hooks } = hooksWithUncapturedShadow(root);
    const prep = await hooks.onBeforeWrite(join(root, 'a.txt'));
    const call = editCall('n1', [join(root, 'a.txt')]);
    await hooks.onBeforeApprovedPermission(call);
    hooks.onApprovedPermissionReleased(call);
    // The native edit was applied; the broker then abandons its own write.
    writeFileSync(join(root, 'a.txt'), 'native');
    await prep.cancel?.();
    expect(chat.getCheckpointStore().hasTurnCheckpoint(THREAD, T1, root)).toBe(true);
    const res = chat
      .getCheckpointStore()
      .rewindTurn({ threadId: THREAD, turnId: T1, worktreeRoot: root });
    expect(res.rewound).toBe(true);
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('a0');
  });

  test('a cancelled write discards its own entry even if the path became a link to another captured file', async () => {
    if (process.platform === 'win32') return; // file symlinks need privileges on Windows
    const root = tempDir('usagii-r11-legacy-link-');
    const a = join(root, 'a.txt');
    const b = join(root, 'b.txt');
    writeFileSync(a, 'a0');
    writeFileSync(b, 'b0');
    const { chat, hooks } = hooksWithUncapturedShadow(root);
    const writeA = await hooks.onBeforeWrite(a);
    const writeB = await hooks.onBeforeWrite(b);
    writeB.commit?.();
    rmSync(a);
    symlinkSync(b, a);
    await writeA.cancel?.();
    const store = chat.getCheckpointStore() as unknown as {
      loadManifest(root: string, thread: string, turn: string): { files: Record<string, unknown> };
    };
    expect(Object.keys(store.loadManifest(root, THREAD, T1).files)).toEqual(['b.txt']);
  });

  test('cancelling one of two pending writes keeps the snapshot for the other', async () => {
    const root = tempDir('usagii-r10-legacy-two-');
    writeFileSync(join(root, 'a.txt'), 'a0');
    const { chat, hooks } = hooksWithUncapturedShadow(root);
    const first = await hooks.onBeforeWrite(join(root, 'a.txt'));
    const second = await hooks.onBeforeWrite(join(root, 'a.txt'));
    await first.cancel?.();
    expect(chat.getCheckpointStore().hasTurnCheckpoint(THREAD, T1, root)).toBe(true);
    second.commit?.();
    expect(chat.getCheckpointStore().hasTurnCheckpoint(THREAD, T1, root)).toBe(true);
  });
});

describe('DurableChatService rewind reservations & exclusion', () => {
  test('#2 a turn on a subdirectory blocks a rewind of the enclosing root, and a rewind blocks launches on any spelling or subdirectory of its root', async () => {
    const root = tempDir('usagii-overlap-');
    mkdirSync(join(root, 'sub'));
    writeFileSync(join(root, 'a.txt'), 'a0');
    const { chat, priv } = makeRewindChat(root);
    await priv.checkpointManager.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: join(root, 'a.txt'),
    });
    writeFileSync(join(root, 'a.txt'), 'a1');

    priv.activeTurns.set(THREAD_B, { worktreeRootKey: canonicalWorktreeKey(join(root, 'sub')) });
    await expect(chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 })).rejects.toMatchObject(
      { code: 'thread_busy' },
    );
    priv.activeTurns.delete(THREAD_B);

    priv.rewindingRoots.add(canonicalWorktreeKey(root));
    expect(() => priv.admitTurnLaunch(THREAD_B, join(root, 'sub'))).toThrow();
    if (process.platform === 'win32') {
      expect(() => priv.admitTurnLaunch(THREAD_B, `\\\\?\\${root}`)).toThrow();
    }
    priv.rewindingRoots.clear();
    expect(priv.worktreeHolds.size).toBe(0);

    const rew = await chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 });
    expect(rew.rewound).toBe(true);
    expect(priv.rewindingRoots.size).toBe(0);
  });

  test('#9 a send holds its thread and root from before startTurn: a competing rewind is refused, and a refused send writes no turn row', async () => {
    const root = tempDir('usagii-admit-');
    writeFileSync(join(root, 'a.txt'), 'a0');
    let releaseStart: ((v: unknown) => void) | undefined;
    const turnCalls: string[] = [];
    const worker = stubWorker({
      turn: (method) => {
        turnCalls.push(method);
        if (method === 'startTurn') {
          return new Promise((_, reject) => {
            releaseStart = () => reject(new Error('worker down'));
          });
        }
        return Promise.resolve(null);
      },
    });
    const { chat, priv } = makeRewindChat(root, { worker });
    await priv.checkpointManager.capturePreEdit({
      threadId: THREAD_B,
      turnId: T1,
      worktreeRoot: root,
      filePath: join(root, 'a.txt'),
    });
    const send = (id: string) =>
      chat.handleCommand({
        v: 1,
        id,
        type: 'thread.send',
        payload: { threadId: THREAD, presetId: 'builder', route: 'fake', prompt: 'hi' },
      } as never);

    const pending = send('cmd-1');
    for (let i = 0; i < 50 && !releaseStart; i += 1) await Bun.sleep(5);
    expect(turnCalls).toEqual(['startTurn']);
    // While the send sits in startTurn: same-thread and same-root rewinds are refused.
    await expect(chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 })).rejects.toMatchObject(
      { code: 'thread_busy' },
    );
    await expect(
      chat.rewindThreadFromTurn({ threadId: THREAD_B, turnId: T1 }),
    ).rejects.toMatchObject({ code: 'thread_busy' });
    releaseStart?.(undefined);
    expect((await pending).type).toBe('error');
    expect(priv.worktreeHolds.size).toBe(0);

    // A send that loses to a rewind's root reservation never calls startTurn.
    turnCalls.length = 0;
    priv.rewindingRoots.add(canonicalWorktreeKey(root));
    const refused = await send('cmd-2');
    expect(refused).toMatchObject({ type: 'error', payload: { code: 'thread_busy' } });
    expect(turnCalls).toEqual([]);
    priv.rewindingRoots.clear();
  });

  test('#10 a write-role subagent run holds its root for the whole run and is refused while the root is being rewound', async () => {
    const root = tempDir('usagii-subagent-');
    writeFileSync(join(root, 'a.txt'), 'a0');
    const registry = new HarnessRegistry();
    registry.setCertification(
      'gemini-cli',
      {
        state: 'available',
        blocker: null,
        verifiedVersion: '9.0.0',
        capabilityTestDate: '2026-11-24',
      },
      'gemini',
    );
    const implement = DEFAULT_SUBAGENT_PROFILES.find((p) => p.id === 'implement');
    if (!implement) throw new Error('implement profile missing');
    const profile: SubagentProfile = { ...implement, harnessId: 'gemini-cli' };
    let duringRun: Promise<unknown> | undefined;
    let runs = 0;
    let chatRef: DurableChatService | undefined;
    const orchestrator = {
      subscribeUpdates: () => () => undefined,
      getStoredProfile: async () => profile,
      getSettings: async () => ({ isDefault: false, settings: { enableSubagents: true } }),
      getEffectiveMaxParallel: () => 2,
      abortRunsForTurn: async () => undefined,
      executeRun: async () => {
        runs += 1;
        duringRun = chatRef?.rewindThreadFromTurn({ threadId: THREAD_B, turnId: T1 }).then(
          () => 'rewound',
          (err: { code?: string }) => err.code,
        );
        await duringRun;
        return {
          state: { status: 'completed', runId: 'run-1', returnEnvelope: 'ok' },
          returnTokens: 1,
        };
      },
    };
    const { chat, priv } = makeRewindChat(root, {
      registry,
      subagentOrchestrator: orchestrator as never,
    });
    chatRef = chat;
    await priv.checkpointManager.capturePreEdit({
      threadId: THREAD_B,
      turnId: T1,
      worktreeRoot: root,
      filePath: join(root, 'a.txt'),
    });
    const parent = {
      threadId: THREAD,
      turnId: T2,
      parentHarnessId: 'gemini-cli',
      permission: null,
      presetId: 'builder',
      worktreeRoot: root,
      approvals: new ApprovalPolicyEngine({ defaultMode: 'allow' }),
      isActive: () => true,
    };
    const outcome = await priv.runSubagentForParent(parent, { profileId: 'implement', task: 't' });
    expect(outcome.status).toBe('completed');
    expect(await duringRun).toBe('thread_busy');
    expect(priv.worktreeHolds.size).toBe(0);

    priv.rewindingRoots.add(canonicalWorktreeKey(root));
    const refused = await priv.runSubagentForParent(parent, { profileId: 'implement', task: 't' });
    expect(refused).toMatchObject({ status: 'refused', errorCode: 'thread_busy' });
    expect(runs).toBe(1);
    priv.rewindingRoots.clear();
  });

  test('#10b a read-only subagent with hook commands is held like a writer; a hook-free one is not', async () => {
    const root = tempDir('usagii-subagent-ro-hooks-');
    const registry = new HarnessRegistry();
    registry.setCertification(
      'gemini-cli',
      {
        state: 'available',
        blocker: null,
        verifiedVersion: '9.0.0',
        capabilityTestDate: '2026-11-24',
      },
      'gemini',
    );
    const explore = DEFAULT_SUBAGENT_PROFILES.find((p) => p.id === 'explore');
    if (!explore) throw new Error('explore profile missing');
    let profile: SubagentProfile = {
      ...explore,
      harnessId: 'gemini-cli',
      hooks: [
        { event: 'onTurnCompleted', action: 'command', command: 'echo gen', timeoutMs: 1000 },
      ],
    };
    let runs = 0;
    let holdsDuringRun = -1;
    let privRef: Priv | undefined;
    const orchestrator = {
      subscribeUpdates: () => () => undefined,
      getStoredProfile: async () => profile,
      getSettings: async () => ({ isDefault: false, settings: { enableSubagents: true } }),
      getEffectiveMaxParallel: () => 2,
      abortRunsForTurn: async () => undefined,
      executeRun: async () => {
        runs += 1;
        holdsDuringRun = privRef?.worktreeHolds.size ?? -1;
        return {
          state: { status: 'completed', runId: `run-${runs}`, returnEnvelope: 'ok' },
          returnTokens: 1,
        };
      },
    };
    const { priv } = makeRewindChat(root, {
      registry,
      subagentOrchestrator: orchestrator as never,
    });
    privRef = priv;
    const parent = {
      threadId: THREAD,
      turnId: T2,
      parentHarnessId: 'gemini-cli',
      permission: null,
      presetId: 'builder',
      worktreeRoot: root,
      approvals: new ApprovalPolicyEngine({ defaultMode: 'allow' }),
      isActive: () => true,
    };
    const held = await priv.runSubagentForParent(parent, { profileId: 'explore', task: 't' });
    expect(held.status).toBe('completed');
    expect(holdsDuringRun).toBe(1);
    expect(priv.worktreeHolds.size).toBe(0);

    priv.rewindingRoots.add(canonicalWorktreeKey(root));
    const refused = await priv.runSubagentForParent(parent, { profileId: 'explore', task: 't' });
    expect(refused).toMatchObject({ status: 'refused', errorCode: 'thread_busy' });
    expect(runs).toBe(1);

    // Hook-free read-only runs stay outside the write hold, even during a rewind.
    profile = {
      ...profile,
      hooks: [{ event: 'onBeforeToolCall', action: 'block', timeoutMs: 1000 }],
    };
    const free = await priv.runSubagentForParent(parent, { profileId: 'explore', task: 't' });
    expect(free.status).toBe('completed');
    expect(holdsDuringRun).toBe(0);
    priv.rewindingRoots.clear();
  });

  test('only command / auto-fix rules count as runnable hook commands', () => {
    expect(subagentProfileRunsHookCommands({})).toBe(false);
    expect(subagentProfileRunsHookCommands({ hooks: [{ action: 'block' }] })).toBe(false);
    expect(
      subagentProfileRunsHookCommands({ hooks: [{ action: 'auto-fix', command: 'bun x fmt' }] }),
    ).toBe(true);
    expect(subagentProfileRunsHookCommands({ hooks: [{ action: 'command', command: 'ls' }] })).toBe(
      true,
    );
  });

  test('#14 a rewind waits for an overlapping finished turn whose adapter is still tearing down', async () => {
    const root = tempDir('usagii-settle-');
    writeFileSync(join(root, 'a.txt'), 'a0');
    const { chat, priv } = makeRewindChat(root);
    await priv.checkpointManager.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: join(root, 'a.txt'),
    });
    writeFileSync(join(root, 'a.txt'), 'a1');
    let finishTeardown: (() => void) | undefined;
    const teardown = new Promise<void>((r) => {
      finishTeardown = r;
    });
    const release = priv.acquireWorktreeHold({
      kind: 'settle',
      key: canonicalWorktreeKey(root),
      settled: teardown,
    });
    void teardown.finally(release);

    let done = false;
    const rewinding = chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 }).then((r) => {
      done = true;
      return r;
    });
    await Bun.sleep(30);
    expect(done).toBe(false);
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('a1');
    finishTeardown?.();
    const rew = await rewinding;
    expect(rew.rewound).toBe(true);
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('a0');
  });

  test('an unfinished durable rewind attempt blocks new turns and rebinding across restarts', async () => {
    const root = tempDir('usagii-i37-durable-');
    const store = freshStore();
    const { record } = store.insertCheckpoint({
      checkpointId: 'cp-open',
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      kind: 'blobs',
      gitRef: null,
      treeOid: null,
      headOid: null,
      untrackedComplete: false,
      blobs: [],
    });
    store.beginRewindAttempt({
      checkpointId: record.checkpointId,
      downstreamCheckpointIds: [record.checkpointId],
      targetTurnId: T1,
    });
    expect(store.listOpenRewindAttempts()).toHaveLength(1);

    // Fresh service (simulating restart: in-memory rewindingThreads/rewindingRoots are empty).
    const manager = new CheckpointManager({
      store: asAsyncCheckpointStore(store),
      log: () => undefined,
    });
    const { chat, priv } = makeRewindChat(root, { checkpointManager: manager });

    // Same thread blocked.
    const sameThread = await chat.handleCommand({
      v: 1,
      id: 'cmd-1',
      type: 'thread.send',
      payload: { threadId: THREAD, presetId: 'builder', route: 'fake', prompt: 'hi' },
    } as never);
    expect(sameThread).toMatchObject({ type: 'error', payload: { code: 'thread_busy' } });

    // Another thread sharing the same worktree root is also blocked.
    const otherThread = await chat.handleCommand({
      v: 1,
      id: 'cmd-2',
      type: 'thread.send',
      payload: { threadId: THREAD_B, presetId: 'builder', route: 'fake', prompt: 'hi' },
    } as never);
    expect(otherThread).toMatchObject({ type: 'error', payload: { code: 'thread_busy' } });

    // Negative control: an unrelated thread on an unrelated root is NOT blocked by the attempt.
    const unrelatedRoot = tempDir('usagii-i37-unrelated-');
    let unrelatedStartCalled = false;
    const { chat: unrelatedChat } = makeRewindChat(unrelatedRoot, {
      worker: stubWorker({
        turn: async (method: string) => {
          if (method === 'startTurn') {
            unrelatedStartCalled = true;
            throw new Error('reached_start_turn');
          }
          return null;
        },
      }),
      checkpointManager: manager,
    });
    await unrelatedChat.handleCommand({
      v: 1,
      id: 'cmd-3',
      type: 'thread.send',
      payload: { threadId: THREAD_B, presetId: 'builder', route: 'fake', prompt: 'hi' },
    } as never);
    expect(unrelatedStartCalled).toBe(true);

    // Live rewind blocks thread.worktree.set, and an in-flight rebind blocks beginRewind.
    priv.rewindingThreads.add(THREAD);
    const rebindDuringLive = await chat.handleCommand({
      v: 1,
      id: 'cmd-4',
      type: 'thread.worktree.set',
      payload: { threadId: THREAD, rootPath: root },
    } as never);
    expect(rebindDuringLive).toMatchObject({ type: 'error', payload: { code: 'thread_busy' } });
    priv.rewindingThreads.delete(THREAD);

    priv.rebindingThreads.add(THREAD);
    expect(() => priv.beginRewind(THREAD)).toThrow(/thread_busy/);
    priv.rebindingThreads.delete(THREAD);
  });

  test('a queued follow-up blocked by an open durable rewind stays deferred and does not spin', async () => {
    const root = tempDir('usagii-i37-nospin-');
    const store = freshStore();
    const { record } = store.insertCheckpoint({
      checkpointId: 'cp-spin',
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      kind: 'blobs',
      gitRef: null,
      treeOid: null,
      headOid: null,
      untrackedComplete: false,
      blobs: [],
    });
    store.beginRewindAttempt({
      checkpointId: record.checkpointId,
      downstreamCheckpointIds: [record.checkpointId],
      targetTurnId: T1,
    });
    const manager = new CheckpointManager({
      store: asAsyncCheckpointStore(store),
      log: () => undefined,
    });
    const { chat, priv } = makeRewindChat(root, { checkpointManager: manager });
    let dispatches = 0;
    const origHandle = chat.handleCommand.bind(chat);
    (chat as unknown as { handleCommand: typeof origHandle }).handleCommand = (m) => {
      dispatches += 1;
      return origHandle(m);
    };
    priv.turnQueue.enqueue({
      id: 'q1',
      threadId: THREAD,
      prompt: 'follow-up',
      mode: 'queue',
      createdAt: 1,
      metadata: {
        payload: { threadId: THREAD, presetId: 'builder', route: 'fake', prompt: 'follow-up' },
      },
    });
    priv.dispatchNextQueuedTurn(THREAD);
    await Bun.sleep(40);
    expect(dispatches).toBe(1);
    expect(priv.deferredQueueThreads.has(THREAD)).toBe(true);
    expect(priv.turnQueue.list(THREAD).queue.map((q) => q.id)).toEqual(['q1']);
  });

  test('rewindThreadFromTurn refuses with worktree_mismatch if the thread is rebound while awaiting reservation', async () => {
    const oldRoot = tempDir('usagii-i37-rebind-old-');
    const newRoot = tempDir('usagii-i37-rebind-new-');
    let reads = 0;
    let rewoundCalled = false;
    const oldRecord = {
      checkpointId: 'cp-old',
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: oldRoot,
      kind: 'blobs',
      blobCount: 1,
      rewoundAt: null,
      createdAt: 1,
    } as unknown as CheckpointRecord;
    const manager = {
      listCheckpoints: async () => [oldRecord],
      probeGitTopLevel: async () => ({ state: 'none' as const }),
      rewindToTurn: async () => {
        rewoundCalled = true;
        return {
          rewound: true,
          restoredFiles: [],
          removedFiles: [],
          skippedFiles: [],
          skippedReasons: {},
          rewoundTurnIds: [],
        };
      },
    } as unknown as CheckpointManager;
    const { chat } = makeRewindChat(oldRoot, {
      worker: stubWorker({
        binding: async () => {
          reads += 1;
          return { threadId: THREAD, rootPath: reads === 1 ? oldRoot : newRoot, distro: null };
        },
      }),
      checkpointManager: manager,
    });

    const res = await chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 });
    expect(res.rewound).toBe(false);
    expect(res.skippedReasons?._).toBe('worktree_mismatch');
    expect(rewoundCalled).toBe(false);
  });

  test('launchTurnExecution refuses if worktree key shifted into a rewinding root since admission', () => {
    const rootA = tempDir('usagii-i37-pin-a-');
    const rootB = tempDir('usagii-i37-pin-b-');
    const { priv } = makeRewindChat(rootA);
    priv.rewindingRoots.add(canonicalWorktreeKey(rootB));
    expect(() =>
      priv.launchTurnExecution({
        threadId: THREAD,
        turnId: T1,
        prompt: 'hi',
        presetId: 'builder',
        route: 'fake',
        harnessId: null,
        committedSeq: '1',
        worktreeRoot: rootB,
        pinnedWorktreeRootKey: canonicalWorktreeKey(rootA),
      }),
    ).toThrow(/thread_busy/);
  });
});

describe('DurableChatService mixed shadow + legacy rewinds & durability', () => {
  test('#3 a thread bound to a subdirectory of a Git checkout restores legacy snapshots from its own root', async () => {
    const repo = tempDir('usagii-subdir-');
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'config', 'user.email', 'test@example.invalid');
    git(repo, 'config', 'user.name', 'test');
    git(repo, 'config', 'core.autocrlf', 'false');
    const sub = join(repo, 'sub');
    mkdirSync(sub);
    writeFileSync(join(repo, '.gitignore'), 'ignored.log\n');
    writeFileSync(join(sub, 't.txt'), 't0\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'init');
    writeFileSync(join(sub, 'ignored.log'), 'log0\n');

    const { chat, priv } = makeRewindChat(repo, { worker: stubWorker({ bindingRoot: sub }) });
    const cp = await priv.checkpointManager.ensureCheckpoint({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: sub,
    });
    expect(cp?.kind).toBe('git');
    // The ignored file's pre-edit bytes live only in the legacy store, under the bound subdir.
    priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: sub,
      filePath: join(sub, 'ignored.log'),
    });
    writeFileSync(join(sub, 't.txt'), 't1\n');
    writeFileSync(join(sub, 'ignored.log'), 'log1\n');

    const rew = await chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 });
    expect(rew.rewound).toBe(true);
    expect(readFileSync(join(sub, 't.txt'), 'utf8')).toBe('t0\n');
    expect(readFileSync(join(sub, 'ignored.log'), 'utf8')).toBe('log0\n');
    expect(rew.restoredFiles).toContain('sub/ignored.log');
    expect(rew.restoredFiles).toContain('sub/t.txt');
    // The Git tree restore never deletes the legacy store's own (untracked) files.
    expect(chat.getCheckpointStore().hasTurnCheckpoint(THREAD, T1, sub)).toBe(true);
  });

  test('#6 the earliest snapshot per path wins across both stores (legacy T1 a, shadow T2 b0, legacy T3 b1 → b0)', async () => {
    const root = tempDir('usagii-earliest-');
    const a = join(root, 'a.txt');
    const b = join(root, 'b.txt');
    writeFileSync(a, 'a0');
    writeFileSync(b, 'b0');
    const { chat, priv } = makeRewindChat(root);
    priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: a,
    });
    writeFileSync(a, 'a1');
    await Bun.sleep(5);
    await priv.checkpointManager.capturePreEdit({
      threadId: THREAD,
      turnId: T2,
      worktreeRoot: root,
      filePath: b,
    });
    writeFileSync(b, 'b1');
    await Bun.sleep(5);
    priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: T3,
      worktreeRoot: root,
      filePath: b,
    });
    writeFileSync(b, 'b2');

    const rew = await chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 });
    expect(rew.rewound).toBe(true);
    expect(readFileSync(a, 'utf8')).toBe('a0');
    expect(readFileSync(b, 'utf8')).toBe('b0');
    expect(rew.turnsIncluded).toBe(3);
    // The later shadow checkpoint is completed (marked rewound) only after both stores succeeded.
    expect((await priv.checkpointManager.getCheckpoint(THREAD, T2))?.rewoundAt).not.toBeNull();
  });

  test('#4 a mixed rewind stays retryable until both stores succeed and a retry never rewrites finished paths', async () => {
    const root = tempDir('usagii-retry-');
    const a = join(root, 'a.txt');
    const c = join(root, 'c.txt');
    const d = join(root, 'd.txt');
    writeFileSync(a, 'a0');
    writeFileSync(c, 'c0');
    const { chat, priv } = makeRewindChat(root);
    await priv.checkpointManager.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: a,
    });
    priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: c,
    });
    priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: d,
    });
    writeFileSync(a, 'a1');
    writeFileSync(c, 'c1');
    mkdirSync(d); // the turn-created file is now a directory: the legacy restore must skip it

    const first = await chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 });
    expect(first.rewound).toBe(false);
    expect(first.skippedFiles).toContain('d.txt');
    expect(readFileSync(a, 'utf8')).toBe('a0');
    expect(readFileSync(c, 'utf8')).toBe('c0');
    expect((await priv.checkpointManager.getCheckpoint(THREAD, T1))?.rewoundAt).toBeNull();

    // The user edits restored files before retrying; the retry must not clobber them.
    writeFileSync(a, 'a-user');
    writeFileSync(c, 'c-user');
    rmSync(d, { recursive: true });
    const second = await chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 });
    expect(second.rewound).toBe(true);
    expect(readFileSync(a, 'utf8')).toBe('a-user');
    expect(readFileSync(c, 'utf8')).toBe('c-user');
    expect((await priv.checkpointManager.getCheckpoint(THREAD, T1))?.rewoundAt).not.toBeNull();
  });

  test('#5 a shadow refusal before writing leaves legacy snapshots unapplied', async () => {
    const root = tempDir('usagii-refuse-');
    const a = join(root, 'a.txt');
    const b = join(root, 'b.txt');
    writeFileSync(a, 'a0');
    writeFileSync(b, 'b0');
    const { chat, priv } = makeRewindChat(root);
    await priv.checkpointManager.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: a,
    });
    priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: b,
    });
    writeFileSync(a, 'a1');
    writeFileSync(b, 'b1');
    (
      priv.checkpointManager as unknown as {
        rewindToTurn: () => Promise<CheckpointRewindResult>;
      }
    ).rewindToTurn = async () => ({
      rewound: false,
      restoredFiles: [],
      removedFiles: [],
      skippedFiles: [],
      skippedReasons: { _: 'untracked_conflict' },
      refusal: 'untracked_conflict',
      rewoundTurnIds: [],
    });
    const rew = await chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 });
    expect(rew.rewound).toBe(false);
    expect(rew.skippedReasons?._).toBe('untracked_conflict');
    expect(readFileSync(a, 'utf8')).toBe('a1');
    expect(readFileSync(b, 'utf8')).toBe('b1');
  });

  test('#5c a bound root retargeted (junction) during the shadow restore stops the legacy restore', async () => {
    const base = tempDir('usagii-pin-');
    const checkoutA = join(base, 'A');
    const checkoutB = join(base, 'B');
    mkdirSync(checkoutA);
    mkdirSync(checkoutB);
    const ws = join(base, 'ws');
    symlinkSync(checkoutA, ws, 'junction');
    writeFileSync(join(ws, 'a.txt'), 'a0');
    writeFileSync(join(ws, 'b.txt'), 'b0');
    writeFileSync(join(checkoutB, 'b.txt'), 'B-own');
    const { chat, priv } = makeRewindChat(ws);
    await priv.checkpointManager.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: ws,
      filePath: join(ws, 'a.txt'),
    });
    priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: ws,
      filePath: join(ws, 'b.txt'),
    });
    writeFileSync(join(ws, 'b.txt'), 'b1');
    (
      priv.checkpointManager as unknown as {
        rewindToTurn: () => Promise<CheckpointRewindResult>;
      }
    ).rewindToTurn = async () => {
      // The workspace junction now points at another checkout.
      rmSync(ws, { recursive: false, force: true });
      symlinkSync(checkoutB, ws, 'junction');
      return {
        rewound: true,
        restoredFiles: ['a.txt'],
        removedFiles: [],
        skippedFiles: [],
        skippedReasons: {},
        rewoundTurnIds: [T1],
      };
    };
    const rew = await chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 });
    expect(rew.rewound).toBe(false);
    expect(readFileSync(join(checkoutB, 'b.txt'), 'utf8')).toBe('B-own');
    expect(readFileSync(join(checkoutA, 'b.txt'), 'utf8')).toBe('b1');
    // The shadow changes already made are still reported.
    expect(rew.restoredFiles).toEqual(['a.txt']);
    expect(rew.skippedReasons?.['b.txt']).toBe('worktree_changed');
  });

  test('#5b a shadow skip of a file named `_` is file-specific: legacy snapshots still restore', async () => {
    const root = tempDir('usagii-underscore-');
    const a = join(root, 'a.txt');
    const b = join(root, 'b.txt');
    writeFileSync(a, 'a0');
    writeFileSync(b, 'b0');
    const { chat, priv } = makeRewindChat(root);
    await priv.checkpointManager.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: a,
    });
    priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: b,
    });
    writeFileSync(b, 'b1');
    (
      priv.checkpointManager as unknown as {
        rewindToTurn: () => Promise<CheckpointRewindResult>;
      }
    ).rewindToTurn = async () => ({
      rewound: false,
      restoredFiles: [],
      removedFiles: [],
      // A checkpointed file literally named `_` that is now a directory: not a refusal.
      skippedFiles: ['_'],
      skippedReasons: { _: 'now_a_directory' },
      rewoundTurnIds: [T1],
    });
    const rew = await chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 });
    expect(rew.rewound).toBe(false);
    expect(readFileSync(b, 'utf8')).toBe('b0');
    expect(rew.restoredFiles).toContain('b.txt');
    expect(rew.skippedFiles).toEqual(['_']);
    expect(rew.skippedReasons?._).toBe('now_a_directory');
  });

  test('#11 listCheckpointTurnIds merges both stores chronologically', async () => {
    const root = tempDir('usagii-list-');
    const a = join(root, 'a.txt');
    writeFileSync(a, 'a0');
    const { chat, priv } = makeRewindChat(root);
    priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: a,
    });
    await Bun.sleep(5);
    await priv.checkpointManager.capturePreEdit({
      threadId: THREAD,
      turnId: T2,
      worktreeRoot: root,
      filePath: a,
    });
    await Bun.sleep(5);
    priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: T3,
      worktreeRoot: root,
      filePath: a,
    });
    expect(await chat.listCheckpointTurnIds(THREAD)).toEqual([T1, T2, T3]);
  });

  test('legacy progress of a mixed rewind survives a restart; a retry never rewrites finished paths', async () => {
    const root = tempDir('usagii-r4-restart-');
    const a = join(root, 'a.txt');
    const c = join(root, 'c.txt');
    const d = join(root, 'd.txt');
    writeFileSync(a, 'a0');
    writeFileSync(c, 'c0');
    const store = freshStore();
    const first = makeRewindChat(root, { checkpointManager: managerOver(store) });
    await first.priv.checkpointManager.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: a,
    });
    first.priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: c,
    });
    first.priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: d,
    });
    writeFileSync(a, 'a1');
    writeFileSync(c, 'c1');
    mkdirSync(d);
    const partial = await first.chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 });
    expect(partial.rewound).toBe(false);
    expect(readFileSync(c, 'utf8')).toBe('c0');

    // "Restart": fresh service and manager over the same durable store.
    writeFileSync(a, 'a-user');
    writeFileSync(c, 'c-user');
    rmSync(d, { recursive: true });
    const second = makeRewindChat(root, { checkpointManager: managerOver(store) });
    const done = await second.chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 });
    expect(done.rewound).toBe(true);
    expect(readFileSync(a, 'utf8')).toBe('a-user');
    expect(readFileSync(c, 'utf8')).toBe('c-user');
  });

  test('an unfinished legacy rewind in a descendant root still blocks parent admission after a restart', async () => {
    const outer = tempDir('usagii-r4-legacy-desc-');
    const repo = join(outer, 'repo');
    const sub = join(repo, 'sub');
    const other = join(outer, 'other');
    const fallback = join(outer, 'default');
    for (const dir of [sub, other, fallback]) mkdirSync(dir, { recursive: true });
    const legacyRewindRootsPath = join(outer, 'profile', 'legacy-rewind-roots.json');
    const d = join(sub, 'd.txt');
    const first = makeRewindChat(fallback, { legacyRewindRootsPath });
    first.priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: sub,
      filePath: d,
    });
    // A directory where the snapshot expects no file makes the legacy restore skip: partial.
    mkdirSync(d);
    const partial = first.chat.rewindFromTurn({ threadId: THREAD, turnId: T1, worktreeRoot: sub });
    expect(partial.rewound).toBe(false);
    expect(first.priv.checkpointStore.hasOpenRewindAttempt(sub)).toBe(true);

    // "Restart": a fresh service has no in-memory legacy roots, only the persisted index.
    const second = makeRewindChat(fallback, { legacyRewindRootsPath });
    const blocking = (
      second.chat as unknown as {
        isDurableRewindBlocking(
          threadId: string | undefined,
          rootKey: string | undefined,
          worktreeRoot?: string,
        ): Promise<boolean>;
      }
    ).isDurableRewindBlocking.bind(second.chat);
    expect(await blocking(THREAD_B, canonicalWorktreeKey(repo), repo)).toBe(true);
    expect(await blocking(THREAD_B, canonicalWorktreeKey(other), other)).toBe(false);
  });

  test('an unreadable legacy rewind index is never treated as empty: admission and legacy rewinds fail closed until it loads', async () => {
    const outer = tempDir('usagii-r4-legacy-corrupt-');
    const repo = join(outer, 'repo');
    const fallback = join(outer, 'default');
    for (const dir of [repo, fallback]) mkdirSync(dir, { recursive: true });
    const legacyRewindRootsPath = join(outer, 'profile', 'legacy-rewind-roots.json');
    mkdirSync(dirname(legacyRewindRootsPath), { recursive: true });
    writeFileSync(legacyRewindRootsPath, '["C:/half-writ');
    const a = join(repo, 'a.txt');
    writeFileSync(a, 'a0');
    const { chat, priv } = makeRewindChat(fallback, { legacyRewindRootsPath });
    const blocking = (
      chat as unknown as {
        isDurableRewindBlocking(
          threadId: string | undefined,
          rootKey: string | undefined,
          worktreeRoot?: string,
        ): Promise<boolean>;
      }
    ).isDurableRewindBlocking.bind(chat);
    expect(await blocking(THREAD_B, canonicalWorktreeKey(repo), repo)).toBe(true);

    priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: repo,
      filePath: a,
    });
    writeFileSync(a, 'a1');
    const refused = chat.rewindFromTurn({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    expect(refused.rewound).toBe(false);
    expect(refused.skippedReasons?._).toBe('rewind_registration_failed');
    expect(readFileSync(a, 'utf8')).toBe('a1');
    // The unknown inventory is never overwritten.
    expect(readFileSync(legacyRewindRootsPath, 'utf8')).toBe('["C:/half-writ');

    // Recovered (the file is removed): admission reloads it and opens again.
    rmSync(legacyRewindRootsPath);
    expect(await blocking(THREAD_B, canonicalWorktreeKey(repo), repo)).toBe(false);
  });

  test('a legacy rewind whose root registration cannot be written restores nothing, and a retry registers again', () => {
    const outer = tempDir('usagii-r4-legacy-regfail-');
    const repo = join(outer, 'repo');
    const fallback = join(outer, 'default');
    for (const dir of [repo, fallback]) mkdirSync(dir, { recursive: true });
    // The index's parent is a file, so the registration write fails.
    const blocker = join(outer, 'profile');
    writeFileSync(blocker, 'not a directory');
    const legacyRewindRootsPath = join(blocker, 'legacy-rewind-roots.json');
    const a = join(repo, 'a.txt');
    writeFileSync(a, 'a0');
    const { chat, priv } = makeRewindChat(fallback, { legacyRewindRootsPath });
    priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: repo,
      filePath: a,
    });
    writeFileSync(a, 'a1');

    const refused = chat.rewindFromTurn({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    expect(refused.rewound).toBe(false);
    expect(refused.skippedReasons?._).toBe('rewind_registration_failed');
    expect(readFileSync(a, 'utf8')).toBe('a1');
    expect(priv.checkpointStore.hasOpenRewindAttempt(repo)).toBe(false);
    const single = chat.rewindTurn({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    expect(single.skippedReasons?._).toBe('rewind_registration_failed');
    expect(readFileSync(a, 'utf8')).toBe('a1');

    // Once the index is writable, the retry persists the registration again and rewinds.
    rmSync(blocker);
    const done = chat.rewindFromTurn({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    expect(done.rewound).toBe(true);
    expect(readFileSync(a, 'utf8')).toBe('a0');
  });

  test('a legacy rewind reloads an inventory that was unreadable at startup once it is repaired', () => {
    const outer = tempDir('usagii-r4-legacy-reload-');
    const repo = join(outer, 'repo');
    const fallback = join(outer, 'default');
    for (const dir of [repo, fallback]) mkdirSync(dir, { recursive: true });
    const legacyRewindRootsPath = join(outer, 'legacy-rewind-roots.json');
    writeFileSync(legacyRewindRootsPath, '["C:/half-writ');
    const a = join(repo, 'a.txt');
    writeFileSync(a, 'a0');
    const { chat, priv } = makeRewindChat(fallback, { legacyRewindRootsPath });
    priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: repo,
      filePath: a,
    });
    writeFileSync(a, 'a1');

    // Still corrupt: registration is refused and nothing is restored or overwritten.
    const refused = chat.rewindFromTurn({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    expect(refused.skippedReasons?._).toBe('rewind_registration_failed');
    expect(readFileSync(a, 'utf8')).toBe('a1');
    expect(readFileSync(legacyRewindRootsPath, 'utf8')).toBe('["C:/half-writ');

    // Repaired without any admission check in between: the rewind reloads it and proceeds.
    writeFileSync(legacyRewindRootsPath, '[]');
    const done = chat.rewindFromTurn({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    expect(done.rewound).toBe(true);
    expect(readFileSync(a, 'utf8')).toBe('a0');
  });

  test('a failed durable completion reports rewound:false, keeps progress, and a retry only completes', async () => {
    const root = tempDir('usagii-r4-complete-');
    const a = join(root, 'a.txt');
    writeFileSync(a, 'a0');
    const store = freshStore();
    const base = asAsyncCheckpointStore(store);
    let failMark = true;
    const flaky: AsyncCheckpointStore = {
      ...base,
      markRewound: async (input) => {
        if (failMark) {
          failMark = false;
          throw new Error('disk full');
        }
        return base.markRewound(input);
      },
    };
    const manager = managerOverAsync(flaky);
    const { chat } = makeRewindChat(root, { checkpointManager: manager });
    await manager.capturePreEdit({ threadId: THREAD, turnId: T1, worktreeRoot: root, filePath: a });
    writeFileSync(a, 'a1');

    const first = await chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 });
    expect(first.rewound).toBe(false);
    expect(first.skippedReasons?._).toBe('completion_failed');
    expect(first.skippedFiles).toEqual([]);
    expect(readFileSync(a, 'utf8')).toBe('a0');
    expect((await manager.getCheckpoint(THREAD, T1))?.rewoundAt).toBeNull();

    writeFileSync(a, 'a-user');
    const retry = await chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 });
    expect(retry.rewound).toBe(true);
    expect(readFileSync(a, 'utf8')).toBe('a-user');
    expect((await manager.getCheckpoint(THREAD, T1))?.rewoundAt).not.toBeNull();
  });

  test('legacy snapshots of a distinct nested checkout are never merged into the outer rewind', async () => {
    const repo = makeRepo({ 'a.txt': 'a\n' });
    const nested = join(repo, 'nested');
    mkdirSync(nested);
    git(nested, 'init', '-q', '-b', 'main');
    writeFileSync(join(nested, 'x.txt'), 'x0');
    const { chat, priv } = makeRewindChat(repo, {
      worker: stubWorker({ bindingRoot: nested }),
      checkpointManager: managerOver(freshStore()),
    });
    const cp = await priv.checkpointManager.ensureCheckpoint({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: repo,
    });
    expect(cp?.kind).toBe('git');
    priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: nested,
      filePath: join(nested, 'x.txt'),
    });
    writeFileSync(join(nested, 'x.txt'), 'x1');
    const rew = await chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 });
    expect(rew.restoredFiles).not.toContain('nested/x.txt');
    expect(readFileSync(join(nested, 'x.txt'), 'utf8')).toBe('x1');
  });

  test('a legacy turn whose shadow row is rewound is no longer listed; legacy-only turns are', async () => {
    const root = tempDir('usagii-r4-list-');
    const a = join(root, 'a.txt');
    const b = join(root, 'b.txt');
    writeFileSync(a, 'a0');
    writeFileSync(b, 'b0');
    const { chat, priv } = makeRewindChat(root);
    priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: b,
    });
    await Bun.sleep(5);
    await priv.checkpointManager.capturePreEdit({
      threadId: THREAD,
      turnId: T2,
      worktreeRoot: root,
      filePath: a,
    });
    priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: T2,
      worktreeRoot: root,
      filePath: b,
    });
    writeFileSync(a, 'a1');
    expect(await chat.listCheckpointTurnIds(THREAD)).toEqual([T1, T2]);
    const rew = await chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T2 });
    expect(rew.rewound).toBe(true);
    expect(await chat.listCheckpointTurnIds(THREAD)).toEqual([T1]);
  });

  test('a failed strict coversPath probe rejects the plan (refused before any write)', async () => {
    const root = tempDir('usagii-f8-');
    const coversCalls: unknown[] = [];
    const manager = {
      getRewindProgress: async () => null,
      listCheckpointBlobs: async () => [],
      coversPath: async (...args: unknown[]) => {
        coversCalls.push(args[2]);
        throw new Error('checkpoint coverage probe failed');
      },
    } as unknown as CheckpointManager;
    const { priv } = makeRewindChat(root, { checkpointManager: manager });
    const shadowStart = {
      checkpointId: 'cp-git',
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      kind: 'git',
      blobCount: 0,
      rewoundAt: null,
      createdAt: 2,
    } as unknown as CheckpointRecord;
    const manifest = {
      threadId: THREAD,
      turnId: 'legacy-later',
      createdAt: 5,
      files: { 'a.txt': { relativePath: 'a.txt' } },
    };
    await expect(
      priv.planLegacyFallback({
        threadId: THREAD,
        turnId: T1,
        shadowStart,
        allShadow: [shadowStart],
        legacyRoot: root,
        legacyManifests: [manifest],
        targetLegacy: null,
      }),
    ).rejects.toThrow('probe failed');
    expect(coversCalls).toEqual([{ strict: true }]);
  });

  test('full-turn rewind refuses with worktree_mismatch after thread is rebound to a different checkout', async () => {
    const oldRoot = tempDir('usagii-r13-old-');
    const newRoot = tempDir('usagii-r13-new-');
    let rewoundCalled = false;
    const oldRecord = {
      checkpointId: 'cp-old',
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: oldRoot,
      kind: 'blobs',
      blobCount: 1,
      rewoundAt: null,
      createdAt: 1,
    } as unknown as CheckpointRecord;
    const manager = {
      listCheckpoints: async () => [oldRecord],
      probeGitTopLevel: async () => ({ state: 'none' as const }),
      rewindToTurn: async () => {
        rewoundCalled = true;
        return {
          rewound: true,
          restoredFiles: [],
          removedFiles: [],
          skippedFiles: [],
          skippedReasons: {},
          rewoundTurnIds: [],
        };
      },
    } as unknown as CheckpointManager;
    const { chat } = makeRewindChat(newRoot, {
      worker: stubWorker({
        binding: async () => ({ threadId: THREAD, rootPath: newRoot, distro: null }),
      }),
      checkpointManager: manager,
    });
    const res = await chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 });
    expect(res.rewound).toBe(false);
    expect(res.skippedReasons?._).toBe('worktree_mismatch');
    expect(rewoundCalled).toBe(false);
  });

  async function interruptedLegacyStep(root: string) {
    const a = join(root, 'a.txt');
    const c = join(root, 'c.txt');
    writeFileSync(a, 'a0');
    writeFileSync(c, 'c0');
    const store = freshStore();
    const base = asAsyncCheckpointStore(store);
    // The legacy restore of c.txt lands, then recording it fails (as if the engine stopped).
    const flaky: AsyncCheckpointStore = {
      ...base,
      markRewindLegacyPathsCompleted: async () => {
        throw new Error('disk full');
      },
    };
    const first = makeRewindChat(root, { checkpointManager: managerOverAsync(flaky) });
    await first.priv.checkpointManager.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: a,
    });
    first.priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: c,
    });
    writeFileSync(a, 'a1');
    writeFileSync(c, 'c1');
    await first.chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 }).catch(() => null);
    expect(readFileSync(c, 'utf8')).toBe('c0');
    const cp = (await managerOver(store).getCheckpoint(THREAD, T1)) as CheckpointRecord;
    expect(store.getRewindProgress({ checkpointId: cp.checkpointId })?.legacyPendingPaths).toEqual([
      'c.txt',
    ]);
    return { store, c };
  }

  test('a pending legacy path the user edited since resets the attempt without writing', async () => {
    const root = tempDir('usagii-r10-pending-edit-');
    const { store, c } = await interruptedLegacyStep(root);
    writeFileSync(c, 'c-user');
    const second = makeRewindChat(root, { checkpointManager: managerOver(store) });
    const res = await second.chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 });
    expect(res.rewound).toBe(false);
    expect(res.skippedReasons?._).toBe('rewind_attempt_reset');
    // Every path the cleared attempt restored (shadow a.txt) or may have (legacy c.txt).
    expect(res.skippedFiles).toEqual(['a.txt', 'c.txt']);
    expect(readFileSync(c, 'utf8')).toBe('c-user');
  });

  test('a pending legacy path already at its snapshot counts as done on retry', async () => {
    const root = tempDir('usagii-r10-pending-ok-');
    const { store, c } = await interruptedLegacyStep(root);
    const second = makeRewindChat(root, { checkpointManager: managerOver(store) });
    const res = await second.chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 });
    expect(res.rewound).toBe(true);
    expect(readFileSync(c, 'utf8')).toBe('c0');
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('a0');
  });
});

describe('DurableChatService symbol rewind authority & exclusion', () => {
  const SRC1 = 'export function f() { return 1; }\n';
  const SRC2 = 'export function f() { return 2; }\n';

  async function capturedEdit(priv: Priv, root: string, rel: string): Promise<string> {
    const file = join(root, rel);
    writeFileSync(file, SRC1);
    await priv.checkpointManager.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: file,
    });
    writeFileSync(file, SRC2);
    return file;
  }

  function symbolChat(
    root: string,
    binding: () => Promise<unknown>,
    open?: () => Array<{ threadId: string; worktreeRoot: string }>,
  ) {
    const calls: unknown[] = [];
    const record = {
      checkpointId: 'cp',
      worktreeRoot: root,
      kind: 'blobs',
    } as unknown as CheckpointRecord;
    const manager = {
      getCheckpoint: async () => record,
      ...(open ? { listOpenRewindAttempts: async () => open() } : {}),
      rewindSymbol: async (...args: unknown[]) => {
        calls.push(args);
        return { reverted: true };
      },
    } as unknown as CheckpointManager;
    const { chat } = makeRewindChat(root, {
      worker: stubWorker({ binding }),
      checkpointManager: manager,
    });
    return { chat, calls };
  }

  test('#12 symbol rewind refuses with worktree_mismatch when the caller worktree is not the checkpoint root', async () => {
    const root = tempDir('usagii-symbol-');
    mkdirSync(join(root, 'sub'));
    const other = tempDir('usagii-symbol-other-');
    writeFileSync(join(root, 'mod.ts'), SRC1);
    const { chat, priv } = makeRewindChat(root);
    await priv.checkpointManager.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: join(root, 'mod.ts'),
    });
    writeFileSync(join(root, 'mod.ts'), SRC2);

    const reply = await chat.handleCommand({
      v: 1,
      id: 'sym-1',
      type: 'turn.rewind.symbol',
      payload: {
        threadId: THREAD,
        turnId: T1,
        filePath: 'mod.ts',
        symbolName: 'f',
        worktreePath: other,
      },
    } as never);
    expect(reply).toMatchObject({
      type: 'turn.rewind.symbol.result',
      payload: { reverted: false, reason: 'worktree_mismatch' },
    });
    expect(readFileSync(join(root, 'mod.ts'), 'utf8')).toContain('return 2');

    const inside = await chat.rewindThreadSymbol({
      threadId: THREAD,
      turnId: T1,
      filePath: 'mod.ts',
      symbolName: 'f',
      worktreePath: join(root, 'sub'),
    });
    expect(inside).toMatchObject({ reverted: true });
    expect(readFileSync(join(root, 'mod.ts'), 'utf8')).toContain('return 1');
  });

  test('symbol rewind: a nested checkout inside the root is a mismatch', async () => {
    const root = tempDir('usagii-r4-sym-nested-');
    writeFileSync(join(root, 'mod.ts'), SRC1);
    const nested = join(root, 'nested');
    mkdirSync(nested);
    git(nested, 'init', '-q', '-b', 'main');
    const { chat, priv } = makeRewindChat(root);
    await priv.checkpointManager.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: join(root, 'mod.ts'),
    });
    writeFileSync(join(root, 'mod.ts'), SRC2);
    const res = await chat.rewindThreadSymbol({
      threadId: THREAD,
      turnId: T1,
      filePath: 'mod.ts',
      symbolName: 'f',
      worktreePath: nested,
    });
    expect(res).toEqual({ reverted: false, reason: 'worktree_mismatch' });
    expect(readFileSync(join(root, 'mod.ts'), 'utf8')).toContain('return 2');
  });

  test('symbol rewind: a Linux-form worktreePath is read in the checkpoint distro', async () => {
    const root = tempDir('usagii-r4-sym-wsl-');
    const unc = '\\\\wsl.localhost\\Ubuntu\\home\\u\\repo';
    const seen: string[] = [];
    const stub = {
      getCheckpoint: async () => ({ worktreeRoot: unc }) as CheckpointRecord,
      probeGitTopLevel: async (p: string) => {
        seen.push(p);
        return { state: 'repo', top: unc };
      },
      rewindSymbol: async () => ({
        reverted: true,
        filePath: 'mod.ts',
        symbolName: 'f',
        startLine: 1,
        endLine: 1,
        unchanged: false,
      }),
    } as unknown as CheckpointManager;
    // The thread is bound to the repo in its Linux spelling (the file must lie in that folder).
    const { chat } = makeRewindChat(root, {
      checkpointManager: stub,
      worker: stubWorker({ bindingRoot: '/home/u/repo' }),
    });
    const res = await chat.rewindThreadSymbol({
      threadId: THREAD,
      turnId: T1,
      filePath: 'mod.ts',
      symbolName: 'f',
      worktreePath: '/home/u/repo/sub',
    });
    expect(res).toMatchObject({ reverted: true });
    expect(seen).toContain('\\\\wsl.localhost\\Ubuntu\\home\\u\\repo\\sub');
  });

  test('a file of the checkpoint root outside the bound subfolder is refused, with or without worktreePath', async () => {
    const root = tempDir('usagii-symbol-bound-');
    const app = join(root, 'app');
    mkdirSync(app);
    const { chat, priv } = makeRewindChat(root, { worker: stubWorker({ bindingRoot: app }) });
    const outside = await capturedEdit(priv, root, 'other.ts');

    const omitted = await chat.handleCommand({
      v: 1,
      id: 'sym-bound-1',
      type: 'turn.rewind.symbol',
      payload: { threadId: THREAD, turnId: T1, filePath: 'other.ts', symbolName: 'f' },
    } as never);
    expect(omitted).toMatchObject({
      type: 'turn.rewind.symbol.result',
      payload: { reverted: false, reason: 'worktree_mismatch' },
    });
    // worktreePath proves the checkout, not the folder: still refused.
    const withPath = await chat.rewindThreadSymbol({
      threadId: THREAD,
      turnId: T1,
      filePath: 'other.ts',
      symbolName: 'f',
      worktreePath: app,
    });
    expect(withPath).toMatchObject({ reverted: false, reason: 'worktree_mismatch' });
    expect(readFileSync(outside, 'utf8')).toBe(SRC2);
  });

  test('a file inside the bound subfolder rewinds (worktreePath omitted)', async () => {
    const root = tempDir('usagii-symbol-bound-in-');
    const app = join(root, 'app');
    mkdirSync(app);
    const { chat, priv } = makeRewindChat(root, { worker: stubWorker({ bindingRoot: app }) });
    const inside = await capturedEdit(priv, root, join('app', 'mod.ts'));
    const res = await chat.rewindThreadSymbol({
      threadId: THREAD,
      turnId: T1,
      filePath: 'app/mod.ts',
      symbolName: 'f',
    });
    expect(res).toMatchObject({ reverted: true });
    expect(readFileSync(inside, 'utf8')).toBe(SRC1);
  });

  test('a directory link inside the bound folder cannot carry the target out of it', async () => {
    const root = tempDir('usagii-symbol-bound-link-');
    const app = join(root, 'app');
    const secret = join(root, 'secret');
    mkdirSync(app);
    mkdirSync(secret);
    symlinkSync(secret, join(app, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
    const { chat, priv } = makeRewindChat(root, { worker: stubWorker({ bindingRoot: app }) });
    const target = await capturedEdit(priv, root, join('secret', 'mod.ts'));
    const res = await chat.rewindThreadSymbol({
      threadId: THREAD,
      turnId: T1,
      filePath: 'app/link/mod.ts',
      symbolName: 'f',
    });
    expect(res).toMatchObject({ reverted: false, reason: 'worktree_mismatch' });
    expect(readFileSync(target, 'utf8')).toBe(SRC2);
  });

  test('a failed binding read is refused, not treated as an unbound thread', async () => {
    const root = tempDir('usagii-symbol-binding-fail-');
    const failing = stubWorker({
      binding: async () => {
        throw new Error('worker unavailable');
      },
    });
    const { chat, priv } = makeRewindChat(root, { worker: failing });
    const file = await capturedEdit(priv, root, 'mod.ts');
    const res = await chat.rewindThreadSymbol({
      threadId: THREAD,
      turnId: T1,
      filePath: 'mod.ts',
      symbolName: 'f',
    });
    expect(res).toMatchObject({ reverted: false, reason: 'worktree_mismatch' });
    expect(readFileSync(file, 'utf8')).toBe(SRC2);
  });

  test('with no known bound folder the symbol rewind is refused before any write', async () => {
    const root = tempDir('usagii-symbol-unbound-');
    const { chat, priv } = makeRewindChat(root, { defaultWorktreeRoot: undefined });
    const file = await capturedEdit(priv, root, 'mod.ts');
    const res = await chat.rewindThreadSymbol({
      threadId: THREAD,
      turnId: T1,
      filePath: 'mod.ts',
      symbolName: 'f',
    });
    expect(res).toMatchObject({ reverted: false, reason: 'worktree_mismatch' });
    expect(readFileSync(file, 'utf8')).toBe(SRC2);
  });

  test('a rebinding while the reservation is awaited refuses', async () => {
    const root = tempDir('usagii-r11-rebind-');
    mkdirSync(join(root, 'sub'));
    mkdirSync(join(root, 'other'));
    writeFileSync(join(root, 'sub', 'mod.ts'), 'function f() {}\n');
    let reads = 0;
    const { chat, calls } = symbolChat(root, async () => {
      reads += 1;
      return {
        threadId: THREAD,
        rootPath: join(root, reads === 1 ? 'sub' : 'other'),
        distro: null,
      };
    });
    expect(
      await chat.rewindThreadSymbol({
        threadId: THREAD,
        turnId: T1,
        filePath: 'sub/mod.ts',
        symbolName: 'f',
      }),
    ).toEqual({
      reverted: false,
      reason: 'worktree_mismatch',
    });
    expect(calls).toEqual([]);
  });

  test('the bound folder is enforced again on the target resolved at the write', async () => {
    const root = tempDir('usagii-r11-write-check-');
    mkdirSync(join(root, 'sub'));
    writeFileSync(join(root, 'sub', 'mod.ts'), 'function f() {}\n');
    const { chat, calls } = symbolChat(root, async () => ({
      threadId: THREAD,
      rootPath: join(root, 'sub'),
      distro: null,
    }));
    expect(
      await chat.rewindThreadSymbol({
        threadId: THREAD,
        turnId: T1,
        filePath: 'sub/mod.ts',
        symbolName: 'f',
      }),
    ).toMatchObject({ reverted: true });
    const options = (calls[0] as unknown[])[4] as { targetAllowed: (p: string) => boolean };
    expect(options.targetAllowed(join(root, 'sub', 'mod.ts'))).toBe(true);
    expect(options.targetAllowed(join(root, 'elsewhere.ts'))).toBe(false);
  });

  test('an overlapping durable rewind attempt (another thread) refuses before restoring', async () => {
    const root = tempDir('usagii-f5-other-');
    writeFileSync(join(root, 'mod.ts'), 'function f() {}\n');
    const { chat, calls } = symbolChat(
      root,
      async () => ({ threadId: THREAD, rootPath: root, distro: null }),
      () => [{ threadId: THREAD_B, worktreeRoot: root }],
    );
    await expect(
      chat.rewindThreadSymbol({
        threadId: THREAD,
        turnId: T1,
        filePath: 'mod.ts',
        symbolName: 'f',
      }),
    ).rejects.toMatchObject({ code: 'thread_busy' });
    expect(calls).toEqual([]);
  });

  test("the thread's own unfinished full rewind also refuses; none at all restores", async () => {
    const root = tempDir('usagii-f5-self-');
    writeFileSync(join(root, 'mod.ts'), 'function f() {}\n');
    let attempts: Array<{ threadId: string; worktreeRoot: string }> = [
      { threadId: THREAD, worktreeRoot: join(tmpdir(), 'elsewhere') },
    ];
    const { chat, calls } = symbolChat(
      root,
      async () => ({ threadId: THREAD, rootPath: root, distro: null }),
      () => attempts,
    );
    const input = { threadId: THREAD, turnId: T1, filePath: 'mod.ts', symbolName: 'f' };
    await expect(chat.rewindThreadSymbol(input)).rejects.toMatchObject({ code: 'thread_busy' });
    expect(calls).toEqual([]);
    attempts = [];
    expect(await chat.rewindThreadSymbol(input)).toMatchObject({ reverted: true });
    expect(calls).toHaveLength(1);
  });
});
