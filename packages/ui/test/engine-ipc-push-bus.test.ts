import { describe, expect, spyOn, test } from 'bun:test';
import { decodeMessage, encodeMessage, type Message, PROTOCOL_VERSION } from '@usagii/shared';
import {
  createEngineIpc,
  createPushFrameBus,
  ENGINE_RECONNECTED_EVENT,
  GENUI_FRAME_EVENT,
  type ListenFn,
  PUSH_BUS_DEDUPE_WINDOW,
} from '../src/lib/engine-ipc';

const THREAD_ID = '11111111-1111-4111-8111-111111111111';
const TURN_ID = '22222222-2222-4222-8222-222222222222';

function makeFrame(id: string, type: 'queue.updated', items?: never[]): string;
function makeFrame(id: string, type: 'thread_title_updated', title: string): string;
function makeFrame(id: string, type: 'mock_preview.server.ready', baseUrl: string): string;
function makeFrame(
  id: string,
  type: 'queue.updated' | 'thread_title_updated' | 'mock_preview.server.ready',
  arg?: unknown,
): string {
  if (type === 'queue.updated') {
    return encodeMessage({
      v: PROTOCOL_VERSION,
      id,
      type: 'queue.updated',
      payload: { threadId: THREAD_ID, items: (arg as never[]) ?? [] },
    } as Message);
  }
  if (type === 'thread_title_updated') {
    return encodeMessage({
      v: PROTOCOL_VERSION,
      id,
      type: 'thread_title_updated',
      payload: { threadId: THREAD_ID, title: String(arg ?? 'Untitled'), titleSource: 'auto_draft' },
    } as Message);
  }
  return encodeMessage({
    v: PROTOCOL_VERSION,
    id,
    type: 'mock_preview.server.ready',
    payload: { baseUrl: String(arg ?? 'http://127.0.0.1:45123') },
  } as Message);
}

function createFakeListen() {
  const handlers = new Map<string, Set<(payload: unknown) => void>>();
  const listenCounts = new Map<string, number>();
  const unlistenCounts = new Map<string, number>();

  const listen: ListenFn = async (event, handler) => {
    listenCounts.set(event, (listenCounts.get(event) ?? 0) + 1);
    let set = handlers.get(event);
    if (!set) {
      set = new Set();
      handlers.set(event, set);
    }
    set.add(handler);
    return () => {
      unlistenCounts.set(event, (unlistenCounts.get(event) ?? 0) + 1);
      set.delete(handler);
    };
  };

  function emit(event: string, payload: unknown): void {
    for (const handler of [...(handlers.get(event) ?? [])]) {
      handler(payload);
    }
  }

  return { listen, emit, listenCounts, unlistenCounts };
}

