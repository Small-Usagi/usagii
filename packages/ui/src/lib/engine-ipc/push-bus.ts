/**
 * @primitive PushFrameBus (`createPushFrameBus`)
 * @invariants
 * - Attaches at most 1 underlying `listen(GENUI_FRAME_EVENT, ...)` (and 1 `ENGINE_RECONNECTED_EVENT`)
 *   listener lazily on the first subscriber (`0 -> 1`) and tears both down when the last subscriber
 *   unsubscribes (`1 -> 0`), guarding async `listen()` resolution with a generation counter so
 *   unsubscribing before `listen()` resolves never leaks a listener.
 * - Decodes each incoming `GENUI_FRAME_EVENT` string via `decodeMessage(raw)` exactly once
 *   regardless of how many `subscribe*` consumers are active.
 * - Deduplicates unsolicited push envelopes by `msg.id` across both supervisor sockets using a
 *   bounded FIFO window (`PUSH_BUS_DEDUPE_WINDOW = 2048`), cleared on `ENGINE_RECONNECTED_EVENT`
 *   and on full teardown.
 * - Routes decoded frames in `O(1)` by `msg.type` and isolates each listener in `try/catch` so a
 *   throwing subscriber never breaks sibling subscribers.
 * @consumers
 * `engine-ipc/chat.ts` (`subscribeGenUi`, `subscribeInlineShell`, `subscribeMockPreview`,
 * `subscribeMockPreviewServer`, `subscribeQueue`, `subscribeCompaction`, `subscribeThreadTitles`,
 * `subscribeSideChatPaneAction`, `subscribeBrowserControl`, `subscribeBrowserAnnotations`),
 * `engine-ipc/workspace.ts` (`subscribeExplorerChanges`, `subscribeDevServerEvents`),
 * `engine-ipc/subagents.ts` (`subscribeSubagent`).
 */
import { decodeMessage, type Message } from '@usagii/shared';
import {
  createRecentIdSet,
  ENGINE_RECONNECTED_EVENT,
  GENUI_FRAME_EVENT,
  type ListenFn,
  type MessageOf,
} from './transport';

/** Bounded FIFO dedupe capacity for unsolicited push frames across dual supervisor sockets. */
export const PUSH_BUS_DEDUPE_WINDOW = 2048;

export interface PushSubscribeOptions {
  /** Called when the engine reconnects and its push sequence resets. */
  readonly onReset?: () => void;
}

export interface PushFrameBus {
  subscribe<T extends Message['type']>(
    type: T,
    listener: (msg: MessageOf<T>) => void,
    options?: PushSubscribeOptions,
  ): () => void;
  subscribeMany<T extends Message['type']>(
    types: readonly T[],
    listener: (msg: MessageOf<T>) => void,
    options?: PushSubscribeOptions,
  ): () => void;
}

export interface PushFrameBusOptions {
  readonly dedupeWindow?: number;
  readonly decode?: (raw: unknown) => Message;
}

interface SubscriberEntry {
  disposed: boolean;
  readonly listener: (msg: Message) => void;
  readonly onReset?: () => void;
}

export function createPushFrameBus(listen?: ListenFn, options?: PushFrameBusOptions): PushFrameBus {
  const dedupeWindow = options?.dedupeWindow ?? PUSH_BUS_DEDUPE_WINDOW;
  const decode = options?.decode ?? decodeMessage;
  const seen = createRecentIdSet(dedupeWindow);
  const listenersByType = new Map<Message['type'], Set<SubscriberEntry>>();
  const resetCallbacks = new Set<() => void>();

  let activeSubscribers = 0;
  let generation = 0;
  let unlistenFrames: (() => void) | undefined;
  let unlistenReconnect: (() => void) | undefined;

  function handleRawFrame(raw: string): void {
    let msg: Message;
    try {
      msg = decode(raw);
    } catch {
      // Ignore malformed push frames.
      return;
    }
    if (!seen.add(msg.id)) return;
    const bucket = listenersByType.get(msg.type);
    if (!bucket || bucket.size === 0) return;
    for (const entry of [...bucket]) {
      if (entry.disposed) continue;
      try {
        entry.listener(msg);
      } catch {
        // Isolate listener failures so sibling subscribers still receive the frame.
      }
    }
  }

  function handleReconnect(): void {
    seen.clear();
    for (const onReset of [...resetCallbacks]) {
      try {
        onReset();
      } catch {
        // Isolate reset failures.
      }
    }
  }

  function attachUnderlying(): void {
    if (!listen) return;
    const gen = ++generation;
    void listen(GENUI_FRAME_EVENT, (raw) => {
      if (gen !== generation || typeof raw !== 'string') return;
      handleRawFrame(raw);
    }).then(
      (fn) => {
        if (gen !== generation) fn();
        else unlistenFrames = fn;
      },
      () => undefined,
    );
    void listen(ENGINE_RECONNECTED_EVENT, () => {
      if (gen !== generation) return;
      handleReconnect();
    }).then(
      (fn) => {
        if (gen !== generation) fn();
        else unlistenReconnect = fn;
      },
      () => undefined,
    );
  }

  function detachUnderlying(): void {
    generation += 1;
    const fnFrames = unlistenFrames;
    const fnReconnect = unlistenReconnect;
    unlistenFrames = undefined;
    unlistenReconnect = undefined;
    seen.clear();
    fnFrames?.();
    fnReconnect?.();
  }

  function subscribeMany<T extends Message['type']>(
    types: readonly T[],
    listener: (msg: MessageOf<T>) => void,
    subOptions?: PushSubscribeOptions,
  ): () => void {
    if (!listen || types.length === 0) return () => {};
    const entry: SubscriberEntry = {
      disposed: false,
      listener: listener as (msg: Message) => void,
      onReset: subOptions?.onReset,
    };

    for (const type of types) {
      let bucket = listenersByType.get(type);
      if (!bucket) {
        bucket = new Set<SubscriberEntry>();
        listenersByType.set(type, bucket);
      }
      bucket.add(entry);
    }
    if (entry.onReset) {
      resetCallbacks.add(entry.onReset);
    }

    activeSubscribers += 1;
    if (activeSubscribers === 1) {
      attachUnderlying();
    }

    return () => {
      if (entry.disposed) return;
      entry.disposed = true;
      for (const type of types) {
        const bucket = listenersByType.get(type);
        if (!bucket) continue;
        bucket.delete(entry);
        if (bucket.size === 0) {
          listenersByType.delete(type);
        }
      }
      if (entry.onReset) {
        resetCallbacks.delete(entry.onReset);
      }
      activeSubscribers -= 1;
      if (activeSubscribers === 0) {
        detachUnderlying();
      }
    };
  }

  return {
    subscribe<T extends Message['type']>(
      type: T,
      listener: (msg: MessageOf<T>) => void,
      subOptions?: PushSubscribeOptions,
    ): () => void {
      return subscribeMany([type], listener, subOptions);
    },
    subscribeMany,
  };
}
