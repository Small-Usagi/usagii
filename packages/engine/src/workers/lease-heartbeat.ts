export interface LeaseHeartbeat {
  /** Ends the heartbeat; `onLost` never fires afterwards. Safe to call twice. */
  stop(): void;
}

/**
 * @primitive startLeaseHeartbeat
 * @invariants
 * - Calls `renew` every `intervalMs` until stopped or lost. Beats never overlap: ticks
 *   during a slow renewal are skipped.
 * - `renew` returns `null` while the lease is held, or why it was lost; a loss ends the heartbeat
 *   and calls `onLost` once. A renewal that throws proves nothing, so the next tick retries it.
 * - The timer is `unref`'d and never keeps the process alive.
 * @consumers `WorkerLeaseManager.startHeartbeat`, `claimWorktreeFiles`
 */
export function startLeaseHeartbeat<Reason>(options: {
  readonly intervalMs: number;
  readonly renew: () => Reason | null | Promise<Reason | null>;
  readonly onLost?: (reason: Reason) => void;
}): LeaseHeartbeat {
  let stopped = false;
  let beating = false;
  const stop = (): void => {
    stopped = true;
    clearInterval(timer);
  };
  const beat = async (): Promise<void> => {
    if (beating || stopped) return;
    beating = true;
    try {
      const lost = await options.renew();
      if (lost === null || stopped) return;
      stop();
      options.onLost?.(lost);
    } catch {
      // Unknown outcome (e.g. a busy database): the next tick asks again.
    } finally {
      beating = false;
    }
  };
  const timer = setInterval(() => void beat(), Math.max(1, options.intervalMs));
  timer.unref();
  return { stop };
}
