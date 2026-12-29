import { type ComputerAbortKeysProblem, computerAbortKeysProblem } from '@usagii/shared';
import { createEffect, useContext } from 'solid-js';
import { AppRpcContext } from '../../../lib/app-rpc';

export type SystemKeysProblem = ComputerAbortKeysProblem | 'taken';

/** The host stops listening to this by itself after a few seconds, in case this page freezes. */
const STILL_RECORDING_MS = 4_000;

/**
 * - For shortcuts the desktop host claims (`SYSTEM_HOTKEY_IDS`). While `recording`, pressing the stop shortcut
 *   stops nothing; it works again as soon as recording ends in any way, the page closing included.
 * - `check` says why keys can't be had. When the host doesn't answer it finds nothing: saving asks it again.
 */
export function createSystemKeys(recording: () => boolean): {
  readonly check: (keys: unknown) => Promise<SystemKeysProblem | null>;
} {
  const rpc = useContext(AppRpcContext);
  const tell = (on: boolean): void =>
    void rpc?.call('computer.abortKeys.recording', { on }).catch(() => undefined);
  createEffect(recording, (on) => {
    if (!on) return;
    tell(true);
    const timer = setInterval(() => tell(true), STILL_RECORDING_MS);
    return () => {
      clearInterval(timer);
      tell(false);
    };
  });
  return {
    async check(keys) {
      if (typeof keys !== 'string') return 'unsupported';
      const problem = computerAbortKeysProblem(keys);
      if (problem || !rpc) return problem;
      const answer = await rpc.call('computer.abortKeys.check', { keys }).catch(() => null);
      return answer?.problem ?? null;
    },
  };
}
