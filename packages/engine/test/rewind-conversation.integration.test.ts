import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGit } from './helpers/git-repo';
import { isolatedNativeGitExec } from './helpers/isolated-git';
import { liveChat } from './helpers/live-chat';
import { indexBytes, repoWith, temps } from './helpers/snapshot-repo';

type Live = Awaited<ReturnType<typeof liveChat>>;
const open: Live[] = [];
afterEach(() => {
  while (open.length > 0) open.pop()?.close();
  temps.cleanup();
});

async function chatIn(root: string): Promise<Live> {
  const live = await liveChat({ root, git: isolatedNativeGitExec });
  open.push(live);
  return live;
}

const text = (root: string, name: string): string => readFileSync(join(root, name), 'utf8');

/** Three turns: the second edits `a.txt` and adds `new.txt`, the third edits `a.txt` again. */
async function threeTurns(root: string) {
  const live = await chatIn(root);
  const first = await live.send('first');
  live.onTurn(() => {
    writeFileSync(join(root, 'a.txt'), 'a1\n');
    writeFileSync(join(root, 'new.txt'), 'new\n');
    return [];
  });
  const second = await live.send('second');
  live.onTurn(() => {
    writeFileSync(join(root, 'a.txt'), 'a2\n');
    return [];
  });
  const third = await live.send('third');
  live.onTurn(() => []);
  return { live, first, second, third };
}

