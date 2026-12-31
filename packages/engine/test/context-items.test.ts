import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type ContextItem, serializeUserTurnEnvelope } from '@usagii/shared';
import type { AdapterEvent } from '../src/adapters/contract';
import { previewOf, readTurnImages, toolText } from '../src/context/context-item-text';
import { createContextExclusionStore } from '../src/db/context-exclusion-store';
import { SessionReadHashTracker } from '../src/tools/read-hashes';
import { readRecallEvent, recallThreadHistory } from '../src/tools/recall-history';
import { liveChat } from './helpers/live-chat';
import { temps } from './helpers/snapshot-repo';

type Live = Awaited<ReturnType<typeof liveChat>>;
const open: Live[] = [];
afterEach(() => {
  while (open.length > 0) open.pop()?.close();
  temps.cleanup();
});

const LOG = 'needle '.repeat(4_000);
/** The agent runs one command with a long output. */
const longCommand = (id: string, summary = LOG): AdapterEvent[] => [
  {
    kind: 'tool_call',
    sessionId: 's',
    toolCallId: id,
    ordinal: 0,
    title: `run ${id}`,
    toolKind: 'execute',
    status: 'pending',
    paths: ['src/a.ts'],
  },
  {
    kind: 'tool_call_update',
    sessionId: 's',
    toolCallId: id,
    ordinal: 1,
    status: 'completed',
    summary,
  },
];

/** A chat in a plain folder whose first turn ran a command and whose second is plain talk. */
async function chat(readHashTracker = new SessionReadHashTracker()) {
  const root = temps.make('usagii-items-');
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src/a.ts'), 'a\n');
  const live = await liveChat({ root, readHashTracker });
  open.push(live);
  live.onTurn(() => longCommand('tc-1'));
  await live.send('build it');
  live.onTurn(() => []);
  await live.send('thanks');
  const { contextItems } = live.chat;
  const { threadId } = live;
  const items = async () => (await contextItems.list(threadId)).items;
  const find = async (match: Partial<ContextItem>): Promise<ContextItem> => {
    const found = (await items()).find((i) =>
      Object.entries(match).every(([k, v]) => i[k as keyof ContextItem] === v),
    );
    if (!found) throw new Error(`no item ${JSON.stringify(match)}`);
    return found;
  };
  const exclude = (item: ContextItem, options: Record<string, unknown> = {}) =>
    contextItems.exclude({
      threadId,
      eventId: item.eventId,
      partKey: item.partKey,
      recallPolicy: 'allow_recall',
      forceUnpin: false,
      confirmRootGoal: false,
      applyNow: false,
      ...options,
    });
  return { live, root, contextItems, threadId, items, find, exclude };
}

const events = (live: Live) =>
  live.db.query('SELECT event_id, kind, payload_json FROM event_log ORDER BY seq').all();

