import { describe, expect, test } from 'bun:test';
import { serializeUserTurnEnvelope } from '@usagii/shared';
import { buildReplayItemsFromRows, type HandoffSourceRow } from '../src/acp/handoff';
import {
  applyExclusions,
  type ContextExclusion,
  promptParts,
  pruneStub,
} from '../src/context/exclusions';

const TURN = 'turn-1';
let seq = 0;
const row = (kind: string, payload: Record<string, unknown>, turnId = TURN): HandoffSourceRow => {
  seq += 1;
  return {
    seq: String(seq),
    eventId: `e-${seq}`,
    turnId,
    kind,
    presetId: 'builder',
    payloadJson: JSON.stringify(payload),
  };
};
const prune = (eventId: string, extra: Partial<ContextExclusion> = {}): ContextExclusion => ({
  id: `x-${eventId}`,
  threadId: 't',
  eventId,
  partKey: '',
  state: 'active',
  recallPolicy: 'allow_recall',
  unpinned: false,
  tokenSavedEst: 1_234,
  reason: null,
  createdAt: 0,
  ...extra,
});
const payloads = (rows: readonly HandoffSourceRow[]) =>
  rows.map((r) => JSON.parse(r.payloadJson) as Record<string, unknown>);

function conversation() {
  seq = 0;
  return [
    row('turn.started', { prompt: 'fix the build' }),
    row('tool.call', {
      toolCallId: 'a',
      title: 'cat a.ts',
      status: 'pending',
      command: 'cat a.ts',
    }),
    row('tool.call', { toolCallId: 'b', title: 'ls', status: 'pending' }),
    row('tool.update', {
      toolCallId: 'a',
      status: 'completed',
      summary: 'SECRET',
      output: 'SECRET',
    }),
    row('tool.update', { toolCallId: 'b', status: 'completed', summary: 'files' }),
    row('text.range', { startByte: 0, text: 'All ' }),
    row('text.range', { startByte: 4, text: 'done.' }),
  ];
}

describe('applyExclusions', () => {
  test('a pruned tool result keeps its call, title and status, and every other row', () => {
    const rows = conversation();
    const before = structuredClone(rows);
    const out = applyExclusions(rows, [prune('e-2')]);
    expect(rows).toEqual(before);
    expect(out.map((r) => [r.seq, r.kind])).toEqual(rows.map((r) => [r.seq, r.kind]));
    const calls = payloads(out).map((p) => p.toolCallId);
    expect(calls).toEqual(payloads(rows).map((p) => p.toolCallId));
    expect(JSON.stringify(out)).not.toContain('SECRET');
    const tools = buildReplayItemsFromRows(out).filter((i) => i.kind === 'tool');
    expect(tools.map((t) => t.text)).toEqual([
      `cat a.ts (completed) -> ${pruneStub(1_234, 2)}`,
      'ls (completed) -> files',
    ]);
  });

  test('the update of a call names the same item as the call', () => {
    const rows = conversation();
    const stub = (id: string) => payloads(applyExclusions(rows, [prune(id)]))[3]?.summary;
    expect(stub('e-4')).toBe(pruneStub(1_234, 4));
    expect(stub('e-2')).toBe(pruneStub(1_234, 2));
  });

  test('a streamed reply becomes one stub', () => {
    const items = buildReplayItemsFromRows(applyExclusions(conversation(), [prune('e-6')]));
    expect(items.at(-1)?.text).toBe(
      '[builder] [Pruned by user — ~1234 tokens omitted | event_id=6]',
    );
    expect(items.map((i) => i.role)).toEqual(
      buildReplayItemsFromRows(conversation()).map((i) => i.role),
    );
  });

  test('a staged exclusion changes nothing', () => {
    const rows = conversation();
    expect(applyExclusions(rows, [prune('e-2', { state: 'staged' })])).toEqual(rows);
  });

  test('one attachment goes, the text and the other attachment stay', () => {
    const file = (name: string, content: string) => ({
      prefix: '!' as const,
      kind: 'file' as const,
      ref: `!file:${name}`,
      content,
    });
    const prompt = serializeUserTurnEnvelope({
      pills: [file('src/a.ts', 'AAA\nAAA'), file('src/b.ts', 'BBB\nBBB')],
      prompt: 'compare these',
    });
    const parts = promptParts(prompt);
    expect(parts.map((p) => p.content)).toEqual(['AAA\nAAA', 'BBB\nBBB']);
    seq = 0;
    const rows = [row('turn.started', { prompt })];
    const [out] = payloads(applyExclusions(rows, [prune('e-1', { partKey: parts[0]?.key ?? '' })]));
    expect(out?.prompt).toBe(prompt.replace('AAA\nAAA', pruneStub(1_234, 1)));
    // A picture is not in the text: its line follows the message.
    const [image] = payloads(applyExclusions(rows, [prune('e-1', { partKey: 'image:1' })]));
    expect(image?.prompt).toBe(`${prompt}\n${pruneStub(1_234, 1)}`);
  });

  test('block_recall omits event_id from pruneStub', () => {
    expect(pruneStub(1_234, 7, 'allow_recall')).toBe(
      '[Pruned by user — ~1234 tokens omitted | event_id=7]',
    );
    expect(pruneStub(1_234, 7, 'block_recall')).toBe('[Pruned by user — ~1234 tokens omitted]');
    seq = 0;
    const rows = [row('text.range', { text: 'secret reply' })];
    const [blocked] = payloads(
      applyExclusions(rows, [prune('e-1', { recallPolicy: 'block_recall' })]),
    );
    expect(blocked?.text).toBe('[Pruned by user — ~1234 tokens omitted]');
  });
});
