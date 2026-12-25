/**
 * @primitive PushFrameBus (`createPushFrameBus`)
 * @invariants
 * - Attaches at most 1 underlying `listen(GENUI_FRAME_EVENT, ...)` (and 1 `ENGINE_RECONNECTED_EVENT`)
 *   listener lazily on the first subscriber (`0 -> 1`) and tears both down when the last subscriber
 *   unsubscribes (`1 -> 0`). Unsubscribing before `listen()` resolves never leaks a listener, and
 *   an attach whose `listen()` rejected is tried again on the next subscribe.
 * - Decodes each incoming `GENUI_FRAME_EVENT` string via `decodeMessage(raw)` exactly once
 *   regardless of how many `subscribe*` consumers are active.
 * - Deduplicates unsolicited push envelopes by `msg.id` across both supervisor sockets using a
 *   bounded FIFO window per subscribed `msg.type` (`PUSH_BUS_DEDUPE_WINDOW = 2048`), so a burst of
 *   one type never evicts another type's ids. Cleared on `ENGINE_RECONNECTED_EVENT` and when the
 *   type's last subscriber leaves. `subscribeReplaySafe` never evicts while subscribed.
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
  type RecentIdSet,
} from './transport';

/** Bounded FIFO dedupe capacity per push frame type across dual supervisor sockets. */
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

/** The live subscribers of one frame type and the envelope ids already delivered to them. */
interface TypeBucket {
  readonly entries: Set<SubscriberEntry>;
  readonly seen: RecentIdSet;
}

/** One underlying `listen(event)`, attached on demand; a rejected attach can be tried again. */
function createAttachment(listen: ListenFn, event: string, handler: (payload: unknown) => void) {
  let current: object | undefined;
  let unlisten: (() => void) | undefined;
  return {
    ensure(): void {
      if (current) return;
      const token = {};
      current = token;
      void listen(event, (payload) => {
        if (current === token) handler(payload);
      }).then(
        (fn) => {
          if (current === token) unlisten = fn;
          else fn();
        },
        () => {
          if (current === token) current = undefined;
        },
      );
    },
    release(): void {
      const fn = unlisten;
      current = undefined;
      unlisten = undefined;
      fn?.();
    },
  };
}

/**
 * Subscribes with an id set that never evicts while subscribed. The supervisor's request socket is
 * read only while a request is in flight, so its copies of pushes can replay long after the bus
 * window moved on; use this where a second delivery would repeat an action or restore stale state.
 */
export function subscribeReplaySafe<T extends Message['type']>(
  bus: PushFrameBus,
  types: readonly T[],
  listener: (msg: MessageOf<T>) => void,
): () => void {
  const seen = new Set<string>();
  return bus.subscribeMany(
    types,
    (msg) => {
      if (seen.has(msg.id)) return;
      seen.add(msg.id);
      listener(msg);
    },
    { onReset: () => seen.clear() },
  );
}

export function createPushFrameBus(listen?: ListenFn, options?: PushFrameBusOptions): PushFrameBus {
  const dedupeWindow = options?.dedupeWindow ?? PUSH_BUS_DEDUPE_WINDOW;
  const decode = options?.decode ?? decodeMessage;
  const buckets = new Map<Message['type'], TypeBucket>();
  const resetEntries = new Set<SubscriberEntry>();
  let activeSubscribers = 0;

  function handleRawFrame(raw: string): void {
    let msg: Message;
    try {
      msg = decode(raw);
    } catch {
      // Ignore malformed push frames.
      return;
    }
    const bucket = buckets.get(msg.type);
    if (!bucket?.seen.add(msg.id)) return;
    for (const entry of [...bucket.entries]) {
      if (entry.disposed) continue;
      try {
        entry.listener(msg);
      } catch {
        // Isolate listener failures so sibling subscribers still receive the frame.
      }
    }
  }

  function handleReconnect(): void {
    for (const bucket of buckets.values()) bucket.seen.clear();
    for (const entry of [...resetEntries]) {
      if (entry.disposed) continue;
      try {
        entry.onReset?.();
      } catch {
        // Isolate reset failures.
      }
    }
  }

  const frames =
    listen &&
    createAttachment(listen, GENUI_FRAME_EVENT, (raw) => {
      if (typeof raw === 'string') handleRawFrame(raw);
    });
  const reconnects = listen && createAttachment(listen, ENGINE_RECONNECTED_EVENT, handleReconnect);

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
      let bucket = buckets.get(type);
      if (!bucket) {
        bucket = { entries: new Set(), seen: createRecentIdSet(dedupeWindow) };
        buckets.set(type, bucket);
      }
      bucket.entries.add(entry);
    }
    if (entry.onReset) resetEntries.add(entry);

    activeSubscribers += 1;
    frames?.ensure();
    reconnects?.ensure();

    return () => {
      if (entry.disposed) return;
      entry.disposed = true;
      for (const type of types) {
        const bucket = buckets.get(type);
        if (!bucket) continue;
        bucket.entries.delete(entry);
        if (bucket.entries.size === 0) buckets.delete(type);
      }
      resetEntries.delete(entry);
      activeSubscribers -= 1;
      if (activeSubscribers === 0) {
        frames?.release();
        reconnects?.release();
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
