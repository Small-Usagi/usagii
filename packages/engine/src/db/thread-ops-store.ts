import type { Database } from 'bun:sqlite';
import {
  type ChecklistItem,
  canReplaceThreadTitle,
  type HydratedMessagePart,
  type MessagePartDescriptor,
  modelIdSchema,
  type PermissionLevel,
  permissionLevelSchema,
  type ReasoningEffort,
  reasoningEffortSchema,
  type SearchHitItem,
  type ThreadFilter,
  type ThreadListItem,
  type ThreadTitleSource,
} from '@usagii/shared';
import { isOpaqueRef } from '../attachments/source';
import { literalTerm, pretokenize } from '../search/tokenize';
import { LAST_REPLY_SQL, lastReplyField } from '../threads/reply-preview';
import { DbError } from './errors';
import { isCanonicalCursor } from './event-journal';
import { hasEventMetadataColumns } from './event-metadata';
import { createQueuedFollowupsOps, type QueuedFollowupsOps } from './queued-followups-store';

const FILTER_META_KEY = 'thread_list_filter';
const SPLIT_CMD_PREFIX = 'split_cmd:';
export const AUTO_TITLES_META_KEY = 'auto_generate_thread_titles';
const RECAP_DISMISSED_PREFIX = 'recap_dismissed:';

interface RawEventRow {
  seq: string;
  event_id: string;
  turn_id: string | null;
  kind: string;
  preset_id: string;
  preset_version: number;
  created_at: number;
  payload_json: string;
  token_count?: number;
  is_pinned?: number;
  pin_kind?: string | null;
}

interface AttachmentCatalogEntry {
  readonly resourceKind: 'issue' | 'pr';
  readonly title: string;
  readonly summary: string;
}

const LOCAL_ATTACHMENT_CATALOG: Readonly<Record<string, AttachmentCatalogEntry>> = {
  'issue:1': {
    resourceKind: 'issue',
    title: 'Issue #1 — Pipe reconnect durability',
    summary: 'Verify journal replay after forced engine exit preserves turn attribution.',
  },
  'issue:42': {
    resourceKind: 'issue',
    title: 'Issue #42 — Ordered composer image slots',
    summary: 'Reserve paste slots prior to async PNG decode so ordering never drifts.',
  },
  'pr:7': {
    resourceKind: 'pr',
    title: 'PR #7 — Virtualized timeline scroll anchor',
    summary: 'Follow tail output only when already pinned to bottom; offer jump pill otherwise.',
  },
};

function catalogForRef(refId: string): AttachmentCatalogEntry {
  const known = LOCAL_ATTACHMENT_CATALOG[refId];
  if (known) return known;
  const resourceKind = refId.startsWith('pr:') ? 'pr' : 'issue';
  return {
    resourceKind,
    title: `${resourceKind === 'pr' ? 'PR' : 'Issue'} ${refId}`,
    summary: `Profile-local granted attachment metadata for ${refId}.`,
  };
}

function digestValue(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0').repeat(8).slice(0, 64);
}

