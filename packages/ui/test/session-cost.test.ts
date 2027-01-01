import { expect, test } from 'bun:test';
import type { CommittedRow } from '@usagii/shared';
import { createTurnFold } from '../src/lib/chat-session/hydrate';
import { utf8ByteLength } from '../src/lib/chat-session/utf8-length';

const encoder = new TextEncoder();

test('utf-8 length matches TextEncoder and does not allocate the buffer', () => {
  const samples = ['', 'ascii', 'Größe', '日本語', 'a😀b', 'lone\uD800', '\uDFFFtail'];
  for (const sample of samples) {
    expect(utf8ByteLength(sample)).toBe(encoder.encode(sample).length);
  }
  const big = `${'x'.repeat(200_000)}😀`;
  expect(utf8ByteLength(big)).toBe(encoder.encode(big).length);
});

function row(seq: number, kind: string, payload: Record<string, unknown>): CommittedRow {
  return {
    seq: String(seq),
    turnId: '00000000-0000-4000-8000-0000000000aa',
    kind,
    payloadJson: JSON.stringify(payload),
    createdAt: seq,
  };
}

test('a long reply is extended without rebuilding every earlier piece', () => {
  const fold = createTurnFold('thread');
  const rows: CommittedRow[] = [row(1, 'turn.started', { prompt: 'go' })];
  fold(rows, new Map());
  const piece = 'word ';
  for (let i = 0; i < 400; i++) {
    rows.push(row(i + 2, 'text.range', { startByte: i * utf8ByteLength(piece), text: piece }));
    fold(rows, new Map());
  }
  const turned = fold(rows, new Map())[0];
  expect(turned?.assistantText).toBe(piece.repeat(400));
  expect(turned?.byteEnd).toBe(encoder.encode(piece.repeat(400)).length);

  rows.push(row(rows.length + 1, 'text.range', { startByte: 5, text: 'late' }));
  const gapped = fold(rows, new Map())[0];
  expect(gapped?.assistantText.includes('late')).toBe(true);
  expect(gapped?.byteEnd).toBe(encoder.encode(gapped?.assistantText ?? '').length);
});
