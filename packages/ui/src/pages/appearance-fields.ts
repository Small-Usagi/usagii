import type { AppearanceSettings } from '@usagii/shared';
import { createSignal } from 'solid-js';
import { appearanceErrorKey } from '../i18n/appearance-error';
import type { AppearanceSession, ThemeScanEntry, ThemeSlotKey } from '../lib/appearance-session';
import { usePrimitiveTranslate } from '../primitives';
import { spawnToast } from '../primitives/shared';

/** What an operation is shown under: the setting it saves, or one of the theme tools. */
export type AppearanceField = keyof AppearanceSettings | 'import' | 'scan';

/**
 * Saving and error placement for pages over `AppearanceSettings` (General and Appearance). A setting that
 * could not be saved is a toast with Retry: its control already shows the old value again. Theme files keep
 * their error beside the button, since it says what to fix. Retry waits for a save or scan that is running.
 */
export function createAppearanceFields(session: AppearanceSession) {
  const t = usePrimitiveTranslate();
  const [field, setField] = createSignal<AppearanceField | null>(null);
  const reportFailedSave = (retry: () => void): void => {
    spawnToast('error', t('appearance.saveFailed'), t('appearance.retry'), retry);
  };
  const saveFailed = (): boolean =>
    session.errorCode() !== null && session.errorOperation() === 'save';
  const retryWhenIdle = (retry: () => Promise<void>): void =>
    reportFailedSave(() => void session.idle().then(retry));
  const save = async <K extends keyof AppearanceSettings>(
    key: K,
    value: AppearanceSettings[K],
  ): Promise<void> => {
    setField(() => key);
    await session.setSettings({ [key]: value });
    if (saveFailed()) retryWhenIdle(() => save(key, value));
  };
  /** Imports a scanned theme into `key`; Retry uses the same slot, whichever list is open by then. */
  const selectDiscovery = async (
    entry: ThemeScanEntry,
    target: 'light' | 'dark',
    key: ThemeSlotKey,
  ): Promise<void> => {
    setField(() => key);
    await session.selectDiscovery(entry, target, key);
    if (saveFailed()) retryWhenIdle(() => selectDiscovery(entry, target, key));
  };
  return {
    settings: (): AppearanceSettings => session.state().settings,
    ready: (): boolean => session.ready(),
    setField,
    busyFor: (target: AppearanceField): boolean => session.busy() !== null && field() === target,
    save: <K extends keyof AppearanceSettings>(key: K, value: AppearanceSettings[K]): void => {
      void save(key, value);
    },
    selectDiscovery,
    reportFailedSave,
    /** The last failure of a theme tool, when it belongs to this field. */
    errorFor: (target: AppearanceField): string | undefined => {
      const code = session.errorCode();
      const operation = session.errorOperation();
      if (code === null || (operation !== 'import' && operation !== 'scan') || field() !== target) {
        return undefined;
      }
      return t(appearanceErrorKey(code));
    },
  };
}
export type AppearanceFields = ReturnType<typeof createAppearanceFields>;
