import { expect, test } from 'bun:test';
import { decodeMessage, encodeMessage, type Message, PROTOCOL_VERSION } from '../src/index';

test('a question whose id comes from a long tool call id does not cost the whole list', () => {
  const id = `question:tool-${'x'.repeat(80)}|fc_1`;
  const message = {
    id: crypto.randomUUID(),
    v: PROTOCOL_VERSION,
    type: 'approval.list.result',
    payload: { threadId: crypto.randomUUID(), pending: [], pendingQuestionIds: [id] },
  } as unknown as Message;
  const decoded = decodeMessage(encodeMessage(message));
  expect(decoded.type === 'approval.list.result' && decoded.payload.pendingQuestionIds).toEqual([
    id,
  ]);
});