function uuidFromSeed(seed: string): string {
  const hex = new Bun.CryptoHasher('sha256').update(seed).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function truncateUtf8(text: string, maxBytes: number): string {
  const enc = new TextEncoder();
  if (enc.encode(text).length <= maxBytes) return text;
  let end = text.length;
  while (end > 0 && enc.encode(text.slice(0, end)).length > maxBytes) {
    end -= 1;
  }
  return text.slice(0, end);
}

function isValidUtf8Boundary(buf: Uint8Array, byteOffset: number): boolean {
  if (byteOffset < 0 || byteOffset > buf.length) return false;
  if (byteOffset === 0 || byteOffset === buf.length) return true;
  const byte = buf[byteOffset];
  if (byte === undefined) return false;
  return (byte & 0xc0) !== 0x80;
}

function parseFilterValue(raw: string | undefined | null): ThreadFilter {
  if (raw === 'archived' || raw === 'pinned' || raw === 'all' || raw === 'active') {
    return raw;
  }
  return 'active';
}

function buildFtsPhrase(queryText: string): string | null {
  const literal = literalTerm(queryText);
  const chars = Array.from(literal).filter((ch) => /[\p{L}\p{N}]/u.test(ch));
  if (chars.length === 0) return null;
  const escaped = chars.join(' ').replaceAll('"', '""');
  return `"${escaped}"`;
}

function makeExcerpt(text: string, needle: string): { caret: number; excerpt: string } {
  const lowerText = text.toLowerCase();
  const lowerNeedle = needle.trim().toLowerCase();
  const idx = lowerNeedle ? lowerText.indexOf(lowerNeedle) : -1;
  const caret = Math.max(idx, 0);
  const start = Math.max(0, caret - 40);
  const end = Math.min(text.length, start + 220);
  const slice = text.slice(start, end);
  return {
    caret,
    excerpt: start > 0 ? `…${slice}` : slice,
  };
}

export interface ThreadOpsStore {
  getFilter(): ThreadFilter;
  setFilter(filter: ThreadFilter): ThreadFilter;
  listThreads(input: {
    principalId: string;
    filter?: ThreadFilter;
    cursor: string | null;
    limit: number;
  }): { readonly items: ThreadListItem[]; readonly nextCursor: string | null };
  archiveThread(input: {
    principalId: string;
    threadId: string;
    archived: boolean;
    commandId: string;
  }): { readonly firstSeq: string; readonly lastSeq: string };
  /**
   * Marks the owner's thread an ephemeral side chat (`kind = 'side'`, migration v38): the list and
   * search leave it out. `parentThreadId` is kept only when it names another thread of the owner.
   * Idempotent: a replayed `thread.create` marks it again.
   */
  markSideThread(input: {
    principalId: string;
    threadId: string;
    parentThreadId: string | null;
  }): void;
  /**
   * Deletes the owner's side threads without an open turn, through `deleteThread` (`side-sweep:<threadId>`),
   * untouched since `olderThan` (ms), or `automated` for those of automations: their runs still show them.
   */
  sweepSideThreads(input: { principalId: string; olderThan: number; automated: number }): number;
  /**
   * Deletes a session for its owner: sets `thread.deleted_at` and logs `thread.deleted`. A deleted
   * thread is hidden from every list and search and reads as `not_found` afterwards. Idempotent
   * per command id.
   */
  deleteThread(input: { principalId: string; threadId: string; commandId: string }): {
    readonly firstSeq: string;
    readonly lastSeq: string;
  };
  pinThread(input: { principalId: string; threadId: string; pinned: boolean; commandId: string }): {
    readonly firstSeq: string;
    readonly lastSeq: string;
  };
  /**
   * Appends one thread-level (`turn_id` NULL) `inline_shell_run` row holding a finished, already
   * secret-masked inline shell run. Idempotent per `runId`: a repeat append returns the stored seq.
   */
  appendInlineShellRun(input: {
    principalId: string;
    threadId: string;
    runId: string;
    payload: unknown;
  }): { readonly seq: string };
  openThreadFull(input: {
    principalId: string;
    threadId: string;
    afterSeq: string | null;
    limit: number;
  }): {
    readonly threadId: string;
    readonly title: string;
    readonly archived: boolean;
    readonly pinned: boolean;
    readonly rows: Array<{
      readonly seq: string;
      readonly eventId: string;
      readonly turnId: string | null;
      readonly kind: string;
      readonly presetId: string;
      readonly presetVersion: number;
      readonly createdAt: number;
      readonly payloadJson: string;
      readonly tokenCount?: number;
      readonly isPinned?: boolean;
      readonly pinKind?: string | null;
    }>;
    readonly nextAfterSeq: string | null;
  };
  saveMessageParts(input: {
    principalId: string;
    threadId: string;
    turnId: string;
    parts: readonly MessagePartDescriptor[];
    profile: string;
  }): void;
  getMessageParts(input: {
    principalId: string;
    threadId: string;
    turnId: string;
    afterOrdinal: number;
    profile: string;
  }): HydratedMessagePart[];
  upsertSearchDoc(input: {
    sourceId: string;
    kind: 'turn' | 'checklist' | 'attachment';
    threadId: string;
    title: string;
    body: string;
  }): void;
  search(input: { principalId: string; text: string; limit: number }): SearchHitItem[];
  seedChecklistItems(input: {
    principalId: string;
    threadId: string;
    turnId: string;
    items: ReadonlyArray<{
      readonly itemId: string;
      readonly label: string;
      readonly checked?: boolean;
    }>;
  }): void;
  getChecklist(input: { principalId: string; threadId: string; turnId: string }): ChecklistItem[];
  grantIssue(input: { profile: string; refId: string; principalId: string }): void;
  grantRevoke(input: { profile: string; refId: string; principalId: string }): void;
  readAttachment(input: {
    profile: string;
    principalId: string;
    threadId: string;
    refId: string;
  }): {
    readonly threadId: string;
    readonly refId: string;
    readonly granted: boolean;
    readonly resourceKind?: 'issue' | 'pr';
    readonly title?: string;
    readonly summary?: string;
  };
  splitThread(input: {
    principalId: string;
    sourceThreadId: string;
    turnId: string;
    caretByte: number;
    commandId: string;
  }): {
    readonly threadId: string;
    readonly sourceThreadId: string;
    readonly sourceTurnId: string;
    readonly caretByte: number;
    readonly firstSeq: string;
    readonly lastSeq: string;
  };
  getTurnPromptMeta(input: { principalId: string; threadId: string; turnId: string }): {
    readonly prompt: string;
    readonly presetId: string;
    readonly route: 'fake' | 'openrouter' | 'acp';
    readonly harnessId: string | null;
    readonly modelId: string | null;
    readonly activeSkillPaths?: readonly string[];
    readonly providerId: string | null;
    readonly effort: ReasoningEffort | null;
    readonly permission: PermissionLevel | null;
    readonly status: 'open' | 'completed' | 'stopped';
  };
  getLatestTurnId(input: { principalId: string; threadId: string }): string | null;
  /** 1-based position of a turn in its thread; `null` for an unknown turn. */
  getTurnOrdinal(input: { principalId: string; threadId: string; turnId: string }): number | null;
  getTurnContextMessages(input: {
    principalId: string;
    threadId: string;
    beforeTurnId?: string;
    afterTurnId?: string;
    afterEventSeq?: number | null;
  }): {
    context: Array<{ role: 'user' | 'assistant'; content: string; pinned?: boolean }>;
    uiAnswerDelta: string[];
  };
  getTurnCommittedText(input: { principalId: string; threadId: string; turnId: string }): string;
  getOpenUiBlockSource(input: {
    principalId: string;
    threadId: string;
    blockId: string;
  }): { readonly blockId: string; readonly turnId: string; readonly source: string } | null;
  getLatestTurnOpenUiBlock(input: {
    principalId: string;
    threadId: string;
    beforeTurnId?: string;
  }): { readonly blockId: string; readonly turnId: string; readonly source: string } | null;
}

/** Journal facts the session recap reads in one indexed pass. */
export interface ThreadProgressFacts {
  readonly turnCount: number;
  readonly lastTurn: {
    readonly turnId: string;
    readonly status: 'open' | 'completed' | 'stopped';
    readonly needsReview: boolean;
    /** Time of the turn's newest journal row. */
    readonly at: number;
    readonly prompt: string;
  } | null;
  /**
   * The last turn's next open step: from its plan, or from its reply's `- [ ]` lines when it has no
   * plan. `null` when nothing is open.
   */
  readonly nextStep: string | null;
  /** Fingerprint of the last dismissed recap. */
  readonly dismissedRecap: string | null;
}

export interface ThreadOpsStore extends QueuedFollowupsOps {
  /**
   * Retitles a live thread when `canReplaceThreadTitle` allows it. Automatic sources only apply to
   * `kind = 'session'` threads; the two automatic phases also only while the thread has one turn.
   */
  setThreadTitle(input: {
    principalId: string;
    threadId: string;
    title: string;
    source: ThreadTitleSource;
  }): {
    readonly changed: boolean;
    readonly title: string;
    readonly titleSource: ThreadTitleSource;
  };
  getAutoTitles(): boolean;
  setAutoTitles(input: { enabled: boolean }): boolean;
  getThreadProgress(input: { principalId: string; threadId: string }): ThreadProgressFacts;
  dismissRecap(input: { principalId: string; threadId: string; fingerprint: string }): void;
}

/** Real SQLite thread-ops store operating cleanly over migrations 0001-0005. */
/**
 * @primitive ThreadOpsStore
 * @invariants Scopes thread reads to the principal; separates historical messages and new UI
 * answers by their journal sequence and applies the checkpoint watermark to both answer sets.
 * `setThreadTitle` applies the monotonic `title_source` rules in one transaction (`'user'` is locked).
 * @consumers SqliteWorkerClient, DurableChatService
 */
export function createThreadOpsStore(db: Database, now: () => number): ThreadOpsStore {
  let ftsReady = false;

  function ensureSearchFts(): void {
    if (ftsReady) return;
    db.run(
      `CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(
        source_id UNINDEXED,
        thread_id UNINDEXED,
        title_tok,
        body_tok
      )`,
    );
    // Backfill any pre-existing search_doc rows when search_fts was just initialized.
    const countFts = db.query<{ n: number }, []>('SELECT count(*) AS n FROM search_fts').get()?.n;
    const countDocs = db.query<{ n: number }, []>('SELECT count(*) AS n FROM search_doc').get()?.n;
    if ((countFts ?? 0) === 0 && (countDocs ?? 0) > 0) {
      const existing = db
        .query<{ source_id: string; thread_id: string | null; title: string; body: string }, []>(
          'SELECT source_id, thread_id, title, body FROM search_doc',
        )
        .all();
      const insertFts = db.prepare(
        'INSERT INTO search_fts (source_id, thread_id, title_tok, body_tok) VALUES (?1, ?2, ?3, ?4)',
      );
      for (const row of existing) {
        insertFts.run(
          row.source_id,
          row.thread_id ?? '',
          pretokenize(row.title),
          pretokenize(row.body),
        );
      }
    }
    ftsReady = true;
  }

  function assertOwnedThread(principalId: string, threadId: string): { title: string } {
    const row = db
      .query<{ owner_id: string; title: string; deleted_at: number | null }, [string]>(
        'SELECT owner_id, title, deleted_at FROM thread WHERE thread_id = ?1',
      )
      .get(threadId);
    if (!row || row.owner_id !== principalId || row.deleted_at !== null) {
      throw new DbError('not_found', 'thread not found');
    }
    return { title: row.title };
  }

  function storedReceipt(
    principalId: string,
    cmdId: string,
  ): { firstSeq: string; lastSeq: string } | null {
    const row = db
      .query<{ first_seq: string; last_seq: string }, [string, string]>(
        'SELECT CAST(first_seq AS TEXT) AS first_seq, CAST(last_seq AS TEXT) AS last_seq FROM command_receipt WHERE principal_id = ?1 AND cmd_id = ?2',
      )
      .get(principalId, cmdId);
    return row ? { firstSeq: row.first_seq, lastSeq: row.last_seq } : null;
  }

  function checkGrant(profile: string, refId: string, principalId: string): boolean {
    if (!isOpaqueRef(refId)) return false;
    const row = db
      .query<{ state: string }, [string, string, string]>(
        'SELECT state FROM grant WHERE profile = ?1 AND ref_id = ?2 AND principal = ?3',
      )
      .get(profile, refId, principalId);
    return row?.state === 'granted';
  }

  function upsertSearchDocInternal(input: {
    sourceId: string;
    kind: 'turn' | 'checklist' | 'attachment';
    threadId: string;
    title: string;
    body: string;
  }): void {
    ensureSearchFts();
    db.transaction(() => {
      db.run(
        `INSERT INTO search_doc (source_id, kind, thread_id, title, body)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(source_id) DO UPDATE SET
           kind = excluded.kind,
           thread_id = excluded.thread_id,
           title = excluded.title,
           body = excluded.body`,
        [input.sourceId, input.kind, input.threadId, input.title, input.body],
      );
      db.run('DELETE FROM search_fts WHERE source_id = ?1', [input.sourceId]);
      db.run(
        'INSERT INTO search_fts (source_id, thread_id, title_tok, body_tok) VALUES (?1, ?2, ?3, ?4)',
        [input.sourceId, input.threadId, pretokenize(input.title), pretokenize(input.body)],
      );
    }).immediate();
  }

  function getTurnCommittedTextInternal(threadId: string, turnId: string): Buffer {
    const rows = db
      .query<{ payload_json: string }, [string, string]>(
        `SELECT payload_json FROM event_log
         WHERE thread_id = ?1 AND turn_id = ?2 AND kind = 'text.range'
         ORDER BY seq ASC`,
      )
      .all(threadId, turnId);
    const chunks = rows.map((r) => {
      const parsed = JSON.parse(r.payload_json) as { text?: string };
      return Buffer.from(parsed.text ?? '', 'utf8');
    });
    return Buffer.concat(chunks);
  }

  return {
    getFilter(): ThreadFilter {
      const row = db
        .query<{ meta_value: string }, [string]>(
          'SELECT meta_value FROM profile_meta WHERE meta_key = ?1',
        )
        .get(FILTER_META_KEY);
      return parseFilterValue(row?.meta_value);
    },

    setFilter(filter: ThreadFilter): ThreadFilter {
      const normalized = parseFilterValue(filter);
      db.run(
        `INSERT INTO profile_meta (meta_key, meta_value) VALUES (?1, ?2)
         ON CONFLICT(meta_key) DO UPDATE SET meta_value = excluded.meta_value`,
        [FILTER_META_KEY, normalized],
      );
      return normalized;
    },

    listThreads({ principalId, filter, cursor, limit }) {
      const activeFilter = filter ? parseFilterValue(filter) : this.getFilter();
      const offset = cursor !== null && isCanonicalCursor(cursor) ? Number(cursor) : 0;
      const safeLimit = Math.max(1, Math.min(limit, 128));
      const filterClause = {
        active: 'tf.archived_at IS NULL',
        archived: 'tf.archived_at IS NOT NULL',
        pinned: 'tf.pinned_rank IS NOT NULL AND tf.archived_at IS NULL',
        all: '1 = 1',
      }[activeFilter];
      const rows = db
        .query<
          {
            thread_id: string;
            title: string;
            archived_at: number | null;
            pinned_rank: number | null;
            updated_at: number;
            created_seq: number;
            active_turn_id: string | null;
            subagent_count: number;
            last_reply: string | null;
            automated: number;
          },
          [string, number, number]
        >(
          `SELECT t.thread_id, t.title, tf.archived_at, tf.pinned_rank, t.updated_at,
                  t.rowid AS created_seq, EXISTS (SELECT 1 FROM automation_origin WHERE thread_id = t.thread_id) AS automated,
                  (SELECT turn_id FROM turn WHERE thread_id = t.thread_id AND status = 'open' LIMIT 1) AS active_turn_id,
                  (SELECT COUNT(*) FROM subagent_runs WHERE parent_thread_id = t.thread_id) AS subagent_count,
                  ${LAST_REPLY_SQL} AS last_reply
           FROM thread t
           LEFT JOIN thread_filter tf ON tf.thread_id = t.thread_id
           WHERE t.owner_id = ?1 AND t.deleted_at IS NULL AND t.kind = 'session' AND ${filterClause}
           ORDER BY (tf.pinned_rank IS NULL) ASC, tf.pinned_rank ASC, t.updated_at DESC, t.thread_id ASC
           LIMIT ?2 OFFSET ?3`,
        )
        .all(principalId, safeLimit + 1, offset);

      const hasMore = rows.length > safeLimit;
      const sliced = rows.slice(0, safeLimit);
      return {
        items: sliced.map((r) => ({
          threadId: r.thread_id,
          title: r.title,
          archived: r.archived_at !== null,
          pinned: r.pinned_rank !== null,
          updatedAt: r.updated_at,
          createdSeq: r.created_seq,
          activeTurnId: r.active_turn_id,
          ...(r.subagent_count > 0 ? { subagentCount: r.subagent_count } : {}),
          ...lastReplyField(r.last_reply),
          ...(r.automated ? { automated: true as const } : {}),
        })),
        nextCursor: hasMore ? String(offset + sliced.length) : null,
      };
    },

    appendInlineShellRun({ principalId, threadId, runId, payload }) {
      assertOwnedThread(principalId, threadId);
      const idempotencyKey = `inline-shell-run:${runId}`;
      const existing = db
        .query<{ seq: string }, [string, string]>(
          'SELECT CAST(seq AS TEXT) AS seq FROM event_log WHERE thread_id = ?1 AND idempotency_key = ?2',
        )
        .get(threadId, idempotencyKey);
      if (existing) return { seq: existing.seq };
      const inserted = db
        .query<{ seq: string }, [string, string, string, string, string, number]>(
          `INSERT INTO event_log (
             event_id, thread_id, turn_id, thread_rev, kind, payload_v, payload_json,
             actor_id, preset_id, preset_version, idempotency_key, created_at
           )
           SELECT ?1, ?2, NULL, (SELECT COALESCE(MAX(thread_rev), 0) + 1 FROM event_log WHERE thread_id = ?2),
             'inline_shell_run', 1, ?3, ?4, 'builder', 1, ?5, ?6
           RETURNING CAST(seq AS TEXT) AS seq`,
        )
        .get(
          uuidFromSeed(`evt:${threadId}:inline-shell-run:${runId}`),
          threadId,
          JSON.stringify(payload),
          principalId,
          idempotencyKey,
          now(),
        );
      if (!inserted) throw new DbError('worker_failed', 'inline shell run insert failed');
      return { seq: inserted.seq };
    },

    archiveThread({ principalId, threadId, archived, commandId }) {
      assertOwnedThread(principalId, threadId);
      const existing = storedReceipt(principalId, commandId);
      if (existing) return existing;

      const ts = now();
      const eventId = uuidFromSeed(`evt:${principalId}:${commandId}:archive`);
      const idempotencyKey = `idem:${principalId}:${commandId}`;
      const payloadJson = JSON.stringify({ archived });

      return db
        .transaction(() => {
          const inserted = db
            .query<{ seq: string }, [string, string, string, string, string, number]>(
              `INSERT INTO event_log (
                 event_id, thread_id, turn_id, thread_rev, kind, payload_v, payload_json,
                 actor_id, preset_id, preset_version, idempotency_key, created_at
               )
               SELECT ?1, ?2, NULL, (SELECT COALESCE(MAX(thread_rev), 0) + 1 FROM event_log WHERE thread_id = ?2),
                 'thread.archived', 1, ?3, ?4, 'builder', 1, ?5, ?6
               RETURNING CAST(seq AS TEXT) AS seq`,
            )
            .get(eventId, threadId, payloadJson, principalId, idempotencyKey, ts);
          if (!inserted) throw new DbError('worker_failed', 'archive insert failed');

          db.run(
            `INSERT INTO command_receipt (principal_id, cmd_id, request_digest, first_seq, last_seq)
             VALUES (?1, ?2, ?3, CAST(?4 AS INTEGER), CAST(?5 AS INTEGER))`,
            [principalId, commandId, digestValue(commandId), inserted.seq, inserted.seq],
          );

          db.run(
            `INSERT INTO thread_filter (thread_id, archived_at, pinned_rank, filter, updated_at)
             VALUES (?1, ?2, NULL, ?3, ?4)
             ON CONFLICT(thread_id) DO UPDATE SET
               archived_at = excluded.archived_at,
               filter = excluded.filter,
               updated_at = excluded.updated_at`,
            [threadId, archived ? ts : null, archived ? 'archived' : 'active', ts],
          );
          db.run(
            'UPDATE thread SET revision = revision + 1, updated_at = ?2 WHERE thread_id = ?1',
            [threadId, ts],
          );
          return { firstSeq: inserted.seq, lastSeq: inserted.seq };
        })
        .immediate();
    },

    markSideThread({ principalId, threadId, parentThreadId }) {
      assertOwnedThread(principalId, threadId);
      const parent =
        parentThreadId !== null && parentThreadId !== threadId
          ? (db
              .query<{ thread_id: string }, [string, string]>(
                'SELECT thread_id FROM thread WHERE thread_id = ?1 AND owner_id = ?2',
              )
              .get(parentThreadId, principalId)?.thread_id ?? null)
          : null;
      db.run("UPDATE thread SET kind = 'side', parent_thread_id = ?2 WHERE thread_id = ?1", [
        threadId,
        parent,
      ]);
    },

    sweepSideThreads({ principalId, olderThan, automated }) {
      const stale = db
        .query<{ thread_id: string }, [string, number, number]>(
          `SELECT t.thread_id FROM thread t LEFT JOIN automation_origin o USING (thread_id)
           WHERE t.owner_id = ?1 AND t.kind = 'side' AND t.deleted_at IS NULL AND t.updated_at < iif(o.depth, ?3, ?2)
             AND NOT EXISTS (SELECT 1 FROM turn WHERE thread_id = t.thread_id AND status = 'open')`,
        )
        .all(principalId, olderThan, automated);
      for (const { thread_id } of stale) {
        this.deleteThread({
          principalId,
          threadId: thread_id,
          commandId: `side-sweep:${thread_id}`,
        });
      }
      return stale.length;
    },

    deleteThread({ principalId, threadId, commandId }) {
      const existing = storedReceipt(principalId, commandId);
      if (existing) {
        // A retry of this same delete gets its receipt; the id reused for anything else does not.
        const recorded = db
          .query<{ kind: string; thread_id: string }, [string]>(
            'SELECT kind, thread_id FROM event_log WHERE seq = CAST(?1 AS INTEGER)',
          )
          .get(existing.firstSeq);
        if (recorded?.kind === 'thread.deleted' && recorded.thread_id === threadId) return existing;
        throw new DbError('journal_conflict', 'command id already used for another operation');
      }
      assertOwnedThread(principalId, threadId);

      const ts = now();
      const eventId = uuidFromSeed(`evt:${principalId}:${commandId}:delete`);
      const idempotencyKey = `idem:${principalId}:${commandId}`;

      return db
        .transaction(() => {
          const inserted = db
            .query<{ seq: string }, [string, string, string, string, string, number]>(
              `INSERT INTO event_log (
                 event_id, thread_id, turn_id, thread_rev, kind, payload_v, payload_json,
                 actor_id, preset_id, preset_version, idempotency_key, created_at
               )
               SELECT ?1, ?2, NULL, (SELECT COALESCE(MAX(thread_rev), 0) + 1 FROM event_log WHERE thread_id = ?2),
                 'thread.deleted', 1, ?3, ?4, 'builder', 1, ?5, ?6
               RETURNING CAST(seq AS TEXT) AS seq`,
            )
            .get(eventId, threadId, '{}', principalId, idempotencyKey, ts);
          if (!inserted) throw new DbError('worker_failed', 'delete insert failed');

          db.run(
            `INSERT INTO command_receipt (principal_id, cmd_id, request_digest, first_seq, last_seq)
             VALUES (?1, ?2, ?3, CAST(?4 AS INTEGER), CAST(?5 AS INTEGER))`,
            [principalId, commandId, digestValue(commandId), inserted.seq, inserted.seq],
          );
          db.run(
            'UPDATE thread SET deleted_at = ?2, revision = revision + 1, updated_at = ?2 WHERE thread_id = ?1',
            [threadId, ts],
          );
          // Subagent runs have no FK to `thread`; clear them in the same transaction so deletion
          // never acknowledges with orphaned subagent state behind.
          db.run('DELETE FROM subagent_runs WHERE parent_thread_id = ?1', [threadId]);
          if (
            db
              .query<{ name: string }, []>(
                "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'ephemeral_tool_artifacts'",
              )
              .get()
          ) {
            db.run('DELETE FROM ephemeral_tool_artifacts WHERE thread_id = ?1', [threadId]);
          }
          return { firstSeq: inserted.seq, lastSeq: inserted.seq };
        })
        .immediate();
    },

    pinThread({ principalId, threadId, pinned, commandId }) {
      assertOwnedThread(principalId, threadId);
      const existing = storedReceipt(principalId, commandId);
      if (existing) return existing;

      const ts = now();
      const eventId = uuidFromSeed(`evt:${principalId}:${commandId}:pin`);
      const idempotencyKey = `idem:${principalId}:${commandId}`;
      const payloadJson = JSON.stringify({ pinned });

      return db
        .transaction(() => {
          const inserted = db
            .query<{ seq: string }, [string, string, string, string, string, number]>(
              `INSERT INTO event_log (
                 event_id, thread_id, turn_id, thread_rev, kind, payload_v, payload_json,
                 actor_id, preset_id, preset_version, idempotency_key, created_at
               )
               SELECT ?1, ?2, NULL, (SELECT COALESCE(MAX(thread_rev), 0) + 1 FROM event_log WHERE thread_id = ?2),
                 'thread.pinned', 1, ?3, ?4, 'builder', 1, ?5, ?6
               RETURNING CAST(seq AS TEXT) AS seq`,
            )
            .get(eventId, threadId, payloadJson, principalId, idempotencyKey, ts);
          if (!inserted) throw new DbError('worker_failed', 'pin insert failed');

          db.run(
            `INSERT INTO command_receipt (principal_id, cmd_id, request_digest, first_seq, last_seq)
             VALUES (?1, ?2, ?3, CAST(?4 AS INTEGER), CAST(?5 AS INTEGER))`,
            [principalId, commandId, digestValue(commandId), inserted.seq, inserted.seq],
          );

          const maxRankRow = db
            .query<{ rank: number }, []>(
              'SELECT COALESCE(MAX(pinned_rank), 0) AS rank FROM thread_filter',
            )
            .get();
          const rank = pinned ? (maxRankRow?.rank ?? 0) + 1 : null;

          db.run(
            `INSERT INTO thread_filter (thread_id, archived_at, pinned_rank, filter, updated_at)
             VALUES (?1, NULL, ?2, ?3, ?4)
             ON CONFLICT(thread_id) DO UPDATE SET
               pinned_rank = excluded.pinned_rank,
               updated_at = excluded.updated_at`,
            [threadId, rank, pinned ? 'pinned' : 'active', ts],
          );
          db.run(
            'UPDATE thread SET revision = revision + 1, updated_at = ?2 WHERE thread_id = ?1',
            [threadId, ts],
          );
          return { firstSeq: inserted.seq, lastSeq: inserted.seq };
        })
        .immediate();
    },

    openThreadFull({ principalId, threadId, afterSeq, limit }) {
      const meta = assertOwnedThread(principalId, threadId);
      if (afterSeq !== null && !isCanonicalCursor(afterSeq)) {
        throw new DbError('malformed', 'invalid cursor');
      }
      const safeLimit = Math.max(1, Math.min(limit, 16));
      const filterRow = db
        .query<{ archived_at: number | null; pinned_rank: number | null }, [string]>(
          'SELECT archived_at, pinned_rank FROM thread_filter WHERE thread_id = ?1',
        )
        .get(threadId);

      const hasMeta = hasEventMetadataColumns(db);
      const selectCols = hasMeta
        ? 'CAST(seq AS TEXT) AS seq, event_id, turn_id, kind, preset_id, preset_version, created_at, payload_json, token_count, is_pinned, pin_kind'
        : 'CAST(seq AS TEXT) AS seq, event_id, turn_id, kind, preset_id, preset_version, created_at, payload_json';
      const rows =
        afterSeq === null
          ? db
              .query<RawEventRow, [string, number]>(
                `SELECT ${selectCols}
                 FROM event_log
                 WHERE thread_id = ?1
                 ORDER BY event_log.seq ASC
                 LIMIT ?2`,
              )
              .all(threadId, safeLimit)
          : db
              .query<RawEventRow, [string, string, number]>(
                `SELECT ${selectCols}
                 FROM event_log
                 WHERE thread_id = ?1 AND event_log.seq > CAST(?2 AS INTEGER)
                 ORDER BY event_log.seq ASC
                 LIMIT ?3`,
              )
              .all(threadId, afterSeq, safeLimit);

      return {
        threadId,
        title: meta.title,
        archived: (filterRow?.archived_at ?? null) !== null,
        pinned: (filterRow?.pinned_rank ?? null) !== null,
        rows: rows.map((r) => ({
          seq: r.seq,
          eventId: r.event_id,
          turnId: r.turn_id,
          kind: r.kind,
          presetId: r.preset_id,
          presetVersion: r.preset_version,
          createdAt: r.created_at,
          payloadJson: r.payload_json,
          ...(r.token_count !== undefined ? { tokenCount: r.token_count } : {}),
          ...(r.is_pinned !== undefined ? { isPinned: r.is_pinned === 1 } : {}),
          ...(r.pin_kind !== undefined ? { pinKind: r.pin_kind } : {}),
        })),
        nextAfterSeq: rows.length === safeLimit ? (rows[rows.length - 1]?.seq ?? null) : null,
      };
    },

    saveMessageParts({ principalId, threadId, turnId, parts, profile }) {
      assertOwnedThread(principalId, threadId);
      db.transaction(() => {
        db.run('DELETE FROM message_part WHERE message_id = ?1', [turnId]);
        parts.forEach((part, ordinal) => {
          if (part.kind === 'text') {
            db.run(
              `INSERT INTO message_part (message_id, ordinal, kind, text, digest, blob_ref)
               VALUES (?1, ?2, 'text', ?3, NULL, NULL)`,
              [turnId, ordinal, part.text],
            );
            return;
          }
          if (part.kind === 'image') {
            const refMeta = JSON.stringify({
              kind: 'image',
              mediaType: part.mediaType,
              width: part.width,
              height: part.height,
              label: part.label,
            });
            db.run(
              `INSERT INTO blob_desc (digest, media_type, width, height, bytes, profile, local_ref)
               VALUES (?1, ?2, ?3, ?4, 0, ?5, ?6)
               ON CONFLICT(digest) DO NOTHING`,
              [
                part.digest,
                part.mediaType,
                part.width,
                part.height,
                profile,
                `blob:${part.digest}`,
              ],
            );
            db.run(
              `INSERT INTO message_part (message_id, ordinal, kind, text, digest, blob_ref)
               VALUES (?1, ?2, 'blob', NULL, ?3, ?4)`,
              [turnId, ordinal, part.digest, refMeta],
            );
            return;
          }
          const refMeta = JSON.stringify({
            kind: 'forge_ref',
            refId: part.refId,
            label: part.label,
            resourceKind: part.resourceKind,
            caret: part.caret,
          });
          db.run(
            `INSERT INTO message_part (message_id, ordinal, kind, text, digest, blob_ref)
             VALUES (?1, ?2, 'blob', NULL, NULL, ?3)`,
            [turnId, ordinal, refMeta],
          );
        });
      }).immediate();
    },

    getMessageParts({ principalId, threadId, turnId, afterOrdinal, profile }) {
      assertOwnedThread(principalId, threadId);
      const rows = db
        .query<
          {
            ordinal: number;
            kind: string;
            text: string | null;
            digest: string | null;
            blob_ref: string | null;
          },
          [string, number, string]
        >(
          `SELECT ordinal, kind, text, digest, blob_ref
           FROM message_part
           WHERE message_id = ?1 AND ordinal >= ?2
             AND (EXISTS (SELECT 1 FROM turn WHERE turn_id = ?1 AND thread_id = ?3)
               OR EXISTS (SELECT 1 FROM event_log WHERE turn_id = ?1 AND thread_id = ?3))
           ORDER BY ordinal ASC`,
        )
        .all(turnId, afterOrdinal, threadId);

      return rows.map((r) => {
        if (r.kind === 'text') {
          return {
            ordinal: r.ordinal,
            kind: 'text',
            text: r.text ?? '',
          };
        }
        let parsed: Record<string, unknown> = {};
        if (r.blob_ref) {
          try {
            parsed = JSON.parse(r.blob_ref) as Record<string, unknown>;
          } catch {
            parsed = {};
          }
        }
        if (parsed.kind === 'forge_ref' && typeof parsed.refId === 'string') {
          const granted = checkGrant(profile, parsed.refId, principalId);
          return {
            ordinal: r.ordinal,
            kind: 'forge_ref',
            refId: parsed.refId,
            label: granted
              ? typeof parsed.label === 'string'
                ? parsed.label
                : parsed.refId
              : '[unavailable]',
            resourceKind: parsed.resourceKind === 'pr' ? 'pr' : 'issue',
            denied: !granted,
          };
        }
        return {
          ordinal: r.ordinal,
          kind: 'image',
          digest: r.digest ?? undefined,
          mediaType:
            parsed.mediaType === 'image/png' ||
            parsed.mediaType === 'image/jpeg' ||
            parsed.mediaType === 'image/webp' ||
            parsed.mediaType === 'image/gif'
              ? parsed.mediaType
              : undefined,
          width: typeof parsed.width === 'number' ? parsed.width : undefined,
          height: typeof parsed.height === 'number' ? parsed.height : undefined,
          label: typeof parsed.label === 'string' ? parsed.label : 'image',
        };
      });
    },

    upsertSearchDoc(input) {
      upsertSearchDocInternal(input);
    },

    search({ principalId, text, limit }) {
      ensureSearchFts();
      const phrase = buildFtsPhrase(text);
      if (!phrase) return [];
      const safeLimit = Math.max(1, Math.min(limit, 128));
      const rows = db
        .query<
          {
            source_id: string;
            thread_id: string;
            title: string;
            body: string;
            seq: string;
          },
          [string, string, number]
        >(
          `SELECT sd.source_id, sd.thread_id, sd.title, sd.body,
                  COALESCE(
                    (SELECT CAST(MAX(seq) AS TEXT) FROM event_log el WHERE el.thread_id = sd.thread_id),
                    '1'
                  ) AS seq
           FROM search_fts f
           JOIN search_doc sd ON sd.source_id = f.source_id
           JOIN thread t ON t.thread_id = sd.thread_id
           WHERE search_fts MATCH ?1 AND t.owner_id = ?2 AND t.deleted_at IS NULL AND t.kind = 'session'
           ORDER BY bm25(search_fts) ASC
           LIMIT ?3`,
        )
        .all(phrase, principalId, safeLimit);

      const cleanNeedle = literalTerm(text);
      return rows.map((row) => {
        const { caret, excerpt } = makeExcerpt(row.body || row.title, cleanNeedle);
        return {
          sourceId: row.source_id,
          threadId: row.thread_id,
          seq: row.seq,
          caret,
          title: row.title,
          excerpt,
        };
      });
    },

    setThreadTitle({ principalId, threadId, title, source }) {
      const clean = truncateUtf8(title.trim(), 256);
      if (!clean) throw new DbError('invalid_event', 'thread title is empty');
      return db
        .transaction(() => {
          assertOwnedThread(principalId, threadId);
          const row = db
            .query<
              { title: string; source: ThreadTitleSource; kind: string; turns: number },
              [string]
            >(
              `SELECT title, title_source AS source, kind,
                      (SELECT COUNT(*) FROM turn WHERE thread_id = thread.thread_id) AS turns
                 FROM thread WHERE thread_id = ?1`,
            )
            .get(threadId);
          if (!row) throw new DbError('not_found', 'thread not found');
          // Later turns may run on a fresh agent session, whose title describes only that part.
          const firstTurnOnly = source !== 'user';
          const allowed =
            canReplaceThreadTitle(row.source, source) &&
            (source === 'user' || row.kind === 'session') &&
            (!firstTurnOnly || row.turns === 1);
          if (!allowed || (row.title === clean && row.source === source)) {
            return { changed: false, title: row.title, titleSource: row.source };
          }
          // `updated_at` is left alone: a title is not activity and must not reorder the list.
          db.run('UPDATE thread SET title = ?2, title_source = ?3 WHERE thread_id = ?1', [
            threadId,
            clean,
            source,
          ]);
          if (row.kind === 'session') {
            const sourceId = `th:${threadId.slice(0, 36)}`;
            upsertSearchDocInternal({
              sourceId,
              kind: 'turn',
              threadId,
              title: clean,
              body: clean,
            });
          }
          return { changed: true, title: clean, titleSource: source };
        })
        .immediate();
    },

    getAutoTitles() {
      const row = db
        .query<{ meta_value: string }, [string]>(
          'SELECT meta_value FROM profile_meta WHERE meta_key = ?1',
        )
        .get(AUTO_TITLES_META_KEY);
      return row?.meta_value !== '0';
    },

    setAutoTitles({ enabled }) {
      db.run(
        `INSERT INTO profile_meta (meta_key, meta_value) VALUES (?1, ?2)
         ON CONFLICT(meta_key) DO UPDATE SET meta_value = excluded.meta_value`,
        [AUTO_TITLES_META_KEY, enabled ? '1' : '0'],
      );
      return enabled;
    },

    getThreadProgress({ principalId, threadId }) {
      assertOwnedThread(principalId, threadId);
      const last = db
        .query<
          {
            turnId: string;
            ordinal: number;
            status: 'open' | 'completed' | 'stopped';
            needsReview: number;
            at: number | null;
            prompt: string | null;
          },
          [string]
        >(
          `SELECT t.turn_id AS turnId, t.ordinal AS ordinal, t.status AS status,
                  t.needs_review AS needsReview,
                  (SELECT MAX(created_at) FROM event_log e
                    WHERE e.thread_id = t.thread_id AND e.turn_id = t.turn_id) AS at,
                  (SELECT json_extract(payload_json, '$.prompt') FROM event_log e
                    WHERE e.thread_id = t.thread_id AND e.turn_id = t.turn_id
                      AND e.kind = 'turn.started' LIMIT 1) AS prompt
             FROM turn t WHERE t.thread_id = ?1 ORDER BY t.ordinal DESC LIMIT 1`,
        )
        .get(threadId);
      const plan = last
        ? db
            .query<{ entries: string | null }, [string, string]>(
              `SELECT json_extract(payload_json, '$.entries') AS entries FROM event_log
                WHERE thread_id = ?1 AND turn_id = ?2 AND kind = 'plan.update'
                ORDER BY seq DESC LIMIT 1`,
            )
            .get(threadId, last.turnId)?.entries
        : null;
      let planned: Array<{ content: string; status?: string }> = [];
      if (plan) {
        try {
          const parsed: unknown = JSON.parse(plan);
          if (Array.isArray(parsed)) {
            planned = parsed.filter(
              (entry): entry is { content: string; status?: string } =>
                typeof entry === 'object' &&
                entry !== null &&
                typeof (entry as { content?: unknown }).content === 'string' &&
                (entry as { content: string }).content.length > 0,
            );
          }
        } catch {
          // Malformed plan JSON falls back to the reply checklist.
        }
      }
      // Same list the plan dock shows; the reply's own checklist only stands in for a missing plan.
      const nextStep =
        planned.length > 0
          ? (
              planned.find((entry) => entry.status === 'in_progress') ??
              planned.find((entry) => entry.status !== 'completed')
            )?.content
          : last
            ? this.getChecklist({ principalId, threadId, turnId: last.turnId })
                .sort((a, b) => a.itemId.localeCompare(b.itemId, 'en', { numeric: true }))
                .find((item) => !item.checked)?.label
            : undefined;
      const dismissed = db
        .query<{ meta_value: string }, [string]>(
          'SELECT meta_value FROM profile_meta WHERE meta_key = ?1',
        )
        .get(`${RECAP_DISMISSED_PREFIX}${threadId}`);
      return {
        turnCount: last?.ordinal ?? 0,
        lastTurn: last
          ? {
              turnId: last.turnId,
              status: last.status,
              needsReview: last.needsReview === 1,
              at: last.at ?? 0,
              prompt: last.prompt ?? '',
            }
          : null,
        nextStep: nextStep ?? null,
        dismissedRecap: dismissed?.meta_value ?? null,
      };
    },

    dismissRecap({ principalId, threadId, fingerprint }) {
      assertOwnedThread(principalId, threadId);
      db.run(
        `INSERT INTO profile_meta (meta_key, meta_value) VALUES (?1, ?2)
         ON CONFLICT(meta_key) DO UPDATE SET meta_value = excluded.meta_value`,
        [`${RECAP_DISMISSED_PREFIX}${threadId}`, fingerprint],
      );
    },

    seedChecklistItems({ principalId, threadId, turnId, items }) {
      assertOwnedThread(principalId, threadId);
      if (items.length === 0) return;
      db.transaction(() => {
        for (const item of items) {
          db.run(
            `INSERT OR IGNORE INTO checklist_item (thread_id, turn_id, item_id, checked, revision)
             VALUES (?1, ?2, ?3, ?4, 0)`,
            [threadId, turnId, item.itemId, item.checked ? 1 : 0],
          );
          db.run(
            `INSERT INTO profile_meta (meta_key, meta_value) VALUES (?1, ?2)
             ON CONFLICT(meta_key) DO UPDATE SET meta_value = excluded.meta_value`,
            [`chk_label:${threadId}:${turnId}:${item.itemId}`, item.label],
          );
        }
      }).immediate();
    },

    getChecklist({ principalId, threadId, turnId }) {
      assertOwnedThread(principalId, threadId);
      const rows = db
        .query<{ item_id: string; checked: number; revision: number }, [string, string]>(
          `SELECT item_id, checked, revision
           FROM checklist_item
           WHERE thread_id = ?1 AND turn_id = ?2
           ORDER BY item_id ASC`,
        )
        .all(threadId, turnId);
      return rows.map((row) => {
        const labelRow = db
          .query<{ meta_value: string }, [string]>(
            'SELECT meta_value FROM profile_meta WHERE meta_key = ?1',
          )
          .get(`chk_label:${threadId}:${turnId}:${row.item_id}`);
        return {
          itemId: row.item_id,
          label: labelRow?.meta_value ?? row.item_id,
          checked: row.checked === 1,
          revision: row.revision,
        };
      });
    },

    grantIssue({ profile, refId, principalId }) {
      if (!isOpaqueRef(refId)) {
        throw new DbError('not_found', 'invalid attachment reference');
      }
      db.run(
        `INSERT INTO grant (profile, ref_id, principal, state, revision)
         VALUES (?1, ?2, ?3, 'granted', 1)
         ON CONFLICT(profile, ref_id, principal) DO UPDATE SET
           state = 'granted',
           revision = revision + 1`,
        [profile, refId, principalId],
      );
    },

    grantRevoke({ profile, refId, principalId }) {
      if (!isOpaqueRef(refId)) {
        throw new DbError('not_found', 'invalid attachment reference');
      }
      db.run(
        `INSERT INTO grant (profile, ref_id, principal, state, revision)
         VALUES (?1, ?2, ?3, 'revoked', 1)
         ON CONFLICT(profile, ref_id, principal) DO UPDATE SET
           state = 'revoked',
           revision = revision + 1`,
        [profile, refId, principalId],
      );
    },

    readAttachment({ profile, principalId, threadId, refId }) {
      assertOwnedThread(principalId, threadId);
      if (!checkGrant(profile, refId, principalId)) {
        return {
          threadId,
          refId,
          granted: false,
        };
      }
      const item = catalogForRef(refId);
      return {
        threadId,
        refId,
        granted: true,
        resourceKind: item.resourceKind,
        title: item.title,
        summary: item.summary,
      };
    },

    splitThread({ principalId, sourceThreadId, turnId, caretByte, commandId }) {
      const sourceMeta = assertOwnedThread(principalId, sourceThreadId);
      if (!Number.isInteger(caretByte) || caretByte < 0) {
        throw new DbError('malformed', 'invalid caretByte');
      }
      const targetTurn = db
        .query<{ ordinal: number }, [string, string]>(
          'SELECT ordinal FROM turn WHERE thread_id = ?1 AND turn_id = ?2',
        )
        .get(sourceThreadId, turnId);
      if (!targetTurn) {
        throw new DbError('not_found', 'turn not found');
      }

      const existingMeta = db
        .query<{ meta_value: string }, [string]>(
          'SELECT meta_value FROM profile_meta WHERE meta_key = ?1',
        )
        .get(`${SPLIT_CMD_PREFIX}${principalId}:${commandId}`);
      const existingReceipt = storedReceipt(principalId, commandId);
      if (existingMeta && existingReceipt) {
        return {
          threadId: existingMeta.meta_value,
          sourceThreadId,
          sourceTurnId: turnId,
          caretByte,
          firstSeq: existingReceipt.firstSeq,
          lastSeq: existingReceipt.lastSeq,
        };
      }

      const textBuf = getTurnCommittedTextInternal(sourceThreadId, turnId);
      if (caretByte > textBuf.length || !isValidUtf8Boundary(textBuf, caretByte)) {
        throw new DbError('malformed', 'caretByte does not align to UTF-8 boundary');
      }

      const newThreadId = uuidFromSeed(
        `split-thread:${principalId}:${commandId}:${sourceThreadId}:${turnId}`,
      );
      const newTitle = truncateUtf8(`${sourceMeta.title} (split)`, 256);
      const ts = now();

      const sourceTurns = db
        .query<{ turn_id: string; ordinal: number; status: string }, [string, number]>(
          `SELECT turn_id, ordinal, status
           FROM turn
           WHERE thread_id = ?1 AND ordinal <= ?2
           ORDER BY ordinal ASC`,
        )
        .all(sourceThreadId, targetTurn.ordinal);

      const copyResult = db
        .transaction(() => {
          db.run(
            `INSERT INTO thread (thread_id, owner_id, title, revision, updated_at, project)
             VALUES (?1, ?2, ?3, 1, ?4, 'default')`,
            [newThreadId, principalId, newTitle, ts],
          );
          db.run(
            `INSERT INTO thread_filter (thread_id, archived_at, pinned_rank, filter, updated_at)
             VALUES (?1, NULL, NULL, 'active', ?2)`,
            [newThreadId, ts],
          );

          const insertEvent = db.query<
            { seq: string },
            [string, string, string | null, string, string, string, string, number, string, number]
          >(
            `INSERT INTO event_log (
               event_id, thread_id, turn_id, thread_rev, kind, payload_v, payload_json,
               actor_id, preset_id, preset_version, idempotency_key, created_at
             )
             SELECT ?1, ?2, ?3, (SELECT COALESCE(MAX(thread_rev), 0) + 1 FROM event_log WHERE thread_id = ?2),
               ?4, 1, ?5, ?6, ?7, ?8, ?9, ?10
             RETURNING CAST(seq AS TEXT) AS seq`,
          );

          let firstSeq: string | undefined;
          let lastSeq: string | undefined;
          let eventOrdinal = 0;

          const pushEvent = (
            targetTurnId: string | null,
            kind: string,
            payload: unknown,
            presetId: string,
            presetVersion: number,
            createdAt: number,
          ) => {
            eventOrdinal += 1;
            const row = insertEvent.get(
              uuidFromSeed(`split-evt:${newThreadId}:${eventOrdinal}`),
              newThreadId,
              targetTurnId,
              kind,
              JSON.stringify(payload),
              principalId,
              presetId,
              presetVersion,
              `split-idem:${newThreadId}:${eventOrdinal}`,
              createdAt,
            );
            if (!row) throw new DbError('worker_failed', 'split event insert failed');
            firstSeq ??= row.seq;
            lastSeq = row.seq;
          };

          pushEvent(
            null,
            'thread.created',
            {
              title: newTitle,
              provenance: { sourceThreadId, sourceTurnId: turnId, caretByte },
            },
            'builder',
            1,
            ts,
          );

          const searchableChunks: string[] = [];

          for (const st of sourceTurns) {
            const newTurnId = uuidFromSeed(`split-turn:${newThreadId}:${st.turn_id}`);
            const turnEvents = db
              .query<RawEventRow, [string, string]>(
                `SELECT CAST(seq AS TEXT) AS seq, event_id, turn_id, kind, preset_id, preset_version, created_at, payload_json
                 FROM event_log
                 WHERE thread_id = ?1 AND turn_id = ?2
                 ORDER BY event_log.seq ASC`,
              )
              .all(sourceThreadId, st.turn_id);

            const isTarget = st.turn_id === turnId;
            const copiedStatus = st.status === 'open' ? 'stopped' : st.status;
            const committedByteEnd = isTarget
              ? caretByte
              : getTurnCommittedTextInternal(sourceThreadId, st.turn_id).length;

            db.run(
              `INSERT INTO turn (turn_id, thread_id, ordinal, status, needs_review, committed_byte_end)
               VALUES (?1, ?2, ?3, ?4, 0, ?5)`,
              [newTurnId, newThreadId, st.ordinal, copiedStatus, committedByteEnd],
            );

            // Copy ordered message_part rows verbatim for rechecking at read time.
            const parts = db
              .query<
                {
                  ordinal: number;
                  kind: string;
                  text: string | null;
                  digest: string | null;
                  blob_ref: string | null;
                },
                [string]
              >(
                'SELECT ordinal, kind, text, digest, blob_ref FROM message_part WHERE message_id = ?1 ORDER BY ordinal ASC',
              )
              .all(st.turn_id);
            for (const part of parts) {
              db.run(
                `INSERT INTO message_part (message_id, ordinal, kind, text, digest, blob_ref)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
                [newTurnId, part.ordinal, part.kind, part.text, part.digest, part.blob_ref],
              );
            }

            let startedPreset: string = 'builder';
            let startedCreated = ts;

            for (const ev of turnEvents) {
              if (ev.kind === 'turn.started') {
                startedPreset = ev.preset_id;
                startedCreated = ev.created_at;
                const parsed = JSON.parse(ev.payload_json) as { prompt?: string };
                if (typeof parsed.prompt === 'string') {
                  searchableChunks.push(parsed.prompt);
                }
                pushEvent(
                  newTurnId,
                  'turn.started',
                  JSON.parse(ev.payload_json),
                  ev.preset_id,
                  ev.preset_version,
                  ev.created_at,
                );
              } else if (!isTarget && (ev.kind === 'text.range' || ev.kind === 'turn.ended')) {
                if (ev.kind === 'text.range') {
                  const parsed = JSON.parse(ev.payload_json) as { text?: string };
                  if (typeof parsed.text === 'string') {
                    searchableChunks.push(parsed.text);
                  }
                }
                pushEvent(
                  newTurnId,
                  ev.kind,
                  JSON.parse(ev.payload_json),
                  ev.preset_id,
                  ev.preset_version,
                  ev.created_at,
                );
              }
            }

            if (isTarget) {
              if (caretByte > 0) {
                const slicedText = textBuf.subarray(0, caretByte).toString('utf8');
                searchableChunks.push(slicedText);
                pushEvent(
                  newTurnId,
                  'text.range',
                  { startByte: 0, text: slicedText },
                  startedPreset,
                  1,
                  startedCreated,
                );
              }
              pushEvent(
                newTurnId,
                'turn.ended',
                { status: 'completed', needsReview: false, reason: 'completed', usage: null },
                startedPreset,
                1,
                ts,
              );
            }
          }

          if (!firstSeq || !lastSeq) {
            throw new DbError('worker_failed', 'split produced zero events');
          }

          db.run(
            `INSERT INTO command_receipt (principal_id, cmd_id, request_digest, first_seq, last_seq)
             VALUES (?1, ?2, ?3, CAST(?4 AS INTEGER), CAST(?5 AS INTEGER))`,
            [principalId, commandId, digestValue(commandId), firstSeq, lastSeq],
          );
          db.run(
            `INSERT INTO profile_meta (meta_key, meta_value) VALUES (?1, ?2)
             ON CONFLICT(meta_key) DO UPDATE SET meta_value = excluded.meta_value`,
            [`${SPLIT_CMD_PREFIX}${principalId}:${commandId}`, newThreadId],
          );

          return { firstSeq, lastSeq, searchText: searchableChunks.join('\n') };
        })
        .immediate();

      if (copyResult.searchText.trim().length > 0) {
        upsertSearchDocInternal({
          sourceId: `t:${newThreadId}`,
          kind: 'turn',
          threadId: newThreadId,
          title: newTitle,
          body: copyResult.searchText,
        });
      }

      return {
        threadId: newThreadId,
        sourceThreadId,
        sourceTurnId: turnId,
        caretByte,
        firstSeq: copyResult.firstSeq,
        lastSeq: copyResult.lastSeq,
      };
    },

    getTurnPromptMeta({ principalId, threadId, turnId }) {
      assertOwnedThread(principalId, threadId);
      const turnRow = db
        .query<{ status: 'open' | 'completed' | 'stopped' }, [string, string]>(
          'SELECT status FROM turn WHERE thread_id = ?1 AND turn_id = ?2',
        )
        .get(threadId, turnId);
      const startEv = db
        .query<{ preset_id: string; payload_json: string }, [string, string]>(
          `SELECT preset_id, payload_json
           FROM event_log
           WHERE thread_id = ?1 AND turn_id = ?2 AND kind = 'turn.started'
           LIMIT 1`,
        )
        .get(threadId, turnId);
      if (!turnRow || !startEv) {
        throw new DbError('not_found', 'turn not found');
      }
      const payload = JSON.parse(startEv.payload_json) as {
        prompt?: string;
        agent?: {
          route?: 'fake' | 'openrouter' | 'acp';
          harnessId?: string | null;
          modelId?: unknown;
          activeSkillPaths?: unknown;
          providerId?: unknown;
          effort?: unknown;
          permission?: unknown;
        };
      };
      const route =
        payload.agent?.route === 'openrouter'
          ? 'openrouter'
          : payload.agent?.route === 'acp'
            ? 'acp'
            : 'fake';
      const modelId = modelIdSchema.safeParse(payload.agent?.modelId);
      const effort = reasoningEffortSchema.safeParse(payload.agent?.effort);
      const permission = permissionLevelSchema.safeParse(payload.agent?.permission);
      return {
        prompt: payload.prompt ?? '',
        presetId: startEv.preset_id,
        route,
        harnessId: typeof payload.agent?.harnessId === 'string' ? payload.agent.harnessId : null,
        modelId: modelId.success ? modelId.data : null,
        ...(Array.isArray(payload.agent?.activeSkillPaths)
          ? {
              activeSkillPaths: payload.agent.activeSkillPaths
                .filter((path): path is string => typeof path === 'string' && path.length <= 512)
                .slice(0, 8),
            }
          : {}),
        providerId:
          typeof payload.agent?.providerId === 'string' &&
          /^[A-Za-z0-9._:+-]{1,64}$/.test(payload.agent.providerId)
            ? payload.agent.providerId
            : null,
        effort: effort.success ? effort.data : null,
        permission: permission.success ? permission.data : null,
        status: turnRow.status,
      };
    },

    getTurnOrdinal({ principalId, threadId, turnId }) {
      assertOwnedThread(principalId, threadId);
      return (
        db
          .query<{ ordinal: number }, [string, string]>(
            'SELECT ordinal FROM turn WHERE thread_id = ?1 AND turn_id = ?2',
          )
          .get(threadId, turnId)?.ordinal ?? null
      );
    },

    getLatestTurnId({ principalId, threadId }) {
      assertOwnedThread(principalId, threadId);
      return (
        db
          .query<{ turn_id: string }, [string]>(
            'SELECT turn_id FROM turn WHERE thread_id = ? ORDER BY ordinal DESC LIMIT 1',
          )
          .get(threadId)?.turn_id ?? null
      );
    },
    getTurnContextMessages({ principalId, threadId, beforeTurnId, afterTurnId, afterEventSeq }) {
      assertOwnedThread(principalId, threadId);
      const turns = db
        .query<{ turn_id: string }, [string]>(
          'SELECT turn_id FROM turn WHERE thread_id = ?1 ORDER BY ordinal ASC',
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
      for (const [index, row] of turns.entries()) {
        if (beforeTurnId && row.turn_id === beforeTurnId) break;
        const retainUser = index > cutoff || pins.has(`turn:${row.turn_id}:user`);
        const retainAssistant = index > cutoff || pins.has(`turn:${row.turn_id}:assistant`);
        if (!retainUser && !retainAssistant) continue;
        const startEv = db
          .query<{ payload_json: string }, [string, string]>(
            `SELECT payload_json FROM event_log WHERE thread_id = ?1 AND turn_id = ?2 AND kind = 'turn.started' LIMIT 1`,
          )
          .get(threadId, row.turn_id);
        if (retainUser && startEv) {
          const parsed = JSON.parse(startEv.payload_json) as { prompt?: string };
          if (parsed.prompt) {
            context.push({
              role: 'user',
              content: parsed.prompt,
              ...(pins.has(`turn:${row.turn_id}:user`) ? { pinned: true } : {}),
            });
          }
        }
        if (retainAssistant) {
          const replyBuf = getTurnCommittedTextInternal(threadId, row.turn_id);
          if (replyBuf.length > 0) {
            context.push({
              role: 'assistant',
              content: replyBuf.toString('utf8'),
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
            "SELECT MAX(seq) AS seq FROM event_log WHERE thread_id = ? AND kind = 'turn.started' AND (? IS NULL OR seq < ?)",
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
           AND (? IS NULL OR seq < ?)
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
    },

    getTurnCommittedText({ principalId, threadId, turnId }) {
      assertOwnedThread(principalId, threadId);
      return getTurnCommittedTextInternal(threadId, turnId).toString('utf8');
    },

    getOpenUiBlockSource({ principalId, threadId, blockId }) {
      assertOwnedThread(principalId, threadId);
      if (!blockId.trim()) return null;
      const rows = db
        .query<{ turn_id: string | null; payload_json: string }, [string]>(
          "SELECT turn_id, payload_json FROM event_log WHERE thread_id = ?1 AND kind = 'ui.spec_patch' ORDER BY seq ASC",
        )
        .all(threadId);
      let latestSource: string | null = null;
      let ownerTurnId = '';
      for (const row of rows) {
        try {
          const payload = JSON.parse(row.payload_json) as {
            blockId?: string;
            patches?: Array<{ op?: string; path?: string; value?: unknown }>;
          };
          if (payload.blockId !== blockId || !Array.isArray(payload.patches)) continue;
          if (!ownerTurnId && row.turn_id) ownerTurnId = row.turn_id;
          for (const op of payload.patches) {
            if (
              op &&
              (op.op === 'add' || op.op === 'replace') &&
              op.path === '/state/openuiSource' &&
              typeof op.value === 'string' &&
              op.value.trim().length > 0
            ) {
              latestSource = op.value;
            }
          }
        } catch {
          // Ignore malformed event_log rows.
        }
      }
      return latestSource ? { blockId, turnId: ownerTurnId, source: latestSource } : null;
    },

    getLatestTurnOpenUiBlock({ principalId, threadId, beforeTurnId }) {
      assertOwnedThread(principalId, threadId);
      const turns = db
        .query<{ turn_id: string }, [string]>(
          'SELECT turn_id FROM turn WHERE thread_id = ?1 ORDER BY ordinal ASC',
        )
        .all(threadId);
      const beforeIdx = beforeTurnId ? turns.findIndex((t) => t.turn_id === beforeTurnId) : -1;
      const prevTurn =
        beforeIdx > 0
          ? turns[beforeIdx - 1]
          : beforeIdx === -1 && turns.length > 0
            ? turns[turns.length - 1]
            : undefined;
      if (!prevTurn) return null;

      const prevRows = db
        .query<{ payload_json: string }, [string, string]>(
          "SELECT payload_json FROM event_log WHERE thread_id = ?1 AND turn_id = ?2 AND kind = 'ui.spec_patch' ORDER BY seq DESC",
        )
        .all(threadId, prevTurn.turn_id);
      let targetBlockId: string | null = null;
      for (const row of prevRows) {
        try {
          const payload = JSON.parse(row.payload_json) as {
            blockId?: string;
            patches?: Array<{ op?: string; path?: string; value?: unknown }>;
          };
          if (
            typeof payload.blockId === 'string' &&
            Array.isArray(payload.patches) &&
            payload.patches.some(
              (op) =>
                op &&
                (op.op === 'add' || op.op === 'replace') &&
                op.path === '/state/openuiSource' &&
                typeof op.value === 'string' &&
                op.value.trim().length > 0,
            )
          ) {
            targetBlockId = payload.blockId;
            break;
          }
        } catch {
          // Ignore malformed event_log rows.
        }
      }
      if (!targetBlockId) return null;
      // Resolve the latest canonical source for targetBlockId across the thread.
      const allRows = db
        .query<{ turn_id: string | null; payload_json: string }, [string]>(
          "SELECT turn_id, payload_json FROM event_log WHERE thread_id = ?1 AND kind = 'ui.spec_patch' ORDER BY seq ASC",
        )
        .all(threadId);
      let latestSource: string | null = null;
      let ownerTurnId = prevTurn.turn_id;
      for (const row of allRows) {
        try {
          const payload = JSON.parse(row.payload_json) as {
            blockId?: string;
            patches?: Array<{ op?: string; path?: string; value?: unknown }>;
          };
          if (payload.blockId !== targetBlockId || !Array.isArray(payload.patches)) continue;
          for (const op of payload.patches) {
            if (
              op &&
              (op.op === 'add' || op.op === 'replace') &&
              op.path === '/state/openuiSource' &&
              typeof op.value === 'string' &&
              op.value.trim().length > 0
            ) {
              latestSource = op.value;
              if (row.turn_id) ownerTurnId = row.turn_id;
            }
          }
        } catch {
          // Ignore malformed rows.
        }
      }
      return latestSource
        ? { blockId: targetBlockId, turnId: ownerTurnId, source: latestSource }
        : null;
    },

    ...createQueuedFollowupsOps(db),
  };
}
