import { describe, expect, test } from 'bun:test';
import type { ThreadListItem } from '@usagii/shared';
import type { PendingApprovalRecord } from '../src/acp/approvals';
import { mapThreadListRow, type ThreadListRow } from '../src/db/thread-list-mapper';
import { enrichThreadListItems, questionGateIds } from '../src/turns/thread-status';

const baseRow = (overrides: Partial<ThreadListRow> = {}): ThreadListRow => ({
  thread_id: '00000000-0000-4000-8000-000000000001',
  title: 'Fix auth flow',
  archived_at: null,
  pinned_rank: null,
  updated_at: 1000,
  created_seq: 1,
  active_turn_id: null,
  last_turn_status: null,
  last_turn_needs_review: null,
  outcome_at: null,
  subagent_count: 0,
  last_reply: null,
  automated: 0,
  ...overrides,
});

const baseItem = (overrides: Partial<ThreadListItem> = {}): ThreadListItem => ({
  threadId: '00000000-0000-4000-8000-000000000001',
  title: 'Fix auth flow',
  archived: false,
  pinned: false,
  updatedAt: 1000,
  activeTurnId: null,
  ...overrides,
});

describe('mapThreadListRow', () => {
  test('maps active, error, completed, and idle persisted turn states', () => {
    expect(mapThreadListRow(baseRow({ active_turn_id: 'turn-1' })).reviewStatus).toBe('running');
    expect(
      mapThreadListRow(baseRow({ last_turn_status: 'stopped', last_turn_needs_review: 1 }))
        .reviewStatus,
    ).toBe('error');
    expect(
      mapThreadListRow(baseRow({ last_turn_status: 'completed', last_turn_needs_review: 0 }))
        .reviewStatus,
    ).toBe('completed');
    expect(mapThreadListRow(baseRow()).reviewStatus).toBeUndefined();
  });
});

describe('enrichThreadListItems', () => {
  test('prioritizes pending approvals over running state and attaches preview summary', () => {
    const approval: PendingApprovalRecord = {
      requestId: 'req-1',
      threadId: '00000000-0000-4000-8000-000000000001',
      turnId: 'turn-1',
      sessionId: 'sess-1',
      toolCallId: 'call-1',
      toolKey: 'bun test',
      title: 'Run shell command',
      toolKind: 'bash',
    };
    const [enriched] = enrichThreadListItems([baseItem({ activeTurnId: 'turn-1' })], {
      pendingApprovalsFor: () => [approval],
      pendingQuestionsFor: () => [{ blockId: 'b1', title: 'Which branch?' }],
    });
    expect(enriched?.reviewStatus).toBe('needs_input');
    expect(enriched?.attention).toEqual({
      kind: 'permission',
      title: 'Run shell command',
      detail: 'bash: bun test',
      count: 2,
    });
  });

  test('attaches pending question summary when no approvals are waiting', () => {
    const [enriched] = enrichThreadListItems([baseItem({ activeTurnId: 'turn-1' })], {
      pendingApprovalsFor: () => [],
      pendingQuestionsFor: () => [
        {
          blockId: 'b1',
          title: 'Which migration strategy?',
          detail: 'Add column · Separate table',
        },
      ],
    });
    expect(enriched?.reviewStatus).toBe('needs_input');
    expect(enriched?.attention).toEqual({
      kind: 'question',
      title: 'Which migration strategy?',
      detail: 'Add column · Separate table',
    });
  });

  test('preserves persisted completed and error statuses when nothing is pending', () => {
    const [done, errored] = enrichThreadListItems(
      [
        baseItem({ reviewStatus: 'completed' }),
        baseItem({
          threadId: '00000000-0000-4000-8000-000000000002',
          reviewStatus: 'error',
        }),
      ],
      {
        pendingApprovalsFor: () => [],
        pendingQuestionsFor: () => [],
      },
    );
    expect(done?.reviewStatus).toBe('completed');
    expect(errored?.reviewStatus).toBe('error');
  });
});

test("a question's gate id always fits, whatever tool call id it comes from", () => {
  const ids = ['tool-call_1', `tool-${'x'.repeat(80)}`, 'tool-call_1|fc_1', 'tool-call_1|fc_2'];
  const gates = questionGateIds(ids.map((blockId) => ({ blockId })));
  expect(gates[0]).toBe('question:tool-call_1');
  for (const gate of gates) expect(gate).toMatch(/^[A-Za-z0-9._:+-]{1,64}$/);
  expect(new Set(gates).size).toBe(ids.length);
});