describe('engine-ipc shared PushFrameBus', () => {
  test('attaches GENUI_FRAME_EVENT once and decodes each frame once across 5 subscribe* consumers', async () => {
    const fake = createFakeListen();
    const ipc = createEngineIpc(async () => undefined, fake.listen);

    const titles: string[] = [];
    const queues: number[] = [];
    const servers: string[] = [];
    let genuiCount = 0;
    let subagentCount = 0;

    const u1 = ipc.subscribeThreadTitles?.((p) => titles.push(p.title));
    const u2 = ipc.subscribeQueue?.((p) => queues.push(p.items.length));
    const u3 = ipc.subscribeMockPreviewServer?.((p) => servers.push(p.baseUrl));
    const u4 = ipc.subscribeGenUi?.(() => {
      genuiCount += 1;
    });
    const u5 = ipc.subscribeSubagent?.(() => {
      subagentCount += 1;
    });

    await Promise.resolve();
    expect(fake.listenCounts.get(GENUI_FRAME_EVENT)).toBe(1);
    expect(fake.listenCounts.get(ENGINE_RECONNECTED_EVENT)).toBe(1);

    const parseSpy = spyOn(JSON, 'parse');
    try {
      fake.emit(GENUI_FRAME_EVENT, makeFrame('f-1', 'thread_title_updated', 'Alpha'));
      fake.emit(GENUI_FRAME_EVENT, makeFrame('f-2', 'queue.updated', []));
      fake.emit(
        GENUI_FRAME_EVENT,
        makeFrame('f-3', 'mock_preview.server.ready', 'http://127.0.0.1:41234'),
      );

      // Exactly 1 JSON.parse per incoming frame, not 5x.
      expect(parseSpy).toHaveBeenCalledTimes(3);
    } finally {
      parseSpy.mockRestore();
    }

    expect(titles).toEqual(['Alpha']);
    expect(queues).toEqual([0]);
    expect(servers).toEqual(['http://127.0.0.1:41234']);
    expect(genuiCount).toBe(0);
    expect(subagentCount).toBe(0);

    u1?.();
    u2?.();
    u3?.();
    u4?.();
    // Still 1 active subscriber: underlying listeners must stay attached.
    expect(fake.unlistenCounts.get(GENUI_FRAME_EVENT) ?? 0).toBe(0);
    u5?.();
    expect(fake.unlistenCounts.get(GENUI_FRAME_EVENT)).toBe(1);
    expect(fake.unlistenCounts.get(ENGINE_RECONNECTED_EVENT)).toBe(1);
  });

  test('deduplicates dual-socket frames by msg.id, bounds FIFO window, and resets on reconnect', async () => {
    const fake = createFakeListen();
    let decodeCalls = 0;
    const bus = createPushFrameBus(fake.listen, {
      dedupeWindow: 3,
      decode: (raw) => {
        decodeCalls += 1;
        return decodeMessage(raw);
      },
    });

    const received: string[] = [];
    const unsub = bus.subscribe('thread_title_updated', (msg) => {
      received.push(`${msg.id}:${msg.payload.title}`);
    });
    await Promise.resolve();

    const f1 = makeFrame('id-1', 'thread_title_updated', 'One');
    const f2 = makeFrame('id-2', 'thread_title_updated', 'Two');
    const f3 = makeFrame('id-3', 'thread_title_updated', 'Three');
    const f4 = makeFrame('id-4', 'thread_title_updated', 'Four');

    // Dual-socket duplicate for id-1 is delivered once.
    fake.emit(GENUI_FRAME_EVENT, f1);
    fake.emit(GENUI_FRAME_EVENT, f1);
    fake.emit(GENUI_FRAME_EVENT, f2);
    fake.emit(GENUI_FRAME_EVENT, f3);
    expect(received).toEqual(['id-1:One', 'id-2:Two', 'id-3:Three']);

    // Adding id-4 evicts oldest id-1 (window = 3), proving the dedupe buffer stays bounded.
    fake.emit(GENUI_FRAME_EVENT, f4);
    fake.emit(GENUI_FRAME_EVENT, f1);
    expect(received).toEqual(['id-1:One', 'id-2:Two', 'id-3:Three', 'id-4:Four', 'id-1:One']);
    expect(decodeCalls).toBe(6);

    // Reconnect clears the dedupe window so a restarted engine sequence delivers cleanly.
    fake.emit(ENGINE_RECONNECTED_EVENT, undefined);
    fake.emit(GENUI_FRAME_EVENT, f4);
    expect(received).toEqual([
      'id-1:One',
      'id-2:Two',
      'id-3:Three',
      'id-4:Four',
      'id-1:One',
      'id-4:Four',
    ]);

    unsub();
  });

  test('cleans up underlying unlisten() even when unsubscribed before listen() resolves', async () => {
    const pendingResolvers: Array<(unlisten: () => void) => void> = [];
    const eventsRequested: string[] = [];
    let unlistened = 0;

    const deferredListen: ListenFn = (event) => {
      eventsRequested.push(event);
      return new Promise<() => void>((resolve) => {
        pendingResolvers.push(resolve);
      });
    };

    const bus = createPushFrameBus(deferredListen);
    const unsub1 = bus.subscribe('queue.updated', () => {});
    const unsub2 = bus.subscribe('thread_title_updated', () => {});
    expect(eventsRequested).toEqual([GENUI_FRAME_EVENT, ENGINE_RECONNECTED_EVENT]);

    // Unsubscribe both before either listen() Promise settles (and double-unsubscribe is a no-op).
    unsub1();
    unsub1();
    unsub2();

    // Resolving the stale listen() promises must immediately invoke their unlisten callbacks.
    for (const resolve of pendingResolvers) {
      resolve(() => {
        unlistened += 1;
      });
    }
    await Promise.resolve();
    await Promise.resolve();
    expect(unlistened).toBe(2);
  });

  test('isolates throwing subscribers so sibling listeners still receive frames', async () => {
    const fake = createFakeListen();
    const ipc = createEngineIpc(async () => undefined, fake.listen);

    const seenBySibling: string[] = [];
    const seenByOther: string[] = [];

    const uThrow = ipc.subscribeThreadTitles?.(() => {
      throw new Error('boom in subscriber');
    });
    const uSibling = ipc.subscribeThreadTitles?.((payload) => {
      seenBySibling.push(payload.title);
    });
    const uOther = ipc.subscribeMockPreview?.((payload) => {
      seenByOther.push(payload.filePath);
    });
    await Promise.resolve();

    fake.emit(GENUI_FRAME_EVENT, makeFrame('t-1', 'thread_title_updated', 'Survives'));
    fake.emit(
      GENUI_FRAME_EVENT,
      encodeMessage({
        v: PROTOCOL_VERSION,
        id: 'm-1',
        type: 'open_mock_preview',
        payload: {
          threadId: THREAD_ID,
          turnId: TURN_ID,
          url: 'http://127.0.0.1:45123/w/wt/a.html',
          title: 'Mock',
          filePath: '.usagii/mocks/a.html',
        },
      } as Message),
    );

    expect(seenBySibling).toEqual(['Survives']);
    expect(seenByOther).toEqual(['.usagii/mocks/a.html']);

    uThrow?.();
    uSibling?.();
    uOther?.();
  });

  test('a burst of one frame type never evicts the ids of another', async () => {
    const fake = createFakeListen();
    const bus = createPushFrameBus(fake.listen, { dedupeWindow: 2 });
    const titles: string[] = [];
    const queues: string[] = [];
    bus.subscribe('thread_title_updated', (msg) => titles.push(msg.id));
    bus.subscribe('queue.updated', (msg) => queues.push(msg.id));

    fake.emit(GENUI_FRAME_EVENT, makeFrame('t-1', 'thread_title_updated', 'One'));
    for (let i = 0; i < 5; i += 1) {
      fake.emit(GENUI_FRAME_EVENT, makeFrame(`q-${i}`, 'queue.updated'));
    }
    fake.emit(GENUI_FRAME_EVENT, makeFrame('t-1', 'thread_title_updated', 'One'));

    expect(titles).toEqual(['t-1']);
    expect(queues).toHaveLength(5);
  });

  test('titles replayed from beyond the bus window stay deduped until the engine reconnects', async () => {
    const fake = createFakeListen();
    const ipc = createEngineIpc(async () => undefined, fake.listen);
    const titles: string[] = [];
    const unsub = ipc.subscribeThreadTitles?.((payload) => titles.push(payload.title));

    const total = PUSH_BUS_DEDUPE_WINDOW + 1;
    const replay = () => {
      for (let i = 0; i < total; i += 1) {
        fake.emit(GENUI_FRAME_EVENT, makeFrame(`t-${i}`, 'thread_title_updated', `T${i}`));
      }
    };
    replay();
    replay();
    expect(titles).toHaveLength(total);

    fake.emit(ENGINE_RECONNECTED_EVENT, undefined);
    fake.emit(GENUI_FRAME_EVENT, makeFrame('t-0', 'thread_title_updated', 'After restart'));
    expect(titles.at(-1)).toBe('After restart');
    unsub?.();
  });

  test('retries a rejected listen() on the next subscribe without attaching the other twice', async () => {
    const fake = createFakeListen();
    let failures = 1;
    const listen: ListenFn = (event, handler) => {
      if (event === GENUI_FRAME_EVENT && failures > 0) {
        failures -= 1;
        return Promise.reject(new Error('listen refused'));
      }
      return fake.listen(event, handler);
    };
    const bus = createPushFrameBus(listen);
    const first: string[] = [];
    const second: string[] = [];
    const unsubFirst = bus.subscribe('thread_title_updated', (msg) => first.push(msg.id));
    await Promise.resolve();
    await Promise.resolve();
    const unsubSecond = bus.subscribe('thread_title_updated', (msg) => second.push(msg.id));
    await Promise.resolve();

    fake.emit(GENUI_FRAME_EVENT, makeFrame('t-1', 'thread_title_updated', 'One'));
    expect(first).toEqual(['t-1']);
    expect(second).toEqual(['t-1']);
    expect(fake.listenCounts.get(GENUI_FRAME_EVENT)).toBe(1);
    expect(fake.listenCounts.get(ENGINE_RECONNECTED_EVENT)).toBe(1);

    unsubFirst();
    unsubSecond();
    expect(fake.unlistenCounts.get(GENUI_FRAME_EVENT)).toBe(1);
    expect(fake.unlistenCounts.get(ENGINE_RECONNECTED_EVENT)).toBe(1);
  });

  test('subscriptions sharing one onReset keep their own reset', async () => {
    const fake = createFakeListen();
    const bus = createPushFrameBus(fake.listen);
    let resets = 0;
    const onReset = () => {
      resets += 1;
    };
    const unsub1 = bus.subscribe('queue.updated', () => {}, { onReset });
    const unsub2 = bus.subscribe('queue.updated', () => {}, { onReset });
    unsub1();
    fake.emit(ENGINE_RECONNECTED_EVENT, undefined);
    expect(resets).toBe(1);
    unsub2();
  });
});
