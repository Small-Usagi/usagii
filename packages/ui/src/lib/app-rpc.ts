import {
  APP_EVENTS,
  APP_METHODS,
  type AppEventData,
  type AppEventTopic,
  type AppMethodName,
  type AppMethodParams,
  type AppMethodResult,
  decodeMessage,
  encodeMessage,
  PROTOCOL_VERSION,
} from '@usagii/shared';
import { createContext, useContext } from 'solid-js';
import {
  createRecentIdSet,
  ENGINE_RECONNECTED_EVENT,
  GENUI_FRAME_EVENT,
  type InvokeFn,
  type ListenFn,
} from './engine-ipc';

/** A refused or failed call. `detail` is written for people when the engine gave one. */
export class AppCallError extends Error {
  constructor(
    readonly code: string,
    readonly detail = '',
  ) {
    super(detail || code);
    this.name = 'AppCallError';
  }
}

/**
 * @primitive AppRpc (UI side of `app.call` / `app.event`)
 * @invariants
 * - Typed by `APP_METHODS` / `APP_EVENTS`; results and events are parsed before anyone sees them.
 * - Rejects with `AppCallError` only.
 * - `on` delivers each event once, although both supervisor sockets forward it.
 * - `onReconnect` fires after the engine came back: events sent in between are lost, so reload what you show.
 * @consumers `useAppRpc()` in Settings pages, `createAppSettings`
 */
export interface AppRpc {
  call<M extends AppMethodName>(
    method: M,
    ...params: Record<string, never> extends AppMethodParams<M>
      ? [params?: AppMethodParams<M>]
      : [params: AppMethodParams<M>]
  ): Promise<AppMethodResult<M>>;
  on<T extends AppEventTopic>(topic: T, listener: (data: AppEventData<T>) => void): () => void;
  onReconnect(listener: () => void): () => void;
}

export function createAppRpc(invoke: InvokeFn, listen?: ListenFn): AppRpc {
  const nonce = crypto.randomUUID().replaceAll('-', '');
  let seq = 0;
  const listeners = new Map<string, Set<(data: never) => void>>();
  const reconnected = new Set<() => void>();
  const seen = createRecentIdSet(1024);
  let started = false;

  const start = (): void => {
    if (started || !listen) return;
    started = true;
    void listen(GENUI_FRAME_EVENT, (raw) => {
      if (typeof raw !== 'string' || !raw.includes('"app.event"')) return;
      try {
        const msg = decodeMessage(raw);
        if (msg.type !== 'app.event' || !seen.add(msg.id)) return;
        const { topic, data } = msg.payload;
        if (!Object.hasOwn(APP_EVENTS, topic)) return;
        const parsed = APP_EVENTS[topic as AppEventTopic].parse(data);
        for (const listener of listeners.get(topic) ?? []) listener(parsed as never);
      } catch {
        // A malformed push is dropped; the page still has its last good state.
      }
    }).catch(() => undefined);
    void listen(ENGINE_RECONNECTED_EVENT, () => {
      for (const listener of reconnected) listener();
    }).catch(() => undefined);
  };

  return {
    async call(method, ...rest) {
      seq += 1;
      const id = `ui-app-${nonce}-${seq}`;
      let reply: ReturnType<typeof decodeMessage>;
      try {
        const rawJson = encodeMessage({
          v: PROTOCOL_VERSION,
          id,
          type: 'app.call',
          payload: { method, params: (rest[0] ?? {}) as Record<string, unknown> },
        });
        reply = decodeMessage(await invoke('engine_send', { rawJson }));
      } catch {
        throw new AppCallError('unreachable');
      }
      if (reply.type === 'error') {
        throw new AppCallError(reply.payload.code, reply.payload.message);
      }
      if (reply.type !== 'app.result' || reply.id !== id) throw new AppCallError('malformed');
      const parsed = APP_METHODS[method].result.safeParse(reply.payload.result);
      if (!parsed.success) throw new AppCallError('malformed');
      return parsed.data as never;
    },
    on(topic, listener) {
      start();
      const set = listeners.get(topic) ?? new Set();
      listeners.set(topic, set);
      set.add(listener as (data: never) => void);
      return () => {
        set.delete(listener as (data: never) => void);
      };
    },
    onReconnect(listener) {
      start();
      reconnected.add(listener);
      return () => {
        reconnected.delete(listener);
      };
    },
  };
}

export const AppRpcContext = createContext<AppRpc | null>(null);

/** The app channel of the running shell. */
export function useAppRpc(): AppRpc {
  const rpc = useContext(AppRpcContext);
  if (!rpc) throw new Error('useAppRpc: no AppRpcContext above this component');
  return rpc;
}
