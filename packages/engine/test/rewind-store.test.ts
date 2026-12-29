import { afterEach, describe, expect, test } from 'bun:test';
import { createCheckpointStore } from '../src/db/checkpoint-store';
import { createContextStore } from '../src/db/context-store';
import { createTurnStore } from '../src/db/turn-store';
import { visibleTurnSql } from '../src/db/visible-turns';
import { maybeSpillToolOutput, searchArtifact } from '../src/tools/artifact-spiller';
import { memoryWorker } from './helpers/memory-worker';

const OWNER = 'principal-1';
const ROOT = 'C:\\work';
const open: { close(): void }[] = [];
afterEach(() => {
  while (open.length > 0) open.pop()?.close();
});

/** A chat with three turns; `rewind` goes back to one of them. */
async function chat() {
  const { db } = memoryWorker();
  open.push(db);
  let last = 0;
  const now = (): number => ++last;
  const turnStore = createTurnStore(db, now);
  const checkpoints = createCheckpointStore(db, now);
  const context = createContextStore(db, now);
  const { threadId } = await turnStore.createThread({
    principalId: OWNER,
    title: 't',
    commandId: 'c-0',
  });
  const turns: string[] = [];
  for (const n of [1, 2, 3]) {
    const { turnId } = await turnStore.startTurn({
      principalId: OWNER,
      threadId,
      commandId: `c-${n}`,
      prompt: `turn ${n}`,
      presetId: 'builder',
      route: 'acp',
    });
    db.query("UPDATE turn SET status = 'completed' WHERE turn_id = ?1").run(turnId);
    turns.push(turnId);
  }
  const shown = (): string[] =>
    db
      .query<{ turn_id: string }, []>(
        `SELECT turn_id FROM turn WHERE ${visibleTurnSql(db, 'turn_id')} ORDER BY ordinal`,
      )
      .all()
      .map((row) => row.turn_id);
  const rewind = (from: number, undo: string | null, scope: 'code' | 'both' = 'both') => {
    const targetTurnId = turns[from] ?? '';
    if (undo) {
      db.query(
        `INSERT INTO turn_checkpoints (checkpoint_id, thread_id, turn_id, worktree_root, kind,
           untracked_complete, created_at, purpose)
         VALUES (?1, ?2, ?1, ?3, 'blobs', 1, ?4, 'pre_rewind_undo')`,
      ).run(undo, threadId, ROOT, now());
    }
    return checkpoints.recordRewind({
      id: crypto.randomUUID(),
      threadId,
      targetTurnId,
      scope,
      worktreeRoot: ROOT,
      undoCheckpointId: undo,
      checkpointIds: [],
      hiddenTurnIds: checkpoints.listTurnsFrom({ threadId, turnId: targetTurnId }),
      rewoundByTurnId: targetTurnId,
    });
  };
  const undoable = () => checkpoints.getUndoableRewind({ threadId })?.targetTurnId ?? null;
  return { db, checkpoints, context, threadId, turns, shown, rewind, undoable };
}

describe('RewindStore', () => {
  test('a rewind hides its turns and an undo shows them, one rewind at a time', async () => {
    const { checkpoints, turns, shown, rewind } = await chat();
    const first = rewind(2, 'u-1');
    const second = rewind(1, 'u-2');
    expect(shown()).toEqual(turns.slice(0, 1));
    // The turn the first rewind hid is still hidden by it.
    expect(checkpoints.markRewindUndone({ id: second.id })).toBe(true);
    expect(shown()).toEqual(turns.slice(0, 2));
    expect(checkpoints.markRewindUndone({ id: first.id })).toBe(true);
    expect(checkpoints.markRewindUndone({ id: first.id })).toBe(false);
    expect(shown()).toEqual(turns);
  });

  test('the stored output of a hidden turn cannot be searched until the rewind is undone', async () => {
    const { db, checkpoints, threadId, turns, rewind } = await chat();
    const { artifactId = '' } = maybeSpillToolOutput({
      db,
      threadId,
      turnId: turns[2],
      toolName: 'terminal_exec',
      rawText: 'a walrus in the build log\n'.repeat(2_000),
      exitCode: 1,
    });
    const search = () => searchArtifact({ db, threadId, artifactId, query: 'walrus' });
    expect(search().ok).toBe(true);
    const { id } = rewind(2, 'u-1');
    expect(search()).toMatchObject({ ok: false, error: 'artifact_not_found' });
    checkpoints.markRewindUndone({ id });
    expect(search().ok).toBe(true);
  });

  test('files only hides nothing; without an undo snapshot there is nothing to undo', async () => {
    const { turns, shown, rewind, undoable } = await chat();
    rewind(1, 'u-1', 'code');
    expect(shown()).toEqual(turns);
    expect(undoable()).toBe(turns[1] ?? '');
    rewind(0, null, 'code');
    expect(undoable()).toBeNull();
  });

  test('a turn in the folder ends the undo window, and hidden turns stay hidden', async () => {
    const { checkpoints, turns, shown, rewind, undoable } = await chat();
    rewind(1, 'u-1');
    const expire = (worktreeRoots: string[]) => checkpoints.expireRewinds({ worktreeRoots });
    expect(expire(['C:\\else'])).toBe(0);
    expect(undoable()).toBe(turns[1] ?? '');
    expect(expire([ROOT])).toBe(1);
    expect(undoable()).toBeNull();
    expect(shown()).toEqual(turns.slice(0, 1));
  });

  test('a summary that holds a hidden turn is not used', async () => {
    const { checkpoints, context, threadId, turns, rewind } = await chat();
    const summary = (upToTurnId: string, id: string) =>
      context.saveCompactionCheckpoint({
        id,
        threadId,
        upToTurnId,
        summaryMd: id,
        tokenCount: 1,
        sourceTokens: 1,
        modelUsed: null,
      });
    summary(turns[0] ?? '', 's-1');
    summary(turns[1] ?? '', 's-2');
    const used = () => context.getLatestCompactionCheckpoint({ threadId })?.id;
    expect(used()).toBe('s-2');
    const { id } = rewind(1, 'u-1');
    expect(used()).toBe('s-1');
    checkpoints.markRewindUndone({ id });
    expect(used()).toBe('s-2');
  });

  test('an expired rewind cannot be marked undone', async () => {
    const { checkpoints, rewind } = await chat();
    const { id } = rewind(1, 'u-1');
    checkpoints.expireRewinds({ worktreeRoots: [ROOT] });
    expect(checkpoints.markRewindUndone({ id })).toBe(false);
  });
});
