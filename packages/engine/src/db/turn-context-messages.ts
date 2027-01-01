import type { Database } from 'bun:sqlite';
import { type ContextExclusion, prunePrompt, pruneStub } from '../context/exclusions';
import { withSteers } from '../context/steer-text';
import { visibleTurnSql } from './visible-turns';

export interface TurnContextRange {
  readonly threadId: string;
  readonly beforeTurnId?: string;
  readonly afterTurnId?: string;
  readonly afterEventSeq?: number | null;
}

export interface TurnContextMessages {
  context: Array<{ role: 'user' | 'assistant'; content: string; pinned?: boolean }>;
  uiAnswerDelta: string[];
  preCutoffCount?: number;
}

/**
 * @primitive readTurnContextMessages
 * @invariants
 * - The messages a turn starts with: prompts and replies after `afterTurnId`, and pinned ones before it.
 * - Rewound turns are left out, and an item with an active exclusion is only its stub.
 * - Answers to UI blocks go along once: those since the previous turn as `uiAnswerDelta`, older ones as context.
 * @consumers `createThreadOpsStore`, `packages/engine/test/thread-ui-answer-context.test.ts`
 */
export function readTurnContextMessages(
  db: Database,
  {
    threadId,
    beforeTurnId,
    afterTurnId,
    afterEventSeq,
    exclusions,
    replyOf,
  }: TurnContextRange & {
    readonly exclusions: readonly ContextExclusion[];
    readonly replyOf: (turnId: string) => string;
  },
): TurnContextMessages {
  const turns = db
    .query<{ turn_id: string }, [string]>(
      `SELECT turn_id FROM turn WHERE thread_id = ?1 AND ${visibleTurnSql(db, 'turn_id')}
           ORDER BY ordinal ASC`,
    )
    .all(threadId);
  const context: Array<{ role: 'user' | 'assistant'; content: string; pinned?: boolean }> = [];
  let preCutoffCount = 0;
  const cutoff = turns.findIndex((turn) => turn.turn_id === afterTurnId);
  const pins = new Set(
    db
      .query<{ target: string }, [string]>(
        "SELECT target FROM context_pins WHERE thread_id = ? AND kind = 'message'",
      )
      .all(threadId)
      .map((pin) => pin.target),
  );
  const pruned = exclusions.filter((e) => e.state === 'active');
  const prunedIds = new Set(pruned.map((item) => item.eventId));
  const steers = new Map<string, string[]>();
  // A fixture table may not have event_id; production journals do, and that is what pruning matches.
  const eventId = db
    .query<{ name: string }, []>(
      "SELECT name FROM pragma_table_info('event_log') WHERE name = 'event_id'",
    )
    .get()
    ? 'event_id'
    : "''";
  for (const row of db
    .query<{ turn_id: string; event_id: string; prompt: string | null }, [string]>(
      `SELECT turn_id, ${eventId} AS event_id, json_extract(payload_json, '$.prompt') AS prompt FROM event_log
         WHERE thread_id = ? AND kind = 'turn.steer' ORDER BY seq ASC`,
    )
    .all(threadId)) {
    if (row.prompt && !prunedIds.has(row.event_id)) {
      steers.set(row.turn_id, [...(steers.get(row.turn_id) ?? []), row.prompt]);
    }
  }
  const prunedReply = (turnId: string): string | null => {
    if (pruned.length === 0) return null;
    const pieces = db
      .query<{ seq: number; event_id: string }, [string, string]>(
        "SELECT seq, event_id FROM event_log WHERE thread_id = ?1 AND turn_id = ?2 AND kind = 'text.range'",
      )
      .all(threadId, turnId);
    for (const { seq, event_id } of pieces) {
      const by = pruned.find((e) => e.eventId === event_id);
      if (by) return pruneStub(by.tokenSavedEst, seq, by.recallPolicy);
    }
    return null;
  };
  for (const [index, row] of turns.entries()) {
    if (beforeTurnId && row.turn_id === beforeTurnId) break;
    const retainUser = index > cutoff || pins.has(`turn:${row.turn_id}:user`);
    const retainAssistant = index > cutoff || pins.has(`turn:${row.turn_id}:assistant`);
    if (!retainUser && !retainAssistant) continue;
    const startEv = db
      .query<{ seq: number; event_id: string; payload_json: string }, [string, string]>(
        `SELECT seq, ${pruned.length > 0 ? 'event_id' : "'' AS event_id"}, payload_json FROM event_log
              WHERE thread_id = ?1 AND turn_id = ?2 AND kind = 'turn.started' LIMIT 1`,
      )
      .get(threadId, row.turn_id);
    if (retainUser && startEv) {
      const parsed = JSON.parse(startEv.payload_json) as { prompt?: string };
      if (parsed.prompt) {
        const parts = pruned.filter((e) => e.eventId === startEv.event_id);
        context.push({
          role: 'user',
          content: withSteers(
            prunePrompt(parsed.prompt, String(startEv.seq), parts),
            steers.get(row.turn_id),
          ),
          ...(pins.has(`turn:${row.turn_id}:user`) ? { pinned: true } : {}),
        });
      }
    }
    if (retainAssistant) {
      const reply = replyOf(row.turn_id);
      const replyBytes = Buffer.byteLength(reply, 'utf8');
      const rawToolEvents =
        index > cutoff && replyBytes <= 28_000
          ? db
              .query<{ seq: number; event_id: string; payload_json: string }, [string, string]>(
                `SELECT seq, ${pruned.length > 0 ? 'event_id' : "'' AS event_id"}, payload_json FROM event_log WHERE thread_id = ?1 AND turn_id = ?2 AND kind IN ('tool.call', 'tool.update') ORDER BY seq ASC`,
              )
              .all(threadId, row.turn_id)
          : [];
      const excludedCalls = new Map<string, ContextExclusion>();
      for (const ev of rawToolEvents) {
        const ex = pruned.find((e) => e.eventId === ev.event_id);
        if (!ex) continue;
        try {
          const p = JSON.parse(ev.payload_json) as { callId?: string; toolCallId?: string };
          const cid = p.callId ?? p.toolCallId;
          if (cid) excludedCalls.set(cid, ex);
        } catch {
          // ignore malformed payload
        }
      }
      const emittedExcludedCalls = new Set<string>();
      const rawToolNotes = rawToolEvents
        .map((ev) => {
          let parsed: { callId?: string; toolCallId?: string; title?: string; summary?: string };
          try {
            parsed = JSON.parse(ev.payload_json) as {
              callId?: string;
              toolCallId?: string;
              title?: string;
              summary?: string;
            };
          } catch {
            return '';
          }
          const cid = parsed.callId ?? parsed.toolCallId;
          const ex =
            pruned.find((e) => e.eventId === ev.event_id) ??
            (cid ? excludedCalls.get(cid) : undefined);
          if (ex) {
            if (cid) {
              if (emittedExcludedCalls.has(cid)) return '';
              emittedExcludedCalls.add(cid);
            }
            return pruneStub(ex.tokenSavedEst, ev.seq, ex.recallPolicy);
          }
          if (!parsed.summary) return '';
          const note = `${parsed.title ? `${parsed.title}: ` : ''}${parsed.summary}`;
          return note.length > 256 ? `${note.slice(0, 255)}…` : note;
        })
        .filter(Boolean)
        .slice(-8);
      const maxNotesBytes = Math.min(2_048, Math.max(0, 28_000 - replyBytes));
      const toolNotes: string[] = [];
      let notesBytes = 0;
      for (let i = rawToolNotes.length - 1; i >= 0; i -= 1) {
        const note = rawToolNotes[i] ?? '';
        const cost = Buffer.byteLength(note, 'utf8') + (toolNotes.length > 0 ? 3 : 0);
        if (notesBytes + cost > maxNotesBytes) break;
        toolNotes.unshift(note);
        notesBytes += cost;
      }
      const replyBody = prunedReply(row.turn_id) ?? reply;
      const body = [toolNotes.length > 0 ? `[Tools: ${toolNotes.join(' | ')}]` : '', replyBody]
        .filter(Boolean)
        .join('\n');
      if (body.length > 0) {
        context.push({
          role: 'assistant',
          content: body,
          ...(pins.has(`turn:${row.turn_id}:assistant`) ? { pinned: true } : {}),
        });
      }
    }
    if (index <= cutoff) preCutoffCount = context.length;
  }

  // A turn's start event is its input boundary. Answers written after that boundary
  // belong to the next turn even when their block originated in compacted history.
  const currentStart =
    db
      .query<{ seq: number }, [string, string | null]>(
        "SELECT seq FROM event_log WHERE thread_id = ? AND turn_id = ? AND kind = 'turn.started'",
      )
      .get(threadId, beforeTurnId ?? null)?.seq ?? null;
  const previousStart =
    db
      .query<{ seq: number | null }, [string, number | null, number | null]>(
        `SELECT MAX(seq) AS seq FROM event_log WHERE thread_id = ? AND kind = 'turn.started'
             AND (? IS NULL OR seq < ?) AND ${visibleTurnSql(db, 'turn_id')}`,
      )
      .get(threadId, currentStart, currentStart)?.seq ?? 0;
  // Older checkpoints lack an event watermark. Use the cutoff turn's terminal
  // event as their fallback boundary, so later answers on that turn still survive.
  const checkpointSeq =
    afterEventSeq ??
    db
      .query<{ seq: number | null }, [string, string | null]>(
        "SELECT MAX(seq) AS seq FROM event_log WHERE thread_id = ? AND turn_id = ? AND kind IN ('turn.started', 'turn.ended')",
      )
      .get(threadId, afterTurnId ?? null)?.seq ??
    0;
  const uiAnswerDelta: string[] = [];
  const uiResults = db
    .query<
      { payload_json: string; is_delta: number },
      [number, string, number, number | null, number | null]
    >(
      `SELECT payload_json, seq > ? AS is_delta FROM event_log
         WHERE thread_id = ? AND kind = 'ui.action_result' AND seq > ?
           AND (? IS NULL OR seq < ?) AND ${visibleTurnSql(db, 'turn_id')}
         ORDER BY seq ASC`,
    )
    .all(previousStart, threadId, checkpointSeq, currentStart, currentStart);
  for (const uiRow of uiResults) {
    try {
      const parsed = JSON.parse(uiRow.payload_json) as {
        status?: string;
        blockId?: string;
        deliveredToWaiter?: boolean;
        submittedValue?: unknown;
      };
      if (
        parsed.status !== 'ok' ||
        parsed.deliveredToWaiter === true ||
        parsed.submittedValue === undefined
      ) {
        continue;
      }
      let safeValue = parsed.submittedValue;
      if (
        typeof safeValue === 'object' &&
        safeValue !== null &&
        !Array.isArray(safeValue) &&
        Object.hasOwn(safeValue, 'ephemeralValue')
      ) {
        const copy: Record<string, unknown> = {
          ...(safeValue as Record<string, unknown>),
          redacted: true,
        };
        delete copy.ephemeralValue;
        safeValue = copy;
      }
      const content = `[UI response (${parsed.blockId ?? 'block'})]: ${JSON.stringify(safeValue)}`;
      if (uiRow.is_delta) uiAnswerDelta.push(content);
      else context.push({ role: 'user', content });
    } catch {
      // Ignore malformed historical ui.action_result JSON.
    }
  }
  return {
    context,
    uiAnswerDelta,
    ...(preCutoffCount > 0 ? { preCutoffCount } : {}),
  };
}
