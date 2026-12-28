import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { runMigrations } from '../src/db/migrations';
import { MIGRATIONS } from '../src/db/migrations/index';
import { createThreadOpsStore } from '../src/db/thread-ops-store';
import { createTurnStore } from '../src/db/turn-store';
import { plainReplyText, REPLY_PREVIEW_CHARS, replyPreview } from '../src/threads/reply-preview';

const OWNER = 'owner-1';

function setup() {
  const db = new Database(':memory:');
  runMigrations(db, MIGRATIONS);
  let clock = 1_700_000_000_000;
  const now = () => ++clock;
  return { turns: createTurnStore(db, now), ops: createThreadOpsStore(db, now) };
}

type Turns = ReturnType<typeof setup>['turns'];

async function reply(turns: Turns, threadId: string, n: number, pieces: readonly string[]) {
  const { turnId } = await turns.startTurn({
    principalId: OWNER,
    threadId,
    commandId: `start-${n}`,
    prompt: `question ${n}`,
    presetId: 'builder',
    route: 'fake',
  });
  let startByte = 0;
  for (const [i, text] of pieces.entries()) {
    await turns.appendText({
      principalId: OWNER,
      threadId,
      turnId,
      commandId: `text-${n}-${i}`,
      startByte,
      text,
    });
    startByte += Buffer.byteLength(text, 'utf8');
  }
  await turns.finishTurn({
    principalId: OWNER,
    threadId,
    turnId,
    commandId: `finish-${n}`,
    status: 'completed',
    needsReview: false,
    reason: 'completed',
    usage: { inputCount: 1, outputCount: 1 },
  });
}

describe('thread.list lastReply', () => {
  test('gives the start of the newest reply, and leaves the field out before any reply', async () => {
    const { turns, ops } = setup();
    const a = await turns.createThread({ principalId: OWNER, title: 'A', commandId: 'c-1' });
    const b = await turns.createThread({ principalId: OWNER, title: 'B', commandId: 'c-2' });
    await reply(turns, a.threadId, 1, ['An old answer.']);
    await reply(turns, a.threadId, 2, ['**Sure.** ', 'The fix is in `parser.ts`', ' now.']);

    const items = ops.listThreads({ principalId: OWNER, cursor: null, limit: 50 }).items;
    const byId = new Map(items.map((item) => [item.threadId, item]));
    expect(byId.get(a.threadId)?.lastReply).toBe('Sure. The fix is in parser.ts now.');
    expect(byId.get(b.threadId)).not.toHaveProperty('lastReply');
  });
});

describe('thread.list outcomeAt', () => {
  test('is the time the last turn ended, and pinning does not move it', async () => {
    const { turns, ops } = setup();
    const { threadId } = await turns.createThread({
      principalId: OWNER,
      title: 'A',
      commandId: 'c-1',
    });
    const item = () => ops.listThreads({ principalId: OWNER, cursor: null, limit: 50 }).items[0];
    expect(item()).not.toHaveProperty('outcomeAt');
    await reply(turns, threadId, 1, ['Done.']);
    const before = item();
    expect(before?.reviewStatus).toBe('completed');
    expect(before?.outcomeAt).toBeGreaterThan(before?.updatedAt ?? Number.POSITIVE_INFINITY);

    ops.pinThread({ principalId: OWNER, threadId, pinned: true, commandId: 'pin-1' });
    expect(item()?.updatedAt).toBeGreaterThan(before?.updatedAt ?? Number.POSITIVE_INFINITY);
    expect(item()?.outcomeAt).toBe(before?.outcomeAt);

    await turns.startTurn({
      principalId: OWNER,
      threadId,
      commandId: 'start-2',
      prompt: 'again',
      presetId: 'builder',
      route: 'fake',
    });
    expect(item()?.reviewStatus).toBe('running');
    expect(item()).not.toHaveProperty('outcomeAt');
  });
});

describe('replyPreview', () => {
  test('drops Markdown marks, code blocks and links, and folds white space', () => {
    expect(plainReplyText('## Plan\n\n- Read [the docs](https://x.test)\n- Run `bun test`')).toBe(
      'Plan Read the docs Run bun test',
    );
    expect(plainReplyText('Here:\n```ts\nconst a = 1;\n```\nDone, _mostly_.')).toBe(
      'Here: Done, mostly.',
    );
    expect(replyPreview('```\nonly code\n```')).toBeNull();
    expect(replyPreview(null)).toBeNull();
  });

  test('matches code-fence characters and lengths', () => {
    expect(plainReplyText('Before\n~~~ts\nconst a = 1;\n~~~\nAfter')).toBe('Before After');
    expect(plainReplyText('Before\n````text\n```\nstill code\n````\nAfter')).toBe('Before After');
    expect(plainReplyText('Before\n> ```ts\n> const a = 1;\n> ```\nAfter')).toBe('Before After');
    expect(plainReplyText('Before\n```ts\nunfinished code')).toBe('Before');
  });

  test('cuts a long reply to the preview length with an ellipsis', () => {
    const preview = replyPreview('word '.repeat(100)) ?? '';
    expect(Array.from(preview).length).toBeLessThanOrEqual(REPLY_PREVIEW_CHARS);
    expect(preview.endsWith('…')).toBe(true);
  });
});
