import {
  APP_SETTINGS,
  type AppSettingKey,
  type AppSettingValue,
  appSettingDef,
  resolveAppSetting,
  type StoredAppSetting,
} from '@usagii/shared';
import { AppError, type AppRouter } from './router';

/** The part of the SQLite worker the settings and secrets use (`AppStore` methods through `appOp`). */
export interface AppStoreWorker {
  appOp<T>(method: string, input?: unknown): Promise<T>;
}

type Listener = (project: string | null) => void;

const EMPTY: StoredAppSetting = { value: {}, projects: {} };

function fields(raw: unknown): Record<string, unknown> {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

/**
 * @primitive AppSettingsService
 * @invariants
 * - Only keys from `APP_SETTINGS`. What is stored is the difference: fields the user set app-wide, and fields a
 *   project set for itself. Everything else follows the defaults, so a changed default reaches existing users.
 * - A write is refused unless the resulting document parses; a project may only set `projectFields`.
 * - Projects are keyed by their root path, compared without case and with `\` on Windows.
 * - Every change is announced as `settings.changed` and to in-process listeners.
 * - Preferences only, never secrets.
 * @consumers `packages/engine/src/app/features.ts` features, `settings.get` / `settings.patch` / `settings.reset`
 */
export class AppSettingsService {
  private readonly cache = new Map<string, Promise<StoredAppSetting>>();
  private readonly listeners = new Map<string, Set<Listener>>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly worker: AppStoreWorker,
    private readonly router: AppRouter,
  ) {
    router.handle('settings.get', ({ key }) => this.stored(this.key(key)));
    router.handle('settings.patch', ({ key, patch, project }) =>
      this.patch(this.key(key), patch as never, project),
    );
    router.handle('settings.reset', ({ key, project, fields: names }) =>
      this.reset(this.key(key), project, names),
    );
  }

  private key(raw: string): AppSettingKey {
    if (!Object.hasOwn(APP_SETTINGS, raw)) throw new AppError('unknown_setting');
    return raw as AppSettingKey;
  }

  /** What is stored for `key`, without defaults filled in. */
  stored(key: AppSettingKey): Promise<StoredAppSetting> {
    const hit = this.cache.get(key);
    if (hit) return hit;
    const loading = this.worker
      .appOp<{ scope: string; json: string }[]>('listSetting', { key })
      .then((rows) => {
        const projects: Record<string, Record<string, unknown>> = {};
        let value: Record<string, unknown> = {};
        for (const row of rows) {
          let parsed: unknown;
          try {
            parsed = JSON.parse(row.json);
          } catch {
            console.warn(`app_setting ${key} has an unreadable row; ignoring it`);
            continue;
          }
          if (row.scope === '') value = fields(parsed);
          else projects[row.scope] = fields(parsed);
        }
        return { value, projects };
      });
    this.cache.set(key, loading);
    loading.catch(() => this.cache.delete(key));
    return loading;
  }

  /** The value in effect, app-wide or for one project. */
  async get<K extends AppSettingKey>(key: K, project?: string | null): Promise<AppSettingValue<K>> {
    const stored = await this.stored(key);
    return resolveAppSetting(key, stored, project ? projectScope(project, stored) : null);
  }

  patch<K extends AppSettingKey>(
    key: K,
    patch: Partial<AppSettingValue<K>>,
    project?: string | null,
  ): Promise<StoredAppSetting> {
    return this.write(key, project, (stored, scope) => {
      const def = appSettingDef(key);
      const rawOwn = scope ? (stored.projects[scope] ?? {}) : stored.value;
      const patchRecord = patch as Record<string, unknown>;
      if (scope) {
        if (Object.keys(patchRecord).some((field) => !def.projectFields.includes(field))) {
          throw new AppError('not_a_project_setting');
        }
      }
      const base = scope ? resolveAppSetting(key, stored) : def.defaults;
      // Drop any legacy or invalid stored fields that aren't part of this patch so one stale key never bricks writes.
      const own: Record<string, unknown> = {};
      for (const [field, value] of Object.entries(rawOwn)) {
        if (field in patchRecord) continue;
        if (def.schema.safeParse({ ...(base as object), [field]: value }).success) {
          own[field] = value;
        }
      }
      const next = { ...own, ...patchRecord };
      const whole = def.schema.safeParse({ ...(base as object), ...next });
      if (!whole.success) throw new AppError('invalid_setting');
      const clean = whole.data as Record<string, unknown>;
      return Object.fromEntries(Object.keys(next).map((field) => [field, clean[field]]));
    });
  }

  reset(
    key: AppSettingKey,
    project?: string | null,
    names?: readonly string[],
  ): Promise<StoredAppSetting> {
    return this.write(key, project, (stored, scope) => {
      if (!names) return {};
      const own = scope ? (stored.projects[scope] ?? {}) : stored.value;
      return Object.fromEntries(Object.entries(own).filter(([field]) => !names.includes(field)));
    });
  }

  /** Reads a document again after the database changed underneath, and tells everyone. */
  reload(key: AppSettingKey): Promise<void> {
    const run = this.queue.then(async () => {
      this.cache.delete(key);
      const { value, projects } = await this.stored(key);
      this.router.emit('settings.changed', { key, value, projects });
      for (const listener of this.listeners.get(key) ?? []) listener(null);
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Back to the defaults everywhere, projects included. Used by "Reset all settings". */
  async resetAll(): Promise<void> {
    for (const key of Object.keys(APP_SETTINGS) as AppSettingKey[]) {
      const stored = await this.stored(key);
      for (const project of Object.keys(stored.projects)) await this.reset(key, project);
      if (Object.keys(stored.value).length > 0) await this.reset(key);
    }
  }

  onChange(key: AppSettingKey, listener: Listener): () => void {
    const set = this.listeners.get(key) ?? new Set<Listener>();
    this.listeners.set(key, set);
    set.add(listener);
    return () => set.delete(listener);
  }

  /** Writes run one after another, so two quick changes to one document never lose each other. */
  private write(
    key: AppSettingKey,
    project: string | null | undefined,
    change: (stored: StoredAppSetting, scope: string) => Record<string, unknown>,
  ): Promise<StoredAppSetting> {
    const run = this.queue.then(async () => {
      const stored = await this.stored(key);
      const scope = project ? projectScope(project, stored) : '';
      const own = change(stored, scope);
      const empty = Object.keys(own).length === 0;
      await this.worker.appOp('putSetting', {
        key,
        scope,
        json: empty ? null : JSON.stringify(own),
      });
      const projects = { ...stored.projects };
      if (scope) {
        if (empty) delete projects[scope];
        else projects[scope] = own;
      }
      const next: StoredAppSetting = { value: scope ? stored.value : own, projects };
      this.cache.set(key, Promise.resolve(next));
      this.router.emit('settings.changed', { key, value: next.value, projects });
      for (const listener of this.listeners.get(key) ?? []) listener(scope || null);
      return next;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }
}

/** The stored spelling of a project root, so `C:\Repo` and `c:/repo/` are one project. */
export function projectScope(root: string, stored: StoredAppSetting = EMPTY): string {
  const norm = (path: string) => {
    const flat = path.replaceAll('/', '\\').replace(/\\+$/, '');
    return /^[a-z]:|^\\\\/i.test(path) ? flat.toLowerCase() : path.replace(/\/+$/, '');
  };
  const wanted = norm(root);
  return Object.keys(stored.projects).find((known) => norm(known) === wanted) ?? root;
}
