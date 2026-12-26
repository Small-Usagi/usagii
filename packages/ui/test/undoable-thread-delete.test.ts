import { describe, expect, test } from 'bun:test';
import { createRoot } from 'solid-js';
import {
  createStoragePendingDeleteStore,
  createUndoableThreadDelete,
  PENDING_THREAD_DELETES_KEY,
  type PendingThreadDelete,
} from '../src/lib/undoable-thread-delete';

const WINDOW_MS = 30;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function memoryStore(initial: readonly PendingThreadDelete[] = []) {
  let entries = [...initial];
  return {
    read: () => entries,
    write: (next: readonly PendingThreadDelete[]) => {
      entries = [...next];
    },
    entries: () => entries,
  };
}

function setup(
  options: {
    active?: string | null;
    deleteOk?: boolean;
    store?: ReturnType<typeof memoryStore>;
    resendFails?: boolean;
    deleteThrows?: boolean;
    tracksClose?: boolean;
  } = {},
) {
  const log: string[] = [];
  let undo: (() => void) | undefined;
  let closed: (() => void) | undefined;
  let active = options.active ?? null;
  const api = createRoot(() =>
    createUndoableThreadDelete({
      deleteThread: async (threadId, projectId) => {
        log.push(`delete:${threadId}:${projectId}`);
        if (options.deleteThrows) throw new Error('ipc down');
        return options.deleteOk ?? true;
      },
      resendDelete: async (threadId) => {
        log.push(`resend:${threadId}`);
        if (options.resendFails) throw new Error('not_found');
      },
      store: options.store,
      activeThreadId: () => active,
      startNewSession: (projectId) => {
        active = null;
        log.push(`draft:${projectId}`);
      },
      selectThread: (threadId) => {
        active = threadId;
        log.push(`select:${threadId}`);
      },
      notifyDeleted: (title, onUndo, onClosed) => {
        log.push(`toast:${title}`);
        undo = onUndo;
        closed = onClosed;
        return options.tracksClose;
      },
      notifyFailed: () => log.push('failed'),
      undoWindowMs: WINDOW_MS,
    }),
  );
  return {
    api,
    log,
    undo: () => undo?.(),
    closeNotice: () => closed?.(),
    openOther: (threadId: string) => {
      active = threadId;
    },
  };
}

