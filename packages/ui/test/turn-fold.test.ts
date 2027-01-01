import { expect, test } from 'bun:test';
import type { CommittedRow } from '@usagii/shared';
import { createTurnFold, parseRowsIntoTurns } from '../src/lib/chat-session/hydrate';

const TURN = '00000000-0000-4000-8000-0000000000d1';

function row(
  seq: number,
  kind: string,
  payload: Record<string, unknown>,
  turnId = TURN,
): CommittedRow {
  return {
    seq: String(seq),
    turnId,
    kind,
    payloadJson: JSON.stringify(payload),
    createdAt: seq,
  };
}

test('a later row reuses the turns it did not touch', () => {
  const first = [
    row(1, 'turn.started', { prompt: 'go' }),
    row(2, 'thought.range', { startByte: 0, text: 'before' }),
  ];
  const fold = createTurnFold('thread');
  const opened = fold(first, new Map());
  const grown = fold(
    [...first, row(3, 'thought.range', { startByte: 6, text: ' after' })],
    new Map(),
  );
  expect(grown[0]?.thoughtText).toBe('before after');
  expect(grown).toEqual(
    parseRowsIntoTurns(
      [...first, row(3, 'thought.range', { startByte: 6, text: ' after' })],
      new Map(),
    ),
  );
  expect(opened[0]).not.toBe(grown[0]);
});

test('rows added in front are read again, not treated as a suffix', () => {
  const fold = createTurnFold('thread');
  const late = '00000000-0000-4000-8000-0000000000d2';
  fold([row(2, 'turn.started', { prompt: 'late' }, late)], new Map());
  const turns = fold(
    [row(1, 'turn.started', { prompt: 'early' }), row(2, 'turn.started', { prompt: 'late' }, late)],
    new Map(),
  );
  expect(turns.map((turn) => turn.prompt)).toEqual(['early', 'late']);
});
