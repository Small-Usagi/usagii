/**
 * Which window an element lives in. The app's one page also draws the panes moved to separate windows, so code that
 * measures a viewport, listens for outside clicks or reads focus must ask the element, not the global `window`.
 *
 * @primitive own-window (`ownerDocumentOf`, `ownerWindowOf`, `separateWindowNamed`, `activeClipboard`, `copyText`)
 * @invariants
 * - Without an element, or in the main window, the answers are the page's own `document` and `window`.
 * - Only the focused window may write the clipboard, so `activeClipboard` picks that one.
 * @consumers overlay primitives, `DetachedWindowHost.tsx`, drag controllers, copy buttons, `features/terminal/screen.ts`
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
