import { expect, test } from 'bun:test';
import { createRoot, createSignal, flush } from 'solid-js';
import { createTurnNavigation } from '../src/components/chat/timeline/turn-navigation';

test('the chat scrolls to a message it is asked for, each time, but not for an old request', () => {
  const [turnJump, setTurnJump] = createSignal<{ readonly turnId: string } | null>({
    turnId: 'two',
  });
  const went: number[] = [];
  const virtualizer = {
    options: { count: 3 },
    getTotalSize: () => 900,
    getVirtualItemForOffset: () => undefined,
    scrollToIndex: (index: number) => went.push(index),
  } as unknown as Parameters<typeof createTurnNavigation>[0];
  const session = {
    turnJump,
    activeThread: () => ({ turns: ['one', 'two', 'three'].map((turnId) => ({ turnId })) }),
  } as unknown as Parameters<typeof createTurnNavigation>[2]['session'];
  const dispose = createRoot((end) => {
    createTurnNavigation(virtualizer, () => undefined, { session });
    return end;
  });
  flush();
  expect(went).toEqual([]);
  for (const turnId of ['three', 'three', 'gone']) {
    setTurnJump({ turnId });
    flush();
  }
  expect(went).toEqual([2, 2]);
  dispose();
});
