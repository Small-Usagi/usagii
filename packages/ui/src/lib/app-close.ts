/** Work to finish before the app closes; the close waits (briefly) for its promise. */
export type BeforeCloseHandler = () => Promise<unknown> | unknown;

/** Lets shell parts register last-moment work for app close. */
export interface AppCloseHooks {
  /** Registers `handler` for app close; returns its unregister. */
  readonly onBeforeClose: (handler: BeforeCloseHandler) => () => void;
}

export interface AppCloseBridgeDeps {
  /** Tauri `listen`: subscribes to `app:before-close`. Absent outside Tauri. */
  readonly listen?: (event: string, handler: () => void) => Promise<() => void>;
  /** Tells Rust the UI is done (`app_close_flush_ack`), so it closes without waiting out its timeout. */
  readonly ack?: () => Promise<unknown>;
  /** Fires `pagehide` (the browser build closing or reloading the tab). */
  readonly target?: Pick<Window, 'addEventListener' | 'removeEventListener'>;
}

/** The event `src-tauri/src/window_state.rs` emits on `CloseRequested` (`APP_BEFORE_CLOSE_EVENT`). */
export const APP_BEFORE_CLOSE_EVENT = 'app:before-close';

/**
 * The UI side of Tauri's close handshake. On `CloseRequested`, Rust emits `app:before-close` and waits
 * up to 150ms (`CLOSE_FLUSH_TIMEOUT_MS`) for `app_close_flush_ack` before destroying the window, which
 * kills the webview without disposing the Solid tree (so `onCleanup` does not run). This runs every
 * registered handler, waits for all of them to settle and then acks. `pagehide` runs them too, without
 * an ack, for the browser build. Handlers run at most once per close.
 */
export function createAppCloseBridge(deps: AppCloseBridgeDeps): AppCloseHooks & {
  readonly dispose: () => void;
} {
  const handlers = new Set<BeforeCloseHandler>();
  let running: Promise<void> | null = null;

  const runAll = (): Promise<void> => {
    if (!running) {
      running = Promise.allSettled([...handlers].map(async (handler) => handler())).then(
        () => undefined,
      );
    }
    return running;
  };

  const onPageHide = (): void => {
    void runAll();
  };
  deps.target?.addEventListener('pagehide', onPageHide);

  let disposed = false;
  let unlisten: (() => void) | undefined;
  void deps
    .listen?.(APP_BEFORE_CLOSE_EVENT, () => {
      void runAll()
        .then(() => deps.ack?.())
        .catch(() => undefined);
    })
    .then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    })
    .catch(() => undefined);

  return {
    onBeforeClose(handler) {
      handlers.add(handler);
      return () => {
        handlers.delete(handler);
      };
    },
    dispose() {
      disposed = true;
      deps.target?.removeEventListener('pagehide', onPageHide);
      unlisten?.();
      handlers.clear();
    },
  };
}
