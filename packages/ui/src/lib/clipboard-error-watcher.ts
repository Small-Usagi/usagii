import type { ClipboardErrorCandidate } from '@usagii/shared';
import type { Accessor } from 'solid-js';
import type { DailyDriverIpc } from './engine-ipc';
import { createSyncedSignal } from './sync-signal';

/** Focus settles for this long before the clipboard is looked at (alt-tab bursts read once). */
export const CLIPBOARD_FOCUS_DEBOUNCE_MS = 150;

/** The checkout whose files a pasted stack trace is matched against. */
export interface ClipboardErrorScope {
  readonly rootPath: string | null;
  readonly distro?: string;
}

export interface ClipboardErrorWatcher {
  /** The error on the clipboard, or `null`. Never written to disk until the person attaches it. */
  readonly candidate: Accessor<ClipboardErrorCandidate | null>;
  /** Hides the chip and remembers the error for this session. */
  readonly dismiss: () => void;
  /** Hides the chip after its content went into the draft; the same error may be offered again. */
  readonly markAttached: () => void;
  readonly dispose: () => void;
}

/**
 * @primitive createClipboardErrorWatcher
 * @invariants
 * - Looks at the clipboard only after a window `focus` event (debounced), never on a timer, and only
 *   through the host's `clipboard_read_safe`; `navigator.clipboard` is never used.
 * - Sends the last sequence number, so an unchanged clipboard costs no read. A failed inspection
 *   keeps the old number and is tried again on the next focus.
 * - A clipboard that changed to something private, too large or harmless clears the chip.
 * - A candidate belongs to one checkout: it is hidden while another project is open.
 * @consumers `AppShell.tsx`, `<ClipboardErrorChip />`
 */
export function createClipboardErrorWatcher(options: {
  readonly ipc: Pick<
    DailyDriverIpc,
    'readClipboardSafe' | 'inspectClipboardError' | 'dismissClipboardError'
  >;
  readonly scope: Accessor<ClipboardErrorScope>;
  readonly target?: Pick<Window, 'addEventListener' | 'removeEventListener'>;
}): ClipboardErrorWatcher {
  const { ipc, scope } = options;
  const target = options.target ?? window;
  const [found, setFound] = createSyncedSignal<{
    readonly rootPath: string | null;
    readonly candidate: ClipboardErrorCandidate;
  } | null>(null);
  let sequence = 0;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const look = async (): Promise<void> => {
    generation += 1;
    const mine = generation;
    const { rootPath, distro } = scope();
    try {
      const read = await ipc.readClipboardSafe(sequence);
      if (mine !== generation || !read.changed) return;
      if (read.skippedPrivate || read.tooLarge || !read.text) {
        sequence = read.sequence;
        setFound(null);
        return;
      }
      const { candidate } = await ipc.inspectClipboardError({
        rootPath,
        ...(distro ? { distro } : {}),
        text: read.text,
      });
      if (mine !== generation) return;
      sequence = read.sequence;
      setFound(candidate ? { rootPath, candidate } : null);
    } catch {
      // The chip is a convenience: a host or engine that cannot answer simply shows nothing.
    }
  };

  const onFocus = (): void => {
    clearTimeout(timer);
    timer = setTimeout(() => void look(), CLIPBOARD_FOCUS_DEBOUNCE_MS);
  };
  target.addEventListener('focus', onFocus);

  const candidate = (): ClipboardErrorCandidate | null => {
    const current = found();
    return current && current.rootPath === scope().rootPath ? current.candidate : null;
  };

  return {
    candidate,
    dismiss() {
      const current = found();
      if (!current) return;
      setFound(null);
      ipc.dismissClipboardError(current.candidate.hash).catch(() => undefined);
    },
    markAttached: () => setFound(null),
    dispose() {
      generation += 1;
      clearTimeout(timer);
      target.removeEventListener('focus', onFocus);
    },
  };
}
