import { createSignal } from 'solid-js';
import { EXTERNAL_STORE_SIGNAL } from './sync-signal';

/**
 * Which window an element lives in. The app's one page also draws the panes moved to separate windows, so code that
 * measures a viewport, listens for outside clicks or reads focus must ask the element, not the global `window`.
 *
 * @primitive own-window (`ownerDocumentOf`, `ownerWindowOf`, `separateWindowNamed`, `activeClipboard`, `copyText`,
 *   `windowMoves`, `appHasFocus`)
 * @invariants
 * - Without an element, or in the main window, the answers are the page's own `document` and `window`.
 * - Only the focused window may write the clipboard, so `activeClipboard` picks that one.
 * - An element's window can change while it stays mounted, which nothing reactive sees: whoever holds a listener or a
 *   mount from its window reads `windowMoves()` too and takes them afresh.
 * @consumers overlay primitives, `DetachedWindowHost.tsx`, `pane-view-keeper.tsx`, `WebView2Surface.tsx`, drag controllers, copy buttons, `features/terminal/screen.ts`
 */
type OwnWindow = Window & typeof globalThis;

const separateWindows = new Set<Window>();

export function ownerDocumentOf(node: Node | null | undefined): Document {
  return node?.ownerDocument ?? document;
}

export function ownerWindowOf(node: Node | null | undefined): OwnWindow {
  return (node?.ownerDocument?.defaultView as OwnWindow | null | undefined) ?? window;
}

/** Announces a separate window the page draws into; returns the removal. */
export function trackSeparateWindow(target: Window): () => void {
  separateWindows.add(target);
  return () => {
    separateWindows.delete(target);
  };
}

/** The open separate window with this `name` (its Tauri label), if there is one. */
export function separateWindowNamed(name: string): Window | undefined {
  return [...separateWindows].find((target) => target.name === name && !target.closed);
}

const [moves, setMoves] = createSignal(0, EXTERNAL_STORE_SIGNAL);

/** Changes each time a live view has arrived in another pane, possibly in another window. */
export const windowMoves = moves;

export function noteWindowMove(): void {
  setMoves((count) => count + 1);
}

/** Whether the user is in one of the app's own pages: the main window's, or a separate window's. */
export function appHasFocus(): boolean {
  if (document.hasFocus()) return true;
  return [...separateWindows].some((target) => !target.closed && target.document.hasFocus());
}

/** The clipboard of the window the user is in, or `undefined` where there is none. */
export function activeClipboard(): Clipboard | undefined {
  for (const target of separateWindows) {
    if (!target.closed && target.document.hasFocus()) return target.navigator.clipboard;
  }
  return typeof navigator === 'undefined' ? undefined : navigator.clipboard;
}

/** Copies `text` from whichever window the user is in; `onCopied` runs only when it worked. */
export function copyText(text: string, onCopied: () => void = () => {}): void {
  void activeClipboard()
    ?.writeText(text)
    .then(onCopied, () => undefined);
}
