import { createSignal, onCleanup } from 'solid-js';

/** How long a Copy button shows its checkmark and announces "Copied" before reverting. */
export const COPY_FEEDBACK_MS = 1800;

export interface CopyFeedback {
  /** Key of the control that most recently copied, or `null`. */
  readonly copiedKey: () => string | null;
  /** Copies non-blank `text`, keyed to the button that asked; blank text is ignored. */
  copy(key: string, text: string): void;
}

/**
 * Shared clipboard feedback: ignores blank text, writes the clipboard, marks `key` as copied for
 * {@link COPY_FEEDBACK_MS}, then reverts it. The timer is cleared on owner disposal.
 */
export function createCopyFeedback(): CopyFeedback {
  const [copiedKey, setCopiedKey] = createSignal<string | null>(null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  const clearTimer = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  onCleanup(() => {
    disposed = true;
    clearTimer();
  });

  return {
    copiedKey,
    copy(key, text) {
      if (!text.trim()) return;
      const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
      if (!clipboard?.writeText) return;
      void clipboard.writeText(text).then(
        () => {
          if (disposed) return;
          setCopiedKey(key);
          clearTimer();
          timer = setTimeout(() => {
            timer = undefined;
            if (disposed) return;
            setCopiedKey((prev) => (prev === key ? null : prev));
          }, COPY_FEEDBACK_MS);
        },
        () => undefined,
      );
    },
  };
}
