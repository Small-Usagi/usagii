/**
 * Opening and controlling the OS windows that hold panes moved out of the main window.
 *
 * @primitive DetachedWindowPort
 * @invariants
 * - `open` answers at once: a refused window is known before any tab leaves its pane.
 * - The new window shares this page's JavaScript; only native window calls go through Tauri.
 * - A window asks to be closed (`onCloseRequested`) and stays until `close` is called for its label.
 * @consumers `createDetachedPanes.ts`, `DetachedPanes.tsx`, `index.tsx`
 */
export const CLOSE_REQUESTED_EVENT = 'pane:window-close-requested' as const;
export const DETACHED_WINDOW_PREFIX = 'detached-pane-' as const;
/** The main window's label, which `focus` takes too. */
export const MAIN_WINDOW_LABEL = 'main' as const;

/** Whether `paneId` is a pane in a window of its own; such a pane uses its window's label as its id. */
export function isDetachedPaneId(paneId: string): boolean {
  return paneId.startsWith(DETACHED_WINDOW_PREFIX);
}

export interface DetachedWindow {
  /** Tauri window label. */
  readonly label: string;
  /** The page's handle to it, for drawing. */
  readonly window: Window;
}

export interface DetachedWindowPort {
  /** Opens an empty, still hidden window; `null` when it was refused. */
  open(): DetachedWindow | null;
  /** Reveals a window once it has something to show, or brings it to the front. */
  focus(label: string): void;
  close(label: string): void;
  startDragging(label: string): void;
  toggleMaximize(label: string): void;
  onCloseRequested(handler: (label: string) => void): () => void;
}

interface NativeWindow {
  show(): Promise<void>;
  unminimize(): Promise<void>;
  setFocus(): Promise<void>;
  startDragging(): Promise<void>;
  toggleMaximize(): Promise<void>;
}

export interface TauriDetachedWindowDeps {
  readonly invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  readonly listen: (event: string, handler: (payload: unknown) => void) => Promise<() => void>;
  readonly nativeWindow: (label: string) => Promise<NativeWindow | null>;
  readonly openWindow: (url: string) => Window | null;
}

/** Creates the Tauri-backed {@link DetachedWindowPort}. */
export function createTauriDetachedWindowPort(deps: TauriDetachedWindowDeps): DetachedWindowPort {
  let nextNumber = 0;
  const run = (label: string, action: (win: NativeWindow) => Promise<unknown>): void => {
    void deps
      .nativeWindow(label)
      .then((win) => win && action(win))
      .catch((error: unknown) => console.warn(`window '${label}' did not respond`, error));
  };
  return {
    open() {
      nextNumber += 1;
      // The Rust side names the window after the number in this address and refuses anything else.
      const opened = deps.openWindow(`about:blank#usagii-detached-pane-${nextNumber}`);
      if (!opened) return null;
      const label = `${DETACHED_WINDOW_PREFIX}${nextNumber}`;
      // Native events name a window by its label; `separateWindowNamed` finds it again.
      opened.name = label;
      return { label, window: opened };
    },
    focus: (label) =>
      run(label, async (win) => {
        await win.show();
        await win.unminimize();
        await win.setFocus();
      }),
    close: (label) => {
      void deps
        .invoke('pane_detach_close', { windowLabel: label })
        .catch((error: unknown) => console.warn(`window '${label}' could not be closed`, error));
    },
    startDragging: (label) => run(label, (win) => win.startDragging()),
    toggleMaximize: (label) => run(label, (win) => win.toggleMaximize()),
    onCloseRequested(handler) {
      let stopped = false;
      let unlisten: (() => void) | undefined;
      void deps
        .listen(CLOSE_REQUESTED_EVENT, (label) => {
          if (!stopped && typeof label === 'string') handler(label);
        })
        .then((off) => {
          if (stopped) off();
          else unlisten = off;
        });
      return () => {
        stopped = true;
        unlisten?.();
      };
    },
  };
}
