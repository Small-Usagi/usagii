import type { AppearanceSettings } from '@usagii/shared';
import { createSignal } from 'solid-js';
import { usePrimitiveTranslate } from '../components/primitives';
import { appearanceErrorKey } from '../i18n/appearance-error';
import type { AppearanceSession } from '../lib/appearance-session';

/** What an operation is shown under: the setting it saves, or one of the theme tools. */
export type AppearanceField = keyof AppearanceSettings | 'import' | 'scan';

/** Saving and error placement for pages over `AppearanceSettings` (General and Appearance). */
export function createAppearanceFields(session: AppearanceSession) {
  const t = usePrimitiveTranslate();
  const [field, setField] = createSignal<AppearanceField | null>(null);
  return {
    settings: (): AppearanceSettings => session.state().settings,
    ready: (): boolean => session.ready(),
    setField,
    busyFor: (target: AppearanceField): boolean => session.busy() !== null && field() === target,
    save: <K extends keyof AppearanceSettings>(key: K, value: AppearanceSettings[K]): void => {
      setField(() => key);
      void session.setSettings({ [key]: value });
    },
    /** The last failure, when it belongs to this field; a failed load has its own notice. */
    errorFor: (target: AppearanceField): string | undefined => {
      const code = session.errorCode();
      if (code === null || session.errorOperation() === 'load' || field() !== target) {
        return undefined;
      }
      return t(appearanceErrorKey(code));
    },
  };
}
export type AppearanceFields = ReturnType<typeof createAppearanceFields>;
