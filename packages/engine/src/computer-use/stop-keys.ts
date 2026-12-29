import {
  COMPUTER_ABORT_HOTKEY_ID,
  computerAbortKeys,
  computerAbortKeysProblem,
} from '@usagii/shared';
import { AppError } from '../app/router';
import type { AsyncHotkeySettingsStore } from '../db/hotkey-settings-store';
import type { ComputerHost } from './control';

const CHANGE_TIMEOUT_MS = 10_000;

/**
 * @primitive withStopKeys
 * @invariants
 * - The shortcuts' store, but the stop shortcut is saved only after Windows gave Usagii the new keys. When it
 *   doesn't, saving fails, nothing is stored and the old keys go on working.
 * - The stop shortcut always has keys: unbinding it is refused.
 * - When saving fails after Windows changed, the old keys are put back.
 * @consumers `main.ts`, `packages/engine/test/computer-stop-keys.test.ts`
 */
export function withStopKeys(
  store: AsyncHotkeySettingsStore,
  host: ComputerHost,
): AsyncHotkeySettingsStore {
  const change = async (keys: string): Promise<void> => {
    try {
      await host('computer.abort_keys.change', { keys }, { timeoutMs: CHANGE_TIMEOUT_MS });
    } catch (error) {
      // Not Windows: there is no computer use to stop, so nothing speaks against saving.
      if (!(error instanceof AppError && error.code === 'host_unsupported')) throw error;
    }
  };
  return {
    getSettings: () => store.getSettings(),
    async saveSettings(next) {
      const own = next.overrides[COMPUTER_ABORT_HOTKEY_ID];
      if (own !== undefined) {
        const problem = typeof own === 'string' ? computerAbortKeysProblem(own) : 'unsupported';
        if (problem) throw new AppError(`keys_${problem}`);
      }
      const before = computerAbortKeys(
        (await store.getSettings()).settings.overrides[COMPUTER_ABORT_HOTKEY_ID],
      );
      const after = computerAbortKeys(own);
      if (before === after) return store.saveSettings(next);
      await change(after);
      try {
        return await store.saveSettings(next);
      } catch (error) {
        await change(before).catch(() => undefined);
        throw error;
      }
    },
  };
}
