import { appearanceLocaleSchema } from '@usagii/shared';
import { createEffect } from 'solid-js';
import type { AppearanceSession } from '../lib/appearance-session';
import { type I18nInstance, resolveLocale } from './catalog';
import type { SupportedLocale } from './types';

/** The language the settings had last, so a window can start in it before the engine answers. */
const LOCALE_KEY = 'usagii.locale.v1';
/** Written on every start, also by versions that did not remember the language. */
const RAN_BEFORE_KEY = 'usagii.theme.mode.v1';

/** Whether the app ran here before it remembered languages. Its English may then be someone's choice. */
let upgraded = false;

/** `null` when none was saved yet, `undefined` when that can't be known. */
function savedLocale(): SupportedLocale | null | undefined {
  try {
    const saved = localStorage.getItem(LOCALE_KEY);
    return saved === null ? null : (appearanceLocaleSchema.safeParse(saved).data ?? null);
  } catch {
    return undefined;
  }
}

function saveLocale(locale: SupportedLocale): void {
  try {
    localStorage.setItem(LOCALE_KEY, locale);
  } catch {
    // The next start then follows Windows until the settings are read.
  }
}

/** The language to start in: the saved one, or the one Windows uses. */
export function startLocale(): SupportedLocale {
  const saved = savedLocale();
  upgraded = saved === null && localStorage.getItem(RAN_BEFORE_KEY) !== null;
  return saved ?? resolveLocale(navigator.language);
}

/**
 * @primitive createLocaleSync
 * @invariants
 * - The interface follows the language in the settings, and the window remembers it for its next start.
 * - English is also what the settings hold before anyone chose. With nothing remembered yet, the language
 *   on screen is kept and written to the settings, so they show what is used and a later choice counts.
 *   An app that was updated keeps the English in its settings: someone may have chosen it.
 * - Call `loaded` once the settings have been read.
 * @consumers `createShellSessions`
 */
export function createLocaleSync(
  i18n: Pick<I18nInstance, 'locale' | 'setLocale'>,
  appearance: Pick<AppearanceSession, 'state' | 'setSettings'>,
): { loaded(): void } {
  const follow = (locale: SupportedLocale): void => {
    i18n.setLocale(locale);
    saveLocale(locale);
  };
  createEffect(
    () => appearance.state().settings.locale,
    (next, previous) => {
      if (previous !== undefined && next !== previous) follow(next);
    },
  );
  return {
    loaded() {
      const { locale } = appearance.state().settings;
      const shown = i18n.locale();
      if (locale === 'en' && shown !== 'en' && savedLocale() === null && !upgraded) {
        void appearance.setSettings({ locale: shown });
      } else if (savedLocale() !== undefined) {
        follow(locale);
      }
    },
  };
}