describe('rewinding files and conversation', () => {
  test('the conversation on its own is refused and changes nothing', async () => {
    const root = repoWith({ 'a.txt': 'a0\n' });
    const { live, second } = await threeTurns(root);
    const before = await live.rows();
    const result = await live.ask(
      'turn.rewind',
      { threadId: live.threadId, turnId: second, scope: 'conversation' },
      'turn.rewind.result',
    );
    expect(result).toMatchObject({
      rewound: false,
      outcome: 'refused',
      refusalReason: 'scope_not_supported',
    });
    expect(text(root, 'a.txt')).toBe('a2\n');
    expect(await live.rows()).toEqual(before);
  });

  test('every turn has a snapshot from before it, also one that changed nothing', async () => {
    const root = repoWith({ 'a.txt': 'a0\n' });
    const { live, first, second, third } = await threeTurns(root);
    const { turnIds } = await live.ask(
      'checkpoint.list',
      { threadId: live.threadId },
      'checkpoint.list.result',
    );
    expect(new Set(turnIds)).toEqual(new Set([first, second, third]));
  });

  test('files only: the conversation and the agent session stay', async () => {
    const root = repoWith({ 'a.txt': 'a0\n' });
    const { live, second } = await threeTurns(root);
    const { threadId } = live;
    const before = (await live.rows()).filter((r) => r.kind === 'turn.started').length;
    const result = await live.ask(
      'turn.rewind',
      { threadId, turnId: second },
      'turn.rewind.result',
    );
    expect(result).toMatchObject({
      outcome: 'completed',
      scope: 'code',
      removedFiles: ['new.txt'],
    });
    expect(result.restoredPrompt).toBeUndefined();
    expect(text(root, 'a.txt')).toBe('a0\n');
    expect((await live.rows()).filter((r) => r.kind === 'turn.started')).toHaveLength(before);
    await live.send('fourth');
    expect(live.agentTurns.at(-1)?.resumeSessionId).toBe('session-1');
  });

  test('both: later turns leave the chat, the prompt comes back, the agent starts afresh', async () => {
    const root = repoWith({ 'a.txt': 'a0\n' });
    const { live, first, second } = await threeTurns(root);
    const { threadId } = live;
    const index = indexBytes(root);
    const result = await live.ask(
      'turn.rewind',
      { threadId, turnId: second, scope: 'both' },
      'turn.rewind.result',
    );
    expect(result).toMatchObject({ outcome: 'completed', scope: 'both', turnsIncluded: 2 });
    expect(result.restoredPrompt).toEqual({ prompt: 'second', parts: [] });
    expect(text(root, 'a.txt')).toBe('a0\n');
    expect(existsSync(join(root, 'new.txt'))).toBe(false);
    expect(indexBytes(root)).toEqual(index);
    const shown = (await live.rows()).filter((r) => r.kind === 'turn.started');
    expect(shown.map((r) => r.turnId)).toEqual([first]);

    await live.send('second, better');
    const turn = live.agentTurns.at(-1);
    expect(turn?.resumeSessionId).toBeUndefined();
    expect(turn?.sessionId).not.toBe('session-1');
    expect(turn?.handoffPrefix).toContain('reply to first');
    expect(turn?.handoffPrefix).not.toContain('reply to second');
    expect(turn?.handoffPrefix).not.toContain('third');
    // The turn after it resumes the new session as usual, without another replay.
    await live.send('and on');
    expect(live.agentTurns.at(-1)).toMatchObject({ resumeSessionId: turn?.sessionId });
    expect(live.agentTurns.at(-1)?.handoffPrefix).toBeUndefined();
  });

  test('the prompt is left out when the caller does not want it', async () => {
    const root = repoWith({ 'a.txt': 'a0\n' });
    const { live, second } = await threeTurns(root);
    const result = await live.ask(
      'turn.rewind',
      {
        threadId: live.threadId,
        turnId: second,
        scope: 'both',
        restorePromptToComposer: false,
      },
      'turn.rewind.result',
    );
    expect(result.outcome).toBe('completed');
    expect(result.restoredPrompt).toBeUndefined();
  });

  test('rewinding the first turn leaves an empty conversation to go on from', async () => {
    const root = repoWith({ 'a.txt': 'a0\n' });
    const { live, first } = await threeTurns(root);
    const { threadId } = live;
    await live.ask('turn.rewind', { threadId, turnId: first, scope: 'both' }, 'turn.rewind.result');
    expect((await live.rows()).filter((r) => r.kind === 'turn.started')).toHaveLength(0);
    await live.send('start over');
    const turn = live.agentTurns.at(-1);
    expect(turn?.resumeSessionId).toBeUndefined();
    expect(JSON.stringify([turn?.handoffPrefix, turn?.context])).not.toContain('reply to');
    // Nothing had to be replayed, so the next message stays in the session just started.
    await live.send('and on');
    expect(live.agentTurns.at(-1)).toMatchObject({ resumeSessionId: turn?.sessionId });
    expect(live.agentTurns.at(-1)?.handoffPrefix).toBeUndefined();
  });

  test('undo brings the files, the turns and the undo offer back in line', async () => {
    const root = repoWith({ 'a.txt': 'a0\n' });
    const { live, second, third } = await threeTurns(root);
    const { threadId } = live;
    // Work of the user after the last turn is part of what an undo brings back.
    writeFileSync(join(root, 'mine.txt'), 'mine\n');
    const rewound = await live.ask(
      'turn.rewind',
      { threadId, turnId: second, scope: 'both' },
      'turn.rewind.result',
    );
    expect(existsSync(join(root, 'mine.txt'))).toBe(false);
    const offered = await live.ask('checkpoint.list', { threadId }, 'checkpoint.list.result');
    expect(offered.undo).toEqual({ undoId: rewound.undoId ?? '', turnId: second, scope: 'both' });

    const undone = await live.ask('turn.rewind.undo', { threadId }, 'turn.rewind.undo.result');
    expect(undone).toMatchObject({ undone: true, targetTurnId: second, scope: 'both' });
    expect(text(root, 'a.txt')).toBe('a2\n');
    expect(text(root, 'new.txt')).toBe('new\n');
    expect(text(root, 'mine.txt')).toBe('mine\n');
    const shown = (await live.rows()).filter((r) => r.kind === 'turn.started');
    expect(shown.map((r) => r.turnId)).toContain(third);
    const after = await live.ask('checkpoint.list', { threadId }, 'checkpoint.list.result');
    expect(after.undo).toBeUndefined();
    expect(after.turnIds).toContain(second);
    const again = await live.ask('turn.rewind.undo', { threadId }, 'turn.rewind.undo.result');
    expect(again).toMatchObject({ undone: false, refusalReason: 'nothing_to_undo' });

    await live.send('go on');
    expect(live.agentTurns.at(-1)?.handoffPrefix).toContain('reply to third');
  });

  test('a rewind cannot be undone once another turn has started', async () => {
    const root = repoWith({ 'a.txt': 'a0\n' });
    const { live, second } = await threeTurns(root);
    const { threadId } = live;
    await live.ask('turn.rewind', { threadId, turnId: second }, 'turn.rewind.result');
    await live.send('other work');
    const undone = await live.ask('turn.rewind.undo', { threadId }, 'turn.rewind.undo.result');
    expect(undone).toMatchObject({ undone: false, outcome: 'refused' });
    expect(text(root, 'a.txt')).toBe('a0\n');
  });

  test('deleting the thread removes its snapshots from the repository', async () => {
    const root = repoWith({ 'a.txt': 'a0\n' });
    const { live } = await threeTurns(root);
    const refs = (): string => runGit(root, 'for-each-ref', 'refs/usagii-checkpoints');
    expect(refs()).toContain(live.threadId);
    await live.ask('thread.delete', { threadId: live.threadId }, 'thread.accepted');
    for (let i = 0; i < 200 && refs() !== ''; i += 1) await Bun.sleep(10);
    expect(refs()).toBe('');
  });

  test('a folder without Git keeps its own copies outside the folder', async () => {
    const root = temps.make('usagii-plain-');
    writeFileSync(join(root, 'a.txt'), 'a0\n');
    const live = await chatIn(root);
    await live.send('hello');
    expect(existsSync(join(root, '.usagii'))).toBe(false);
    expect(existsSync(join(root, '.git'))).toBe(false);
  });
});
