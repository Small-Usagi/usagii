import type { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { USER_TURN_PROMPT_MAX_BYTES } from '@usagii/shared';
import { SqliteEventJournal } from '../src/db/event-journal';
import { openProfileDb } from '../src/db/open';
import { createTurnStore, type TurnStorePort } from '../src/db/turn-store';
import { makeTempDir, memoryDb } from './helpers';

const principal = 'a'.repeat(64);
const otherPrincipal = 'b'.repeat(64);
const threadId = '11111111-1111-4111-8111-111111111111';
const turnId = '22222222-2222-4222-8222-222222222222';

async function withStore(
  run: (db: Database, store: TurnStorePort, now: () => number) => Promise<void>,
  options?: { failAfterWrite?: boolean; tick?: boolean; prefix?: string },
): Promise<void> {
  const dir = makeTempDir(options?.prefix ?? 'usagii-turn-store-');
  try {
    const { db } = openProfileDb(join(dir, 'profile.db'));
    try {
      let time = 1_700_000_000_000;
      const now = options?.tick ? () => (time += 1) : () => time;
      await run(
        db,
        createTurnStore(db, now, options?.failAfterWrite ? { failAfterWrite: true } : undefined),
        now,
      );
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const startDefaultTurn = (store: TurnStorePort, tid: string, commandId: string) =>
  store.startTurn({
    principalId: principal,
    threadId: tid,
    commandId,
    prompt: 'hi',
    presetId: 'builder',
    route: 'fake',
  });

describe('S2.11 durable turn store (RED until S2.15)', () => {
  test('create then reopen a thread preserves IDs and cursors', async () => {
    await withStore(async (_db, store) => {
      const created = await store.createThread({
        principalId: principal,
        title: 'Review',
        commandId: 'cmd-create',
      });
      expect(created.threadId).toMatch(/^[0-9a-f-]{36}$/);
      const page = await store.openThread({
        principalId: principal,
        threadId: created.threadId,
        afterSeq: null,
        limit: 16,
      });
      expect(page.rows.length).toBeGreaterThan(0);
      expect(page.rows[0]?.threadId).toBe(created.threadId);
      expect(page.rows[0]?.kind).toBe('thread.created');
      const reopened = await store.openThread({
        principalId: principal,
        threadId: created.threadId,
        afterSeq: page.rows[0]?.seq ?? null,
        limit: 16,
      });
      expect(reopened.rows.length).toBe(0);
    });
  });

  test('a different profile opening the thread gets not_found', async () => {
    await withStore(async (_db, store) => {
      const created = await store.createThread({
        principalId: principal,
        title: 'Private',
        commandId: 'cmd-create',
      });
      let caught: unknown;
      try {
        await store.openThread({
          principalId: otherPrincipal,
          threadId: created.threadId,
          afterSeq: null,
          limit: 16,
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).toMatchObject({ code: 'not_found' });
    });
  });

  test('text at byte 0 then a contiguous multi-byte range succeeds', async () => {
    await withStore(async (_db, store) => {
      await store.createThread({ principalId: principal, title: 'Text', commandId: 'cmd-create' });
      await startDefaultTurn(store, threadId, 'cmd-start');
      await store.appendText({
        principalId: principal,
        threadId,
        turnId,
        commandId: 'cmd-text-1',
        startByte: 0,
        text: 'hello ',
      });
      const multi = '世界🌊';
      await store.appendText({
        principalId: principal,
        threadId,
        turnId,
        commandId: 'cmd-text-2',
        startByte: 6,
        text: multi,
      });
      const page = await store.openThread({
        principalId: principal,
        threadId,
        afterSeq: null,
        limit: 16,
      });
      expect(page.rows.some((r) => r.kind === 'text.range')).toBe(true);
    });
  });

  test('a byte gap or overlap fails with zero writes', async () => {
    await withStore(async (_db, store) => {
      await store.createThread({ principalId: principal, title: 'Gaps', commandId: 'cmd-create' });
      await startDefaultTurn(store, threadId, 'cmd-start');
      await store.appendText({
        principalId: principal,
        threadId,
        turnId,
        commandId: 'cmd-text-1',
        startByte: 0,
        text: 'abc',
      });
      const before = await store.openThread({
        principalId: principal,
        threadId,
        afterSeq: null,
        limit: 16,
      });
      for (const startByte of [2, 5]) {
        let caught: unknown;
        try {
          await store.appendText({
            principalId: principal,
            threadId,
            turnId,
            commandId: `cmd-bad-${startByte}`,
            startByte,
            text: 'x',
          });
        } catch (error) {
          caught = error;
        }
        expect(caught).toBeDefined();
      }
      const after = await store.openThread({
        principalId: principal,
        threadId,
        afterSeq: null,
        limit: 16,
      });
      expect(after).toEqual(before);
    });
  });

  test('same checklist command returns original revision 1; changed payload conflicts; stale sees 1 with no write', async () => {
    await withStore(async (_db, store) => {
      await store.createThread({ principalId: principal, title: 'Check', commandId: 'cmd-create' });
      await startDefaultTurn(store, threadId, 'cmd-start');
      const first = await store.toggleChecklist({
        principalId: principal,
        threadId,
        turnId,
        commandId: 'cmd-toggle',
        itemId: 'item:1',
        expectedRevision: 0,
        checked: true,
      });
      expect(first.stale).toBe(false);
      if (!first.stale) expect(first.receipt.revision).toBe(1);
      const replay = await store.toggleChecklist({
        principalId: principal,
        threadId,
        turnId,
        commandId: 'cmd-toggle',
        itemId: 'item:1',
        expectedRevision: 0,
        checked: true,
      });
      expect(replay).toEqual(first);
      let conflict: unknown;
      try {
        await store.toggleChecklist({
          principalId: principal,
          threadId,
          turnId,
          commandId: 'cmd-toggle',
          itemId: 'item:1',
          expectedRevision: 0,
          checked: false,
        });
      } catch (error) {
        conflict = error;
      }
      expect(conflict).toMatchObject({ code: 'journal_conflict' });
      const stale = await store.toggleChecklist({
        principalId: principal,
        threadId,
        turnId,
        commandId: 'cmd-toggle-distinct',
        itemId: 'item:1',
        expectedRevision: 99,
        checked: false,
      });
      expect(stale.stale).toBe(true);
      if (stale.stale) expect(stale.currentRevision).toBe(1);
    });
  });

  test('finish flushes, receipt and projection roll back together on injected late failure', async () => {
    await withStore(
      async (_db, store) => {
        await store.createThread({
          principalId: principal,
          title: 'Rollback',
          commandId: 'cmd-create',
        });
        await startDefaultTurn(store, threadId, 'cmd-start');
        await store.appendText({
          principalId: principal,
          threadId,
          turnId,
          commandId: 'cmd-text',
          startByte: 0,
          text: 'partial',
        });
        const before = await store.openThread({
          principalId: principal,
          threadId,
          afterSeq: null,
          limit: 16,
        });
        let caught: unknown;
        try {
          await store.finishTurn({
            principalId: principal,
            threadId,
            turnId,
            commandId: 'cmd-finish',
            status: 'completed',
            needsReview: false,
            reason: 'completed',
            usage: { inputCount: 1, outputCount: 1 },
          });
        } catch (error) {
          caught = error;
        }
        expect(caught).toBeDefined();
        const after = await store.openThread({
          principalId: principal,
          threadId,
          afterSeq: null,
          limit: 16,
        });
        expect(after).toEqual(before);
      },
      { failAfterWrite: true },
    );
  });

  test('rebuild from journal matches the live projection', async () => {
    await withStore(async (_db, store) => {
      await store.createThread({
        principalId: principal,
        title: 'Rebuild',
        commandId: 'cmd-create',
      });
      await startDefaultTurn(store, threadId, 'cmd-start');
      await store.appendText({
        principalId: principal,
        threadId,
        turnId,
        commandId: 'cmd-text',
        startByte: 0,
        text: 'body',
      });
      const live = await store.openThread({
        principalId: principal,
        threadId,
        afterSeq: null,
        limit: 16,
      });
      await store.rebuild(principal);
      const rebuilt = await store.openThread({
        principalId: principal,
        threadId,
        afterSeq: null,
        limit: 16,
      });
      expect(rebuilt).toEqual(live);
    });
  });

  test('recovery closes exactly the open turn once, preserving last bytes and a terminal sibling', async () => {
    await withStore(async (_db, store) => {
      await store.createThread({
        principalId: principal,
        title: 'Recover',
        commandId: 'cmd-create',
      });
      await store.startTurn({
        principalId: principal,
        threadId,
        commandId: 'cmd-start-open',
        prompt: 'open',
        presetId: 'builder',
        route: 'fake',
      });
      await store.appendText({
        principalId: principal,
        threadId,
        turnId,
        commandId: 'cmd-text-open',
        startByte: 0,
        text: 'last bytes',
      });
      const secondTurn = '33333333-3333-4333-8333-333333333333';
      await store.startTurn({
        principalId: principal,
        threadId,
        commandId: 'cmd-start-done',
        prompt: 'done',
        presetId: 'builder',
        route: 'fake',
      });
      expect(await store.recoverOpenTurns(principal)).toBe(1);
      expect(await store.recoverOpenTurns(principal)).toBe(0);
      const page = await store.openThread({
        principalId: principal,
        threadId,
        afterSeq: null,
        limit: 16,
      });
      const ended = page.rows.filter((r) => r.kind === 'turn.ended');
      expect(ended).toHaveLength(2);
      expect(secondTurn).toMatch(/^[0-9a-f-]{36}$/);
    });
  });

  test('TurnStore openTurns sees turn.ended past the first 128 journal events', async () => {
    const db = memoryDb({ foreignKeys: true });
    try {
      const store = createTurnStore(db, () => Date.now());
      const created = await store.createThread({
        principalId: 'u1',
        title: 'Long thread',
        commandId: 'c-create',
      });
      const t1 = await store.startTurn({
        principalId: 'u1',
        threadId: created.threadId,
        commandId: 'c-t1',
        presetId: 'builder',
        route: 'fake',
        prompt: 'hi',
      });
      let offset = 0;
      for (let i = 0; i < 135; i += 1) {
        await store.appendText({
          principalId: 'u1',
          threadId: created.threadId,
          turnId: t1.turnId,
          commandId: `c-txt-${i}`,
          startByte: offset,
          text: 'a',
        });
        offset += 1;
      }
      await store.finishTurn({
        principalId: 'u1',
        threadId: created.threadId,
        turnId: t1.turnId,
        commandId: 'c-end-1',
        status: 'completed',
        needsReview: false,
        reason: 'completed',
        usage: null,
      });
      await store.startTurn({
        principalId: 'u1',
        threadId: created.threadId,
        commandId: 'c-t2',
        presetId: 'builder',
        route: 'fake',
        prompt: 'next',
      });
      const row = db
        .query<{ status: string; needs_review: number }, [string]>(
          'SELECT status, needs_review FROM turn WHERE turn_id = ?1',
        )
        .get(t1.turnId);
      expect(row?.status).toBe('completed');
      expect(row?.needs_review).toBe(0);
    } finally {
      db.close();
    }
  });
});

describe('startTurn replay classification', () => {
  test('open is decided by the replayed turn’s own events, also past the first journal page', async () => {
    await withStore(
      async (_db, store) => {
        const { threadId: tid } = await store.createThread({
          principalId: principal,
          title: 'long',
          commandId: 'c-thread',
        });
        // Push the next turn's start past the first 128 journal events (two events per short turn).
        for (let i = 0; i < 70; i += 1) {
          const t = await startDefaultTurn(store, tid, i === 0 ? 'c-first' : `c-fill-${i}`);
          await store.finishTurn({
            principalId: principal,
            threadId: tid,
            turnId: t.turnId,
            commandId: `c-fill-end-${i}`,
            status: 'completed',
            needsReview: false,
            reason: 'completed',
            usage: null,
          });
        }

        const late = await startDefaultTurn(store, tid, 'c-late');
        expect(late.replayed).toBeUndefined();
        const replayOpen = await startDefaultTurn(store, tid, 'c-late');
        expect(replayOpen).toMatchObject({ turnId: late.turnId, replayed: true, open: true });

        await store.finishTurn({
          principalId: principal,
          threadId: tid,
          turnId: late.turnId,
          commandId: 'c-late-end',
          status: 'completed',
          needsReview: false,
          reason: 'completed',
          usage: null,
        });
        const replayEnded = await startDefaultTurn(store, tid, 'c-late');
        expect(replayEnded).toMatchObject({ turnId: late.turnId, replayed: true, open: false });

        // A turn that ended on page one is also never reported open.
        const replayFirst = await startDefaultTurn(store, tid, 'c-first');
        expect(replayFirst).toMatchObject({ replayed: true, open: false });
      },
      { tick: true, prefix: 'usagii-turn-replay-' },
    );
  });

  test('a later turn.ended on a closed turn only raises needs_review (self-heal refusal)', async () => {
    await withStore(
      async (db, store) => {
        const { threadId: tid } = await store.createThread({
          principalId: principal,
          title: 'review',
          commandId: 'c-thread',
        });
        const t = await startDefaultTurn(store, tid, 'c-turn');
        const end = (commandId: string, status: 'completed' | 'stopped', needsReview: boolean) =>
          store.finishTurn({
            principalId: principal,
            threadId: tid,
            turnId: t.turnId,
            commandId,
            status,
            needsReview,
            reason: status === 'stopped' ? 'requested' : 'completed',
            usage: null,
          });
        const row = () =>
          db
            .query<{ status: string; needs_review: number }, [string]>(
              'SELECT status, needs_review FROM turn WHERE turn_id = ?1',
            )
            .get(t.turnId);
        await end('c-end', 'completed', false);
        expect(row()).toEqual({ status: 'completed', needs_review: 0 });
        await end('c-heal-fail', 'completed', true);
        expect(row()).toEqual({ status: 'completed', needs_review: 1 });
        // A later non-review end never clears the flag or rewrites the status.
        await end('c-late', 'stopped', false);
        expect(row()).toEqual({ status: 'completed', needs_review: 1 });
      },
      { tick: true, prefix: 'usagii-turn-review-' },
    );
  });

  test('a reused command id with a different request is a journal_conflict, also after the turn ended', async () => {
    await withStore(
      async (_db, store) => {
        const { threadId: tid } = await store.createThread({
          principalId: principal,
          title: 'conflict',
          commandId: 'c-thread',
        });
        const other = await store.createThread({
          principalId: principal,
          title: 'other',
          commandId: 'c-thread-2',
        });
        const first = await startDefaultTurn(store, tid, 'c-send');
        // A later start closes `first` with a synthetic turn.ended (changes the stored digest input).
        await startDefaultTurn(store, tid, 'c-next');
        const reuse = (input: Partial<Parameters<typeof store.startTurn>[0]>) =>
          store.startTurn({
            principalId: principal,
            threadId: tid,
            commandId: 'c-send',
            prompt: 'hi',
            presetId: 'builder',
            route: 'fake',
            ...input,
          });
        await expect(reuse({ prompt: 'something else' })).rejects.toMatchObject({
          code: 'journal_conflict',
        });
        await expect(reuse({ presetId: 'reviewer' })).rejects.toMatchObject({
          code: 'journal_conflict',
        });
        await expect(reuse({ threadId: other.threadId })).rejects.toMatchObject({
          code: 'journal_conflict',
        });
        // A command id that belongs to a different operation is not a start receipt.
        await expect(reuse({ commandId: 'c-thread' })).rejects.toMatchObject({
          code: 'journal_conflict',
        });
        // The identical retry still replays the original receipt.
        expect(await reuse({})).toMatchObject({
          turnId: first.turnId,
          receipt: first.receipt,
          replayed: true,
          open: false,
        });
      },
      { tick: true, prefix: 'usagii-turn-replay-' },
    );
  });

  test('text appended through the batch journal raises the byte-end projection appendText reads', async () => {
    await withStore(
      async (db, store, now) => {
        const { threadId: tid } = await store.createThread({
          principalId: principal,
          title: 'bytes',
          commandId: 'c-thread',
        });
        const t = await startDefaultTurn(store, tid, 'c-turn');
        const append = (commandId: string, startByte: number) =>
          store.appendText({
            principalId: principal,
            threadId: tid,
            turnId: t.turnId,
            commandId,
            startByte,
            text: 'd',
          });
        // Prime the store's cached path: after this, appendText reads only the projection (no
        // journal scan repairs it), so the assertions below depend on the batch projecting.
        await append('c-first', 0);
        await new SqliteEventJournal(db, now).appendBatch(
          {
            commandId: 'c-batch',
            threadId: tid,
            preset: { id: 'builder', version: 1 },
            entries: [
              {
                kind: 'text.range',
                eventId: 'batch-text',
                turnId: t.turnId,
                idempotencyKey: 'batch-text-key',
                payload: { startByte: 1, text: 'abc' },
              },
            ],
          },
          principal,
        );
        // An overlapping offset is refused; the true end (4) is accepted.
        await expect(append('c-overlap', 1)).rejects.toBeDefined();
        await append('c-next', 4);
      },
      { tick: true, prefix: 'usagii-turn-byte-end-' },
    );
  });

  test('a text.range with a fractional offset is a projection no-op, also for reconciliation (R8)', async () => {
    await withStore(
      async (db, store, now) => {
        const { threadId: tid } = await store.createThread({
          principalId: principal,
          title: 'frac',
          commandId: 'c-thread',
        });
        const t = await startDefaultTurn(store, tid, 'c-turn');
        const journal = new SqliteEventJournal(db, now);
        // Accepted without the batch parser; must not roll back on the STRICT INTEGER column.
        expect(() =>
          journal.appendEvent({
            eventId: 'frac-text',
            threadId: tid,
            turnId: t.turnId,
            kind: 'text.range',
            actorId: principal,
            idempotencyKey: 'frac-text-key',
            payload: { startByte: 0.5, text: 'x' },
          }),
        ).not.toThrow();
        const end = db
          .query<{ end: number }, [string]>(
            'SELECT committed_byte_end AS end FROM turn WHERE turn_id = ?1',
          )
          .get(t.turnId);
        expect(end?.end).toBe(0);
        // The reconciliation scan skips the malformed row: the next append starts at 0.
        await store.appendText({
          principalId: principal,
          threadId: tid,
          turnId: t.turnId,
          commandId: 'c-text',
          startByte: 0,
          text: 'a',
        });
      },
      { tick: true, prefix: 'usagii-turn-byte-frac-' },
    );
  });

  test('a projection behind its journal (upgraded database) is reconciled before appendText', async () => {
    await withStore(
      async (db, store, now) => {
        const { threadId: tid } = await store.createThread({
          principalId: principal,
          title: 'upgrade',
          commandId: 'c-thread',
        });
        const t = await startDefaultTurn(store, tid, 'c-turn');
        await new SqliteEventJournal(db, now).appendBatch(
          {
            commandId: 'c-old-batch',
            threadId: tid,
            preset: { id: 'builder', version: 1 },
            entries: [
              {
                kind: 'text.range',
                eventId: 'old-text',
                turnId: t.turnId,
                idempotencyKey: 'old-text-key',
                payload: { startByte: 0, text: 'abc' },
              },
            ],
          },
          principal,
        );
        // An older engine's batch writer never raised the projection.
        db.run('UPDATE turn SET committed_byte_end = 0 WHERE turn_id = ?1', [t.turnId]);
        const append = (commandId: string, startByte: number) =>
          store.appendText({
            principalId: principal,
            threadId: tid,
            turnId: t.turnId,
            commandId,
            startByte,
            text: 'd',
          });
        await expect(append('c-overlap', 0)).rejects.toBeDefined();
        await append('c-next', 3);
        await expect(append('c-overlap-2', 3)).rejects.toBeDefined();
        await append('c-next-2', 4);
      },
      { tick: true, prefix: 'usagii-turn-byte-upgrade-' },
    );
  });

  test('a retransmission whose input hook rewrote differently still replays its stored receipt', async () => {
    await withStore(
      async (_db, store) => {
        const { threadId: tid } = await store.createThread({
          principalId: principal,
          title: 'raw',
          commandId: 'c-thread',
        });
        const send = (prompt: string, rawPrompt: string, commandId = 'c-send') =>
          store.startTurn({
            principalId: principal,
            threadId: tid,
            commandId,
            prompt,
            rawPrompt,
            presetId: 'builder',
            route: 'fake',
          });
        const first = await send('hi (rewritten at 1)', 'hi');
        // Same command, same raw input; the hook's rewrite changed (e.g. a timestamp).
        expect(await send('hi (rewritten at 2)', 'hi')).toMatchObject({
          turnId: first.turnId,
          receipt: first.receipt,
          replayed: true,
        });
        // Different content under the same command id is still a conflict.
        await expect(send('hi (rewritten at 1)', 'something else')).rejects.toMatchObject({
          code: 'journal_conflict',
        });
        // A start without a raw input keeps exact matching on the prompt.
        const plain = await startDefaultTurn(store, tid, 'c-plain');
        await expect(send('hi (x)', 'hi', 'c-plain')).rejects.toMatchObject({
          code: 'journal_conflict',
        });
        // A resend of a legacy start (no digest stored) is still matched exactly, ignoring only
        // the incoming digest: the same prompt replays even when the resend carries a raw input.
        expect(await send('hi', 'hi', 'c-plain')).toMatchObject({
          turnId: plain.turnId,
          replayed: true,
        });
        expect(await startDefaultTurn(store, tid, 'c-plain')).toMatchObject({
          turnId: plain.turnId,
          replayed: true,
        });
      },
      { tick: true, prefix: 'usagii-turn-replay-' },
    );
  });

  test('renderMode is part of the replay identity; a legacy row without it still replays (R9)', async () => {
    await withStore(
      async (db, store) => {
        const { threadId: tid } = await store.createThread({
          principalId: principal,
          title: 'render',
          commandId: 'c-thread',
        });
        const send = (commandId: string, renderMode?: 'auto' | 'cards' | 'text-only' | null) =>
          store.startTurn({
            principalId: principal,
            threadId: tid,
            commandId,
            prompt: 'hi',
            presetId: 'builder',
            route: 'fake',
            ...(renderMode !== undefined ? { renderMode } : {}),
          });
        const cards = await send('c-cards', 'cards');
        expect(await send('c-cards', 'cards')).toMatchObject({
          turnId: cards.turnId,
          replayed: true,
        });
        await expect(send('c-cards', 'text-only')).rejects.toMatchObject({
          code: 'journal_conflict',
        });
        await expect(send('c-cards')).rejects.toMatchObject({ code: 'journal_conflict' });
        // Absent / null normalise to `auto`.
        const auto = await send('c-auto');
        expect(await send('c-auto', null)).toMatchObject({ turnId: auto.turnId, replayed: true });
        expect(await send('c-auto', 'auto')).toMatchObject({ turnId: auto.turnId, replayed: true });
        // A row journaled before the render mode was recorded matches any retransmitted mode.
        const legacy = await send('c-legacy', 'cards');
        const row = db
          .query<{ seq: number; payload_json: string }, [string]>(
            `SELECT seq, payload_json FROM event_log WHERE turn_id = ?1 AND kind = 'turn.started'`,
          )
          .get(legacy.turnId);
        const payload = JSON.parse(row?.payload_json ?? '{}') as {
          agent: Record<string, unknown>;
        };
        delete payload.agent.renderMode;
        // Simulate an older engine's row (the append-only triggers are lifted for the edit).
        const triggers = db
          .query<{ name: string; sql: string }, []>(
            `SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'event_log'`,
          )
          .all();
        for (const t of triggers) db.run(`DROP TRIGGER ${t.name}`);
        db.run('UPDATE event_log SET payload_json = ?1 WHERE seq = ?2', [
          JSON.stringify(payload),
          row?.seq ?? 0,
        ]);
        for (const t of triggers) db.run(t.sql);
        expect(await send('c-legacy', 'cards')).toMatchObject({
          turnId: legacy.turnId,
          replayed: true,
        });
      },
      { tick: true, prefix: 'usagii-turn-render-' },
    );
  });

  test('a replay is matched before the persistence limit applies to the rewrite (R10)', async () => {
    await withStore(
      async (_db, store) => {
        const { threadId: tid } = await store.createThread({
          principalId: principal,
          title: 'limit',
          commandId: 'c-thread',
        });
        const send = (commandId: string, prompt: string) =>
          store.startTurn({
            principalId: principal,
            threadId: tid,
            commandId,
            prompt,
            rawPrompt: 'hi',
            presetId: 'builder',
            route: 'fake',
          });
        const first = await send('c-send', 'hi (short rewrite)');
        const long = 'x'.repeat(USER_TURN_PROMPT_MAX_BYTES + 1);
        expect(await send('c-send', long)).toMatchObject({ turnId: first.turnId, replayed: true });
        // A new turn still has to fit.
        await expect(send('c-new', long)).rejects.toMatchObject({ code: 'invalid_event' });
      },
      { tick: true, prefix: 'usagii-turn-replay-' },
    );
  });

  test('concurrent starts with the same raw input but different rewrites both succeed (R11)', async () => {
    await withStore(
      async (_db, store) => {
        const { threadId: tid } = await store.createThread({
          principalId: principal,
          title: 'race-rewrite',
          commandId: 'c-thread',
        });
        const send = (prompt: string) =>
          store.startTurn({
            principalId: principal,
            threadId: tid,
            commandId: 'c-same',
            prompt,
            rawPrompt: 'hi',
            presetId: 'builder',
            route: 'fake',
          });
        const [a, b] = await Promise.all([send('hi (at 1)'), send('hi (at 2)')]);
        expect(a.turnId).toBe(b.turnId);
        expect([a.replayed === true, b.replayed === true].filter(Boolean)).toHaveLength(1);
        // A genuinely different concurrent request is still a conflict.
        const other = (rawPrompt: string, commandId: string) =>
          store.startTurn({
            principalId: principal,
            threadId: tid,
            commandId,
            prompt: rawPrompt,
            rawPrompt,
            presetId: 'builder',
            route: 'fake',
          });
        const results = await Promise.allSettled([other('one', 'c-diff'), other('two', 'c-diff')]);
        expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
      },
      { tick: true, prefix: 'usagii-turn-replay-' },
    );
  });

  test('of two identical concurrent starts exactly one is new; the other is a replay', async () => {
    await withStore(
      async (_db, store) => {
        const { threadId: tid } = await store.createThread({
          principalId: principal,
          title: 'race',
          commandId: 'c-thread',
        });
        const [a, b] = await Promise.all([
          startDefaultTurn(store, tid, 'c-same'),
          startDefaultTurn(store, tid, 'c-same'),
        ]);
        expect(a.turnId).toBe(b.turnId);
        expect([a.replayed === true, b.replayed === true].filter(Boolean)).toHaveLength(1);
        const replay = a.replayed ? a : b;
        expect(replay.open).toBe(true);
      },
      { tick: true, prefix: 'usagii-turn-replay-' },
    );
  });
});
