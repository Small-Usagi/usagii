import type { SessionRecap } from '@usagii/shared';
import { type Accessor, createEffect } from 'solid-js';
import type { DailyDriverIpc } from './engine-ipc';
import { createSyncedSignal } from './sync-signal';

/** A window left alone for this long asks again when it comes back. */
export const RECAP_REFOCUS_MS = 10 * 60_000;

export interface SessionRecapStore {
  readonly recap: Accessor<SessionRecap | null>;
  /** Hides the banner until this session's facts change (`recap.dismiss`). */
  readonly dismiss: () => void;
  /** Hides the banner for now; opening the session again may show it. */
  readonly hide: () => void;
}

/**
 * @primitive createSessionRecap
 * @invariants
 * - Asks the engine when a session opens, and when the window returns after `RECAP_REFOCUS_MS` away.
 *   Never on a timer. Answers for a session that is no longer open are dropped.
 * - A running turn hides the recap: the person is already back at work.
 * - Failures show nothing; opening a session never waits for the recap.
 * @consumers `AppShell.tsx`, `<WhereYouLeftOffBanner />`
 */
export function createSessionRecap(options: {
  readonly ipc: Pick<DailyDriverIpc, 'getSessionRecap' | 'dismissSessionRecap'>;
  readonly activeThreadId: Accessor<string | null>;
  readonly turnRunning: Accessor<boolean>;
  readonly target?: Pick<Window, 'addEventListener' | 'removeEventListener'>;
  readonly now?: () => number;
}): SessionRecapStore {
  const { ipc, activeThreadId, turnRunning } = options;
  const target = options.target ?? window;
  const now = options.now ?? Date.now;
  const [recap, setRecap] = createSyncedSignal<SessionRecap | null>(null);
  let generation = 0;
  let leftAt: number | null = null;

  const hide = (): void => {
    generation += 1;
    setRecap(null);
  };

  const ask = async (threadId: string): Promise<void> => {
    generation += 1;
    const mine = generation;
    try {
      const reply = await ipc.getSessionRecap(threadId);
      if (mine === generation) setRecap(reply.recap);
    } catch {
      // No recap is better than an error for a banner nobody asked for.
    }
  };

  createEffect(activeThreadId, (threadId) => {
    hide();
    if (threadId) void ask(threadId);
  });
  createEffect(turnRunning, (running) => {
    if (running) hide();
  });
  createEffect(
    () => undefined,
    () => {
      const onBlur = (): void => {
        leftAt = now();
      };
      const onFocus = (): void => {
        const away = leftAt === null ? 0 : now() - leftAt;
        leftAt = null;
        const threadId = activeThreadId();
        if (away >= RECAP_REFOCUS_MS && threadId && !turnRunning()) void ask(threadId);
      };
      target.addEventListener('blur', onBlur);
      target.addEventListener('focus', onFocus);
      return () => {
        generation += 1;
        target.removeEventListener('blur', onBlur);
        target.removeEventListener('focus', onFocus);
      };
    },
  );

  return {
    recap,
    hide,
    dismiss() {
      const current = recap();
      if (!current) return;
      hide();
      ipc.dismissSessionRecap(current.threadId, current.fingerprint).catch(() => undefined);
    },
  };
}
