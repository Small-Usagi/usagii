import './setup-dom';
import { afterEach, expect, test } from 'bun:test';
import type { ContextItem } from '@usagii/shared';
import { createRoot, flush } from 'solid-js';
import { createContextItemsStore } from '../src/features/context-inspector/context-items-store';
import type { ContextItemsIpc, PayloadOf } from '../src/lib/engine-ipc';
import { createSyncedSignal } from '../src/lib/sync-signal';

let dispose = (): void => {};
afterEach(() => dispose());

const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
  flush();
};

test('a list shown again is read again, and keeps saying the new session was started', async () => {
  let reads = 0;
  const ipc = {
    listItems: async (id: string) => {
      reads += 1;
      return { threadId: id, items: [] };
    },
    reseed: async (id: string) => ({ threadId: id, reseeded: true, activated: 0 }),
  } as unknown as ContextItemsIpc;
  const [hidden, setHidden] = createSyncedSignal(false);
  const store = createRoot((stop) => {
    dispose = stop;
    return createContextItemsStore({
      ipc: () => ipc,
      threadId: () => 'a',
      hidden,
      // An open turn that adds replies and tools: its status stays the same.
      revision: () => ['turn:open'],
      compaction: () => null,
      onRefused: () => {},
    });
  });
  flush();
  await settle();
  await store.reseed();
  await settle();
  expect(store.applied()).toBe(true);
  const before = reads;
  setHidden(true);
  flush();
  await settle();
  expect(reads).toBe(before);
  setHidden(false);
  flush();
  await settle();
  expect(reads).toBe(before + 1);
  expect(store.applied()).toBe(true);
});

/** Two chats with one item each. Changes wait for `release`. */
function twoChats() {
  const removed = new Set<string>();
  let release = (): void => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const [threadId, setThreadId] = createSyncedSignal<string | null>('a');
  const ipc = {
    listItems: async (id: string) => ({
      threadId: id,
      items: [
        {
          eventId: `item-${id}`,
          partKey: '',
          exclusion: removed.has(id) ? { state: 'active' } : null,
        },
      ],
    }),
    excludeItem: async (input: PayloadOf<'context.item.exclude'>) => {
      await gate;
      removed.add(input.threadId);
      return { ...input, outcome: 'excluded', state: 'active' };
    },
    reseed: async (id: string) => {
      await gate;
      return { threadId: id, reseeded: true, activated: 0 };
    },
  } as unknown as ContextItemsIpc;
  const store = createRoot((stop) => {
    dispose = stop;
    return createContextItemsStore({
      ipc: () => ipc,
      threadId,
      hidden: () => false,
      revision: () => [],
      compaction: () => null,
      onRefused: () => {},
    });
  });
  const show = async (id: string): Promise<void> => {
    setThreadId(id);
    flush();
    await settle();
  };
  const first = (): ContextItem => store.list()?.items[0] as ContextItem;
  return { store, show, first, release: () => release() };
}

test('the open chat is read again although the last queued change was in another', async () => {
  const { store, show, first, release } = twoChats();
  await show('a');
  void store.prune(first());
  await show('b');
  void store.prune(first());
  await show('a');
  expect(first()).toMatchObject({ eventId: 'item-a', exclusion: null });
  release();
  await settle();
  expect(first()).toMatchObject({ eventId: 'item-a', exclusion: { state: 'active' } });
});

test('a new session is only called applied in the chat it was started for', async () => {
  const { store, show, release } = twoChats();
  await show('a');
  void store.reseed();
  await show('b');
  release();
  await settle();
  expect(store.applied()).toBe(false);
});
