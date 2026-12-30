import {
  type AppSettingKey,
  type AppSettingValue,
  projectScope,
  resolveAppSetting,
  type StoredAppSetting,
} from '@usagii/shared';
import { createContext, useContext } from 'solid-js';
import { AppCallError, type AppRpc } from './app-rpc';
import { createSyncedSignal } from './sync-signal';

/** One settings document. Reads are reactive. */
export interface AppSetting<K extends AppSettingKey> {
  /** The value in effect, app-wide or for one project. The defaults until it is loaded. */
  value(project?: string | null): AppSettingValue<K>;
  /** The fields a project set for itself; a field that is missing follows the app. */
  own(project: string): Partial<AppSettingValue<K>>;
  /** False until the engine answered. Keep controls disabled until then, or a click could be lost. */
  ready(): boolean;
  /** Code of the last failed load or save, cleared by the next one that works. */
  error(): string | null;
  /** Shows the change at once and takes it back if it can't be saved. Never rejects; resolves to success. */
  save(patch: Partial<AppSettingValue<K>>, project?: string | null): Promise<boolean>;
  /** Back to the defaults, or a project back to the app's value; `fields` limits it. */
  reset(options?: {
    readonly project?: string;
    readonly fields?: readonly (keyof AppSettingValue<K> & string)[];
  }): Promise<boolean>;
}

/**
 * @primitive AppSettings (UI side of `AppSettingsService`)
 * @invariants
 * - One shared copy per key: every page and the app itself see the same value, also when the engine changes it.
 * - Loads a key on first use, and again when the engine comes back or a load failed and the page opens again.
 * - Saves run in order; an answer from the engine never overwrites a newer unsaved change.
 * @consumers `useAppSetting()` in Settings pages, `AppShell`
 */
export interface AppSettings {
  setting<K extends AppSettingKey>(key: K): AppSetting<K>;
}

interface Entry {
  readonly api: AppSetting<AppSettingKey>;
  load(): void;
  readonly failed: () => boolean;
}

const EMPTY: StoredAppSetting = { value: {}, projects: {} };

function applyPatch(
  stored: StoredAppSetting,
  patch: Readonly<Record<string, unknown>>,
  project?: string | null,
): StoredAppSetting {
  if (!project) return { ...stored, value: { ...stored.value, ...patch } };
  const scope = projectScope(project, stored);
  return {
    ...stored,
    projects: { ...stored.projects, [scope]: { ...stored.projects[scope], ...patch } },
  };
}

export function createAppSettings(rpc: AppRpc): AppSettings {
  const entries = new Map<string, Entry>();

  const create = (key: AppSettingKey): Entry => {
    const [stored, setStored] = createSyncedSignal<StoredAppSetting>(EMPTY);
    const [ready, setReady] = createSyncedSignal(false);
    const [error, setError] = createSyncedSignal<string | null>(null);
    let saved = EMPTY;
    let pending = 0;
    let version = 0;
    let queue: Promise<unknown> = Promise.resolve();

    const accept = (next: StoredAppSetting): void => {
      saved = next;
      if (pending === 0) setStored(next);
    };
    const fail = (cause: unknown): void => {
      setError(cause instanceof AppCallError ? cause.code : 'failed');
    };
    const load = (): void => {
      const seq = ++version;
      void rpc.call('settings.get', { key }).then((next) => {
        if (seq !== version) return;
        accept(next);
        setReady(true);
        setError(null);
      }, fail);
    };
    const run = (work: () => Promise<StoredAppSetting>): Promise<boolean> => {
      version += 1;
      pending += 1;
      const step = queue.then(async () => {
        try {
          saved = await work();
          setError(null);
          return true;
        } catch (cause) {
          fail(cause);
          return false;
        } finally {
          pending -= 1;
          if (pending === 0) setStored(saved);
        }
      });
      queue = step;
      return step;
    };

    rpc.on('settings.changed', (event) => {
      if (event.key === key) {
        version += 1;
        accept({ value: event.value, projects: event.projects });
      }
    });

    return {
      load,
      failed: () => !ready() && error() !== null,
      api: {
        value: (project) => resolveAppSetting(key, stored(), project),
        own: (project) => (stored().projects[projectScope(project, stored())] ?? {}) as never,
        ready,
        error,
        save(patch, project) {
          setStored(applyPatch(stored(), patch, project));
          return run(() =>
            rpc.call('settings.patch', {
              key,
              patch: patch as Record<string, unknown>,
              ...(project ? { project } : {}),
            }),
          );
        },
        reset(options) {
          return run(() =>
            rpc.call('settings.reset', {
              key,
              ...(options?.project ? { project: options.project } : {}),
              ...(options?.fields ? { fields: [...options.fields] } : {}),
            }),
          );
        },
      },
    };
  };

  rpc.onReconnect(() => {
    for (const entry of entries.values()) entry.load();
  });

  return {
    setting(key) {
      let entry = entries.get(key);
      if (!entry) {
        entry = create(key);
        entries.set(key, entry);
        entry.load();
      } else if (entry.failed()) {
        entry.load();
      }
      return entry.api as never;
    },
  };
}

export const AppSettingsContext = createContext<AppSettings | null>(null);

/** One settings document, shared with the rest of the app. Call it in a component body. */
export function useAppSetting<K extends AppSettingKey>(key: K): AppSetting<K> {
  const settings = useContext(AppSettingsContext);
  if (!settings) throw new Error('useAppSetting: no AppSettingsContext above this component');
  return settings.setting(key);
}