describe('undoable thread delete', () => {
  test('waits for a notice that is still showing before the delete goes out', async () => {
    const { api, log, closeNotice } = setup({ tracksClose: true });
    api.request('t1', 'p1', 'Parallel chat');
    // The window has run, but the notice is still up (paused under the pointer): Undo still works.
    await sleep(WINDOW_MS + 20);
    expect(log).toEqual(['toast:Parallel chat']);
    expect([...api.hiddenThreadIds()]).toEqual(['t1']);
    closeNotice();
    await sleep(10);
    expect(log).toContain('delete:t1:p1');
  });

  test('a notice that closes early still waits out the undo window', async () => {
    const { api, log, closeNotice } = setup({ tracksClose: true });
    api.request('t1', 'p1', 'Parallel chat');
    closeNotice();
    await sleep(10);
    expect(log).not.toContain('delete:t1:p1');
    await sleep(WINDOW_MS + 20);
    expect(log).toContain('delete:t1:p1');
  });

  test('hides the row at once and deletes only when the undo window ends', async () => {
    const { api, log } = setup();
    api.request('t1', 'p1', 'Parallel chat');
    expect([...api.hiddenThreadIds()]).toEqual(['t1']);
    expect(log).toEqual(['toast:Parallel chat']);
    await sleep(WINDOW_MS + 20);
    expect(log).toEqual(['toast:Parallel chat', 'delete:t1:p1']);
    expect(api.hiddenThreadIds().size).toBe(0);
  });

  test('Undo cancels the delete, brings the row back and reopens an open session', async () => {
    const { api, log, undo } = setup({ active: 't1' });
    api.request('t1', 'p1', 'Parallel chat');
    expect(log).toEqual(['draft:p1', 'toast:Parallel chat']);
    undo();
    expect(api.hiddenThreadIds().size).toBe(0);
    await sleep(WINDOW_MS + 20);
    expect(log).toEqual(['draft:p1', 'toast:Parallel chat', 'select:t1']);
  });

  test('a refused delete brings the row back and says so', async () => {
    const { api, log } = setup({ deleteOk: false });
    api.request('t1', null, 'Busy');
    await sleep(WINDOW_MS + 20);
    expect(log).toEqual(['toast:Busy', 'delete:t1:null', 'failed']);
    expect(api.hiddenThreadIds().size).toBe(0);
  });

  test('flush sends the bare delete now, and a second click on the same row is ignored', async () => {
    const { api, log } = setup();
    api.request('t1', 'p1', 'A');
    api.request('t1', 'p1', 'A');
    await api.flush();
    // App close: only the bare thread.delete (resendDelete), no refresh or new-session draft.
    expect(log).toEqual(['toast:A', 'resend:t1']);
    await sleep(WINDOW_MS + 20);
    expect(log).toEqual(['toast:A', 'resend:t1']);
  });

  test('a delete flush could not send stays in the store for the next launch', async () => {
    const store = memoryStore();
    const { api } = setup({ store, resendFails: true });
    api.request('t1', 'p1', 'A');
    await api.flush();
    expect(store.entries()).toEqual([{ threadId: 't1', projectId: 'p1' }]);
  });

  test('a delete that throws brings the row back and says so', async () => {
    const { api, log } = setup({ deleteThrows: true });
    api.request('t1', null, 'A');
    await sleep(WINDOW_MS + 20);
    expect(log).toEqual(['toast:A', 'delete:t1:null', 'failed']);
    expect(api.hiddenThreadIds().size).toBe(0);
  });

  test('Undo after moving to another session restores the row but leaves the person where they are', () => {
    const { api, log, undo, openOther } = setup({ active: 't1' });
    api.request('t1', 'p1', 'A');
    openOther('t2');
    undo();
    expect(api.hiddenThreadIds().size).toBe(0);
    expect(log).toEqual(['draft:p1', 'toast:A']);
  });

  test('flush with nothing waiting resolves at once and sends nothing', async () => {
    const { api, log } = setup();
    await api.flush();
    expect(log).toEqual([]);
  });
  test('a delete is kept in the store until the engine answers, and Undo drops it', async () => {
    const store = memoryStore();
    const { api, undo } = setup({ store });
    api.request('t1', 'p1', 'A');
    expect(store.entries()).toEqual([{ threadId: 't1', projectId: 'p1' }]);
    undo();
    expect(store.entries()).toEqual([]);
    api.request('t2', null, 'B');
    await api.flush();
    expect(store.entries()).toEqual([]);
  });

  test('a refused delete leaves the store too (it is not retried next launch)', async () => {
    const store = memoryStore();
    const { api } = setup({ store, deleteOk: false });
    api.request('t1', null, 'A');
    await sleep(WINDOW_MS + 20);
    expect(store.entries()).toEqual([]);
  });

  test('resume resends what a crashed launch left, hiding those rows until it settles', async () => {
    const store = memoryStore([
      { threadId: 't1', projectId: 'p1' },
      { threadId: 't2', projectId: null },
    ]);
    const { api, log } = setup({ store, resendFails: true });
    const done = api.resume();
    expect([...api.hiddenThreadIds()].sort()).toEqual(['t1', 't2']);
    expect(await done).toEqual([
      { threadId: 't1', projectId: 'p1' },
      { threadId: 't2', projectId: null },
    ]);
    // Already deleted (not_found) counts as done: no failure toast, nothing left to resend.
    expect(log).toEqual(['resend:t1', 'resend:t2']);
    expect(store.entries()).toEqual([]);
    expect(api.hiddenThreadIds().size).toBe(0);
    expect(await api.resume()).toEqual([]);
    expect(log).toEqual(['resend:t1', 'resend:t2']);
  });

  test('a broken store never blocks the delete', async () => {
    const { api, log } = setup({
      store: {
        read: () => {
          throw new Error('blocked');
        },
        write: () => {
          throw new Error('quota');
        },
        entries: () => [],
      },
    });
    api.request('t1', null, 'A');
    await api.flush();
    await api.resume();
    expect(log).toEqual(['toast:A', 'resend:t1']);
  });
});

describe('localStorage pending-delete store', () => {
  function fakeStorage(initial?: string) {
    const map = new Map<string, string>();
    if (initial !== undefined) map.set(PENDING_THREAD_DELETES_KEY, initial);
    return {
      map,
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
      removeItem: (k: string) => {
        map.delete(k);
      },
    };
  }

  test('round-trips entries and removes the key when empty', () => {
    const storage = fakeStorage();
    const store = createStoragePendingDeleteStore(storage);
    store.write([{ threadId: 't1', projectId: 'p1' }]);
    expect(store.read()).toEqual([{ threadId: 't1', projectId: 'p1' }]);
    store.write([]);
    expect(storage.map.has(PENDING_THREAD_DELETES_KEY)).toBe(false);
  });

  test('skips malformed entries and non-array data', () => {
    const store = createStoragePendingDeleteStore(
      fakeStorage(JSON.stringify([{ threadId: 't1', projectId: 7 }, { threadId: '' }, 'x', null])),
    );
    expect(store.read()).toEqual([{ threadId: 't1', projectId: null }]);
    expect(createStoragePendingDeleteStore(fakeStorage('{"a":1}')).read()).toEqual([]);
  });
});
