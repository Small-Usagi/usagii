import { browserSettingsSchema } from '@usagii/shared';
import { untrack } from 'solid-js';
import type { AppSetting } from './app-settings';
import { createSyncedSignal } from './sync-signal';

const STORAGE_KEY = 'usagii.browser.settings.v1';
/** Written once what the window had was given to the engine. */
const MOVED_KEY = 'usagii.browser.settings.moved';

type BrowserSettingsStorage = Pick<Storage, 'getItem' | 'setItem'>;

function loadBrowserSettings(storage: BrowserSettingsStorage) {
  try {
    const parsed = browserSettingsSchema.safeParse(
      JSON.parse(storage.getItem(STORAGE_KEY) ?? '{}'),
    );
    if (parsed.success) return parsed.data;
  } catch {
    // Missing or corrupt storage falls back to schema defaults.
  }
  return browserSettingsSchema.parse({});
}

/**
 * App-wide browser preferences: homepage and "Playwright for agents". They live in the engine's `browser` setting, so
 * profiles can share them and backups have them. The window keeps a copy for the moment before the engine answers, and
 * is the only place without one (tests, browser preview).
 */
export function createBrowserSettings(
  storage: BrowserSettingsStorage,
  engine?: AppSetting<'browser'>,
) {
  const defaults = browserSettingsSchema.parse({});
  const [copy, setCopy] = createSyncedSignal(loadBrowserSettings(storage));
  const current = () => {
    if (!engine?.ready()) return copy();
    const { homepage, playwrightEnabled } = engine.value();
    return { homepage: homepage ?? defaults.homepage, playwrightEnabled };
  };
  const save = (change: Partial<typeof defaults>): 'saved' | 'invalid' | 'save_failed' => {
    const parsed = browserSettingsSchema.safeParse({ ...current(), ...change });
    if (!parsed.success) return 'invalid';
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(parsed.data));
    } catch {
      if (!engine?.ready()) return 'save_failed';
    }
    setCopy(parsed.data);
    if (engine?.ready()) {
      void engine.save(
        Object.fromEntries(
          Object.keys(change).map((field) => [field, parsed.data[field as keyof typeof defaults]]),
        ),
      );
    }
    return 'saved';
  };

  return {
    homepage: () => current().homepage,
    playwrightEnabled: () => current().playwrightEnabled,
    saveHomepage: (homepage: string) => save({ homepage }),
    savePlaywrightEnabled: (playwrightEnabled: boolean) => save({ playwrightEnabled }),
    /** Gives the engine what an earlier version kept in the window, once. Call it when the engine's value is there. */
    moveToEngine: (): void =>
      untrack(() => {
        if (!engine?.ready()) return;
        try {
          if (storage.getItem(MOVED_KEY) !== null) return;
          const had =
            storage.getItem(STORAGE_KEY) === null ? defaults : loadBrowserSettings(storage);
          const change = {
            ...(engine.value().homepage === null && had.homepage !== defaults.homepage
              ? { homepage: had.homepage }
              : {}),
            ...(had.playwrightEnabled ? { playwrightEnabled: true } : {}),
          };
          const done = (): void => storage.setItem(MOVED_KEY, '1');
          if (Object.keys(change).length === 0) done();
          else void engine.save(change).then((saved) => saved && done());
        } catch {
          // Storage can't be read; the engine's values count.
        }
      }),
    /** Back to the defaults, after "Reset all settings". The engine has reset its own already. */
    reset(): void {
      try {
        storage.setItem(STORAGE_KEY, JSON.stringify(defaults));
      } catch {
        return;
      }
      setCopy(defaults);
    },
  };
}