describe('context items', () => {
  test('lists what the conversation is made of, oldest first', async () => {
    const { items } = await chat();
    const list = await items();
    expect(list.map((i) => i.kind)).toEqual(['prompt', 'tool', 'reply', 'prompt', 'reply']);
    expect(list.map((i) => i.rootGoal)).toEqual([true, false, false, false, false]);
    expect(list[1]).toMatchObject({ label: 'run tc-1', pinned: false, exclusion: null });
    expect(list[1]?.tokens).toBeGreaterThan(3_000);
  });

  test('previews the start of one item, never the whole of a long one', async () => {
    const { contextItems, threadId, find } = await chat();
    const preview = async (match: Partial<ContextItem>) => {
      const { eventId, partKey } = await find(match);
      return contextItems.preview({ threadId, eventId, partKey });
    };
    const log = await preview({ kind: 'tool' });
    expect(log.text).toBe(LOG.slice(0, 600).trimEnd());
    expect(log.length).toBe(LOG.trim().length);
    expect(await preview({ kind: 'prompt', rootGoal: true })).toMatchObject({
      text: 'build it',
      length: 8,
    });
    expect(await contextItems.preview({ threadId, eventId: 'missing', partKey: '' })).toMatchObject(
      { text: '', length: 0 },
    );
  });

  test('a preview reads a stored output, and does not cut a character in half', () => {
    const calls = [{ command: 'cat a.log' }, { outputRef: { digest: 'd1', byteLength: 9_000 } }];
    expect(toolText(calls)).toEqual({ text: 'cat a.log', outputDigest: 'd1' });
    // The newest output wins, wherever it is kept.
    expect(toolText([{ output: 'old' }, ...calls])).toEqual({
      text: 'cat a.log',
      outputDigest: 'd1',
    });
    expect(toolText([...calls, { output: 'new' }])).toEqual({ text: 'cat a.log\n\nnew' });
    expect(previewOf(`${'a'.repeat(599)}\u{1F600}tail`)).toEqual({
      text: 'a'.repeat(599),
      length: 605,
    });
  });

  test('asks for the pictures of a few turns at a time', async () => {
    let now = 0;
    let most = 0;
    const ids = Array.from({ length: 30 }, (_, n) => `t${n}`);
    const images = await readTurnImages(ids, async (id) => {
      now += 1;
      most = Math.max(most, now);
      await Promise.resolve();
      now -= 1;
      return [{ ordinal: 0, label: id }];
    });
    expect(most).toBe(8);
    expect([...images.keys()]).toEqual(ids);
    expect(images.get('t29')?.[0]?.label).toBe('t29');
  });

  test('prune, start again, restore: the agent sees the stub, then the exact item', async () => {
    const { live, contextItems, threadId, find, exclude } = await chat();
    const stored = events(live);
    const pruned = await exclude(await find({ kind: 'tool' }), { applyNow: true });
    // The running agent still remembers it, and the reply says so.
    expect(pruned).toMatchObject({
      outcome: 'excluded',
      state: 'active',
      appliedMode: 'pending_reseed',
    });
    await live.send('still the same session');
    expect(live.agentTurns.at(-1)?.resumeSessionId).toBe('session-1');
    expect((await contextItems.list(threadId)).appliedMode).toBe('pending_reseed');

    await contextItems.reseed(threadId);
    expect((await contextItems.list(threadId)).appliedMode).toBe('next_turn');
    await live.send('go on');
    const turn = live.agentTurns.at(-1);
    expect(turn?.resumeSessionId).toBeUndefined();
    expect(turn?.handoffPrefix).toContain('[Pruned by user — ~');
    expect(turn?.handoffPrefix).toContain('run tc-1 (completed)');
    expect(turn?.handoffPrefix).not.toContain('needle');

    const item = await find({ kind: 'tool' });
    const back = await contextItems.restore({ threadId, eventId: item.eventId, partKey: '' });
    expect(back).toMatchObject({ outcome: 'restored', appliedMode: 'pending_reseed' });
    await contextItems.reseed(threadId);
    await live.send('and now');
    expect(live.agentTurns.at(-1)?.handoffPrefix).toContain('needle needle');
    // The journal is the same as before, only longer.
    expect(events(live).slice(0, stored.length)).toEqual(stored);
  });

  test('pinned items and the first message need an explicit yes', async () => {
    const { live, threadId, find, exclude } = await chat();
    const goal = await find({ rootGoal: true });
    expect(await exclude(goal)).toMatchObject({ outcome: 'refused', refusalReason: 'root_goal' });
    expect(await exclude(goal, { confirmRootGoal: true })).toMatchObject({ outcome: 'excluded' });

    const reply = (await find({ kind: 'reply' })) as ContextItem;
    await live.worker.contextOp('saveContextPin', {
      id: 'pin-1',
      threadId,
      kind: 'message',
      target: `turn:${reply.turnId}:assistant`,
      tokenCount: 3,
      createdAt: 1,
    });
    const pinned = await find({ kind: 'reply', pinned: true });
    expect(await exclude(pinned)).toMatchObject({ outcome: 'refused', refusalReason: 'pinned' });
    expect(await exclude(pinned, { forceUnpin: true })).toMatchObject({ outcome: 'excluded' });
    expect((await find({ eventId: pinned.eventId })).pinned).toBe(false);
  });

  test('while the cache is warm a small item waits, and goes when the harness changes', async () => {
    const { live, threadId, contextItems, find, exclude } = await chat();
    const small = await find({ kind: 'reply' });
    const staged = await exclude(small);
    expect(staged).toMatchObject({ state: 'staged', appliedMode: 'next_turn' });
    expect(staged.impact?.recommendation).toBe('stage_for_cold');
    expect((await contextItems.list(threadId)).stagedTokens).toBeGreaterThanOrEqual(0);

    await live.send('more', 'opencode');
    expect((await find({ eventId: small.eventId })).exclusion?.state).toBe('staged');
    await live.send('now another agent', 'gemini-cli');
    expect((await find({ eventId: small.eventId })).exclusion?.state).toBe('active');
    expect(live.agentTurns.at(-1)?.handoffPrefix).toContain('Pruned by user');
    expect(live.agentTurns.at(-1)?.handoffPrefix).not.toContain('reply to build it');
  });

  test('staged items go when the cache has expired, without interrupting the agent', async () => {
    const { live, contextItems, threadId, find, exclude } = await chat();
    const small = await find({ kind: 'reply' });
    await exclude(small);
    // As if the last turn was long ago.
    const trigger = live.db
      .query<{ sql: string; name: string }, []>(
        "SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'event_log' AND sql LIKE '%UPDATE%'",
      )
      .all();
    for (const { name } of trigger) live.db.run(`DROP TRIGGER ${name}`);
    live.db.run('UPDATE event_log SET created_at = 1');
    await live.send('the next morning');
    expect((await find({ eventId: small.eventId })).exclusion?.state).toBe('active');
    expect(live.agentTurns.at(-1)?.resumeSessionId).toBe('session-1');
    expect((await contextItems.list(threadId)).appliedMode).toBe('pending_reseed');
  });

  test('an item is found again by recall unless the user blocked that', async () => {
    const { live, threadId, find, exclude } = await chat();
    const recall = (query: string) => recallThreadHistory({ db: live.db, threadId, query }).content;
    const tool = await find({ kind: 'tool' });
    await exclude(tool, { applyNow: true });
    expect(recall('needle')).toContain('needle');
    await exclude(await find({ kind: 'tool' }), { applyNow: true, recallPolicy: 'block_recall' });
    expect(recall('needle')).not.toContain('needle');
    const { seq } = live.db
      .query<{ seq: number }, [string]>('SELECT seq FROM event_log WHERE event_id = ?1')
      .get(tool.eventId) ?? { seq: 0 };
    expect(readRecallEvent({ db: live.db, threadId, eventId: seq })).toBeNull();
  });

  test('blocking the lookup of a pruned item changes nothing else about it', async () => {
    const { live, threadId, contextItems, find, exclude } = await chat();
    // The first message needs a confirmation to be pruned, and none to be blocked after that.
    const goal = await find({ rootGoal: true });
    await exclude(goal, { confirmRootGoal: true, applyNow: true });
    expect(await exclude(goal, { recallPolicy: 'block_recall' })).toMatchObject({
      outcome: 'excluded',
      state: 'active',
    });
    const store = createContextExclusionStore(live.db, () => 1);
    const { eventId, partKey } = await find({ kind: 'reply' });
    const staged = { threadId, eventId, partKey, state: 'staged', tokenSavedEst: 5 } as const;
    store.putContextExclusion({ ...staged, recallPolicy: 'allow_recall', unpinned: true });
    await contextItems.exclude({
      ...{ threadId, eventId, partKey, recallPolicy: 'block_recall' },
      ...{ forceUnpin: false, confirmRootGoal: false, applyNow: false },
    });
    expect(store.listContextExclusions({ threadId })).toMatchObject([
      { eventId, state: 'staged', recallPolicy: 'block_recall', unpinned: true },
      { eventId: goal.eventId, recallPolicy: 'block_recall' },
    ]);
  });

  test('recall shows none of a message whose blocked attachment it cannot find', async () => {
    const { live, threadId, find } = await chat();
    const { eventId, label } = await find({ kind: 'prompt' });
    const { seq } = live.db
      .query<{ seq: number }, [string]>('SELECT seq FROM event_log WHERE event_id = ?1')
      .get(eventId) ?? { seq: 0 };
    const recall = () => readRecallEvent({ db: live.db, threadId, eventId: seq })?.text ?? '';
    expect(recall()).toContain(label);
    const store = createContextExclusionStore(live.db, () => 1);
    const block = (tokenSavedEst: number) =>
      store.putContextExclusion({
        threadId,
        eventId,
        partKey: 'ref:0',
        state: 'active',
        recallPolicy: 'block_recall',
        unpinned: false,
        tokenSavedEst,
      });
    block(5);
    // Pruning it again keeps one row, with the newer estimate.
    expect(block(9).tokenSavedEst).toBe(9);
    expect(store.listContextExclusions({ threadId })).toHaveLength(1);
    expect(recall()).not.toContain(label);
    expect(recall()).toContain('~9 tokens omitted');
  });

  test('a file read again after its item was pruned is sent in full', async () => {
    const tracker = new SessionReadHashTracker();
    const { root, threadId, find, exclude } = await chat(tracker);
    const content = 'export const value = 1;\n'.repeat(60);
    const read = (filePath: string) =>
      tracker.read({ threadId, filePath: join(root, filePath), content, turnId: 1 }).mode;
    read('src/a.ts');
    read('src/b.ts');
    expect(read('src/a.ts')).toBe('unchanged');
    await exclude(await find({ kind: 'tool' }), { applyNow: true });
    expect(read('src/a.ts')).toBe('full');
    expect(read('src/b.ts')).toBe('unchanged');
  });

  test('a summary leaves out what was waiting to be pruned, and the item is pruned from then on', async () => {
    const { live, threadId, find, exclude } = await chat();
    const reply = await find({ kind: 'reply' });
    await exclude(reply);
    await exclude(await find({ kind: 'tool' }));
    for (const n of [3, 4, 5]) await live.send(`turn ${n}`);
    const state = async () => (await find({ eventId: reply.eventId })).exclusion?.state;
    expect(await state()).toBe('staged');
    expect((await live.chat.runManualCompaction(threadId)).compacted).toBe(true);
    expect(await state()).toBe('active');
    const { summary_md } = live.db
      .query<{ summary_md: string }, []>('SELECT summary_md FROM compaction_checkpoints')
      .get() ?? { summary_md: '' };
    expect(summary_md).toContain('build it');
    expect(summary_md).not.toContain('reply to build it');
    expect(summary_md).not.toContain('needle');
  });

  test('a conversation rewind ends exclusions after it, and its undo brings them back', async () => {
    const { live, threadId, find, exclude, items } = await chat();
    const later = (await items()).at(-1) as ContextItem;
    await exclude(later, { applyNow: true });
    await exclude(await find({ kind: 'tool' }), { applyNow: true });
    const states = () =>
      live.db
        .query<{ event_id: string; live: number }, []>(
          'SELECT event_id, restored_at IS NULL AS live FROM context_exclusions ORDER BY created_at',
        )
        .all()
        .map((r) => r.live);
    expect(states()).toEqual([1, 1]);
    await live.manager.completeRewind(threadId, later.turnId ?? '', [], {
      scope: 'both',
      hiddenTurnIds: [later.turnId ?? ''],
      undoCheckpointId:
        (await live.manager.captureUndoForLegacy({
          threadId,
          targetTurnId: later.turnId ?? '',
          worktreeRoot: temps.make('undo-'),
          paths: [],
        })) ?? '',
    });
    expect(states()).toEqual([0, 1]);
    await live.manager.undoRewind(threadId);
    expect(states()).toEqual([1, 1]);
  });

  test('excluding a whole prompt after an attachment keeps cumulative savings in list totals', async () => {
    const { live, contextItems, threadId, find, exclude } = await chat();
    const prompt = serializeUserTurnEnvelope({
      pills: [
        {
          prefix: '!',
          kind: 'file',
          ref: '!file:src/big.ts',
          content: 'export const x = 1;\n'.repeat(200),
        },
      ],
      prompt: 'review this attached file carefully',
    });
    await live.send(prompt);
    const attachment = await find({ partKey: 'ref:0' });
    const parent = await find({ eventId: attachment.eventId, partKey: '' });
    const fileTokens = async () => (await live.chat.contextItems.list(threadId)).fileTokens;
    expect(await fileTokens()).toBe(attachment.tokens);
    await exclude(attachment, { applyNow: true });
    expect(await fileTokens()).toBe(0);
    const afterChild = await contextItems.list(threadId);
    expect(afterChild.prunedTokens).toBeGreaterThan(0);

    await exclude(parent, { applyNow: true });
    const afterParent = await contextItems.list(threadId);
    expect(afterParent.prunedTokens).toBeGreaterThan(afterChild.prunedTokens);
    expect(afterParent.reseedTokens).toBeLessThan(afterChild.reseedTokens);
    expect(afterParent.reseedTokens).toBe(
      Math.max(0, afterParent.totalTokens - afterParent.prunedTokens),
    );
  });

  test('later compactions carry forward earlier still-pinned items and drop unpinned ones', async () => {
    const { live, threadId, find } = await chat();
    const reply = await find({ kind: 'reply' });
    await live.worker.contextOp('saveContextPin', {
      id: 'pin-early',
      threadId,
      kind: 'message',
      target: `turn:${reply.turnId}:assistant`,
      tokenCount: 4,
      createdAt: 1,
    });
    const latestSummary = () =>
      live.db
        .query<{ summary_md: string }, []>(
          'SELECT summary_md FROM compaction_checkpoints ORDER BY rowid DESC LIMIT 1',
        )
        .get()?.summary_md ?? '';
    const trailingHeading = '### Pinned Plan & Decisions (Verbatim)';
    for (const n of [3, 4, 5]) await live.send(`turn ${n}`);
    expect((await live.chat.runManualCompaction(threadId)).compacted).toBe(true);
    const first = latestSummary();
    expect(first.match(/reply to build it/g)?.length).toBe(1);
    expect(first.slice(first.lastIndexOf(trailingHeading))).toContain('reply to build it');

    for (const n of [6, 7, 8, 9]) await live.send(`turn ${n}`);
    expect((await live.chat.runManualCompaction(threadId)).compacted).toBe(true);
    const second = latestSummary();
    expect(second.match(/reply to build it/g)?.length).toBe(1);
    expect(second.slice(second.lastIndexOf(trailingHeading))).toContain('reply to build it');

    live.db.query('DELETE FROM context_pins WHERE id = ?1').run('pin-early');
    for (const n of [10, 11, 12, 13]) await live.send(`turn ${n}`);
    expect((await live.chat.runManualCompaction(threadId)).compacted).toBe(true);
    const third = latestSummary();
    expect(third).not.toContain('reply to build it');
    expect(third).not.toContain(trailingHeading);
  });

  test('second compaction preserves Turn 1 root goal in Stage 1 snapshot and deduplicates verbatim pins', async () => {
    const { deduplicatePinnedContextMessages } = await import('../src/context/handoff-helpers');
    const { live, threadId } = await chat();
    for (const n of [3, 4, 5, 6, 7]) await live.send(`step ${n}`);
    expect((await live.chat.runManualCompaction(threadId)).compacted).toBe(true);
    for (const n of [8, 9, 10, 11]) await live.send(`later ${n}`);
    expect((await live.chat.runManualCompaction(threadId)).compacted).toBe(true);
    const latest =
      live.db
        .query<{ summary_md: string }, []>(
          'SELECT summary_md FROM compaction_checkpoints ORDER BY rowid DESC LIMIT 1',
        )
        .get()?.summary_md ?? '';
    const beforePrior = latest.split('### Prior Compaction Checkpoint')[0] ?? latest;
    const goalSection = /### Pinned Goal\n([\s\S]*?)(?:\n### |$)/.exec(beforePrior)?.[1] ?? '';
    expect(goalSection).toContain('build it');

    const msgs = [
      { role: 'user', content: 'Do not use Redis', pinned: true },
      { role: 'user', content: 'use Redis', pinned: true },
      { role: 'user', content: 'use Postgres instead', pinned: false },
      { role: 'user', content: 'Do not use Redis', pinned: true },
    ];
    expect(deduplicatePinnedContextMessages(msgs, '### Pinned Goal\nDo not use Redis', 2)).toEqual([
      { role: 'user', content: 'use Redis', pinned: true },
      { role: 'user', content: 'use Postgres instead', pinned: false },
      { role: 'user', content: 'Do not use Redis', pinned: true },
    ]);
  });

  test('allow_recall active exclusion enables recall_thread_history on the next turn', async () => {
    const live = await liveChat({
      root: temps.make('usagii-recall-prune-'),
      subagentBridgePipeName: 'test-pipe',
    });
    open.push(live);
    await live.send('walrus details');
    const reply = (await live.chat.contextItems.list(live.threadId)).items.find(
      (i) => i.kind === 'reply',
    );
    if (!reply) throw new Error('no reply');
    await live.chat.contextItems.exclude({
      threadId: live.threadId,
      eventId: reply.eventId,
      partKey: '',
      recallPolicy: 'allow_recall',
      forceUnpin: false,
      confirmRootGoal: false,
      applyNow: true,
    });
    await live.send('follow up');
    const env = Object.assign(
      {},
      ...(live.agentTurns.at(-1)?.mcpServers ?? []).map((s) => s.env ?? {}),
    );
    expect((env.USAGII_SUBAGENT_TOOLS ?? '').split(',')).toContain('recall_thread_history');
  });

  test('block_recall exclusion costs the shorter stub without event_id', async () => {
    const { live, threadId } = await chat();
    await live.send(`long prompt ${'alpha '.repeat(60)}`);
    const promptItem = (await live.chat.contextItems.list(threadId)).items.findLast(
      (i) => i.kind === 'prompt',
    );
    if (!promptItem) throw new Error('no prompt');
    const allow = await live.chat.contextItems.exclude({
      threadId,
      eventId: promptItem.eventId,
      partKey: '',
      recallPolicy: 'allow_recall',
      forceUnpin: false,
      confirmRootGoal: true,
      applyNow: true,
    });
    const block = await live.chat.contextItems.exclude({
      threadId,
      eventId: promptItem.eventId,
      partKey: '',
      recallPolicy: 'block_recall',
      forceUnpin: false,
      confirmRootGoal: true,
      applyNow: true,
    });
    expect(allow.tokensSaved ?? 0).toBeGreaterThan(0);
    expect(block.tokensSaved ?? 0).toBeGreaterThan(allow.tokensSaved ?? 0);
  });

  test('invalidates ledger when activation commits even if worktreeRoot or staged load fails', async () => {
    const { live, threadId, find } = await chat();
    const { ContextItems } = await import('../src/context/context-items');
    const { AgentSessions } = await import('../src/turns/agent-sessions');
    let failRoot = true;
    let failLoad = false;
    let invalidated = 0;
    let recallable = 0;
    const makeItems = () =>
      new ContextItems({
        worker: live.worker,
        readRows: async (tid) => {
          if (failLoad) throw new Error('load failed');
          return live.db
            .query<
              {
                seq: string;
                event_id: string;
                turn_id: string | null;
                kind: string;
                payload_json: string;
              },
              [string]
            >(
              'SELECT CAST(seq AS TEXT) AS seq, event_id, turn_id, kind, payload_json FROM event_log WHERE thread_id = ?1 ORDER BY seq',
            )
            .all(tid)
            .map((r) => ({
              seq: r.seq,
              eventId: r.event_id,
              turnId: r.turn_id,
              presetId: 'builder',
              kind: r.kind,
              payloadJson: r.payload_json,
            }));
        },
        readImages: async () => [],
        worktreeRoot: async () => {
          if (failRoot) throw new Error('root unavailable');
          return undefined;
        },
        cacheState: async () => ({ warm: true, prices: { read: 0.1, write: 1.25 } }),
        sessions: new AgentSessions(),
        readHashes: { onContextItemPruned: () => {} } as never,
        restartSession: async () => {},
        onExclusionActivated: () => {
          invalidated += 1;
        },
        onRecallablePrune: () => {
          recallable += 1;
        },
        countTokens: (t) => Math.ceil(t.length / 4),
        reseedTokens: 1_000,
      });
    const ci = makeItems();
    const tool = await find({ kind: 'tool' });
    await expect(
      ci.exclude({
        threadId,
        eventId: tool.eventId,
        partKey: tool.partKey,
        recallPolicy: 'allow_recall',
        forceUnpin: false,
        confirmRootGoal: false,
        applyNow: true,
      }),
    ).rejects.toThrow('root unavailable');
    expect(invalidated).toBe(1);

    // Retry recovers the incomplete activation even though the exclusion is already active in DB.
    failRoot = false;
    const retried = await ci.exclude({
      threadId,
      eventId: tool.eventId,
      partKey: tool.partKey,
      recallPolicy: 'allow_recall',
      forceUnpin: false,
      confirmRootGoal: false,
      applyNow: true,
    });
    expect(retried.state).toBe('active');
    expect(invalidated).toBe(2);

    // Staged activation invalidates immediately before a subsequent load failure and recovers on retry.
    const reply = await find({ kind: 'reply' });
    const store = createContextExclusionStore(live.db, () => 1);
    store.putContextExclusion({
      threadId,
      eventId: reply.eventId,
      partKey: reply.partKey,
      state: 'staged',
      recallPolicy: 'allow_recall',
      unpinned: false,
      tokenSavedEst: 5,
    });
    failLoad = true;
    await expect(ci.activateStaged(threadId)).rejects.toThrow('load failed');
    expect(invalidated).toBe(3);
    // Looking the item up is allowed from here on, whatever failed after it became active.
    expect(recallable).toBe(3);
    failLoad = false;
    await ci.finishPendingInvalidation(threadId);
    expect(invalidated).toBe(4);
    await ci.finishPendingInvalidation(threadId);
    expect(invalidated).toBe(4);
  });
});
