/**
 * Local proof for the long-session cost. Not part of CI: timings vary by machine.
 * Run: bun ./packages/ui/test/session-cost.bench.ts
 */

import type { CommittedRow } from '@usagii/shared';
import { createTurnFold } from '../src/lib/chat-session/hydrate';
import { utf8ByteLength } from '../src/lib/chat-session/utf8-length';

const encoder = new TextEncoder();
const piece = `${'token '.repeat(40)}\n`;
const CHUNKS = 400;
const UPDATES = 30;

function row(seq: number, payload: Record<string, unknown>): CommittedRow {
  return {
    seq: String(seq),
    turnId: '00000000-0000-4000-8000-0000000000aa',
    kind: 'text.range',
    payloadJson: JSON.stringify(payload),
    createdAt: seq,
  };
}

function oldRepublish(chunks: { startByte: number; text: string }[]): number {
  const started = performance.now();
  for (let n = CHUNKS; n < CHUNKS + UPDATES; n++) {
    chunks.push({ startByte: n * piece.length, text: piece });
    const sorted = [...chunks].sort((a, b) => a.startByte - b.startByte);
    const text = sorted.map((chunk) => chunk.text).join('');
    encoder.encode(text);
  }
  return performance.now() - started;
}

function newRepublish(): number {
  const fold = createTurnFold('thread');
  const rows: CommittedRow[] = [
    {
      seq: '1',
      turnId: '00000000-0000-4000-8000-0000000000aa',
      kind: 'turn.started',
      payloadJson: JSON.stringify({ prompt: 'go' }),
      createdAt: 1,
    },
  ];
  for (let i = 0; i < CHUNKS; i++) {
    rows.push(row(i + 2, { startByte: i * utf8ByteLength(piece), text: piece }));
  }
  fold(rows, new Map());
  const started = performance.now();
  for (let i = 0; i < UPDATES; i++) {
    rows.push(
      row(rows.length + 1, {
        startByte: (CHUNKS + i) * utf8ByteLength(piece),
        text: piece,
      }),
    );
    fold(rows, new Map());
  }
  return performance.now() - started;
}

const chunks = Array.from({ length: CHUNKS }, (_, i) => ({
  startByte: i * piece.length,
  text: piece,
}));
const oldMs = oldRepublish(chunks);
const newMs = newRepublish();
const replyBytes = encoder.encode(piece.repeat(CHUNKS)).byteLength;
console.log(
  JSON.stringify({
    chunks: CHUNKS,
    updates: UPDATES,
    replyBytes,
    oldSortJoinEncodeMs: Number(oldMs.toFixed(1)),
    newAppendMs: Number(newMs.toFixed(1)),
    avoidedCopiesMb: Number(((replyBytes * UPDATES) / 1e6).toFixed(1)),
  }),
);
