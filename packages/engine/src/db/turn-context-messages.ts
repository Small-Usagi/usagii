import type { Database } from 'bun:sqlite';
import { type ContextExclusion, prunePrompt, pruneStub } from '../context/exclusions';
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
  const prunedReply = (turnId: string): string | null => {
    if (pruned.length === 0) return null;
    const pieces = db
      .query<{ seq: number; event_id: string }, [string, string]>(
        "SELECT seq, event_id FROM event_log WHERE thread_id = ?1 AND turn_id = ?2 AND kind = 'text.range'",
      )
      .all(threadId, turnId);
    for (const { seq, event_id } of pieces) {
      const by = pruned.find((e) => e.eventId === event_id);
      if (by) return pruneStub(by.tokenSavedEst, seq);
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
          content: prunePrompt(parsed.prompt, String(startEv.seq), parts),
          ...(pins.has(`turn:${row.turn_id}:user`) ? { pinned: true } : {}),
        });
      }
    }
    if (retainAssistant) {
      const reply = replyOf(row.turn_id);
      const toolNotes =
        index > cutoff
          ? db
              .query<{ payload_json: string }, [string, string]>(
                "SELECT payload_json FROM event_log WHERE thread_id = ?1 AND turn_id = ?2 AND kind IN ('tool.call', 'tool.update') ORDER BY seq ASC",
              )
              .all(threadId, row.turn_id)
              .map((ev) => {
                try {
                  const p = JSON.parse(ev.payload_json) as { title?: string; summary?: string };
                  return p.summary ? `${p.title ? `${p.title}: ` : ''}${p.summary}` : '';
                } catch {
                  return '';
                }
              })
              .filter(Boolean)
              .slice(-8)
          : [];
      const body =
        prunedReply(row.turn_id) ??
        [toolNotes.length > 0 ? `[Tools: ${toolNotes.join(' | ')}]` : '', reply]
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
  return { context, uiAnswerDelta };
}
