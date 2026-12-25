import type { Database } from 'bun:sqlite';
import { SETTINGS_GROUPS, type SettingsGroup } from '@usagii/shared';
import { openProfileDb } from './open';
import { createSharedProjects } from './shared-projects';
import { AUTO_TITLES_META_KEY } from './thread-ops-store';
import type { WorkerRequest } from './worker-client';

/** `computer` is about this installation, so it is the same in every profile without a choice. */
type Part = SettingsGroup | 'computer';

interface Rows {
  readonly table: string;
  readonly where?: string;
}

/** Only the app-wide row: what a project set for itself stays with the profile that has the project. */
const appSetting = (key: string): Rows => ({
  table: 'app_setting',
  where: `key = '${key}' AND scope = ''`,
});

const ROWS: Readonly<Record<Part, readonly Rows[]>> = {
  general: [
    { table: 'appearance_settings' },
    { table: 'theme_snapshots' },
    { table: 'profile_meta', where: `meta_key = '${AUTO_TITLES_META_KEY}'` },
  ],
  notifications: [appSetting('notifications')],
  keybindings: [{ table: 'hotkey_settings' }],
  browser: [appSetting('browser')],
  context: [{ table: 'context_settings' }],
  agents: [appSetting('agents')],
  subagents: [{ table: 'subagent_settings' }, { table: 'subagent_profiles' }],
  skills: [appSetting('skills')],
  computer: [appSetting('updates'), appSetting('backup')],
};
const PARTS = Object.keys(ROWS) as Part[];

/** Row of the profile's own database with the groups that are only for this profile. */
const OWN_KEY = 'profile.onlyHere';
/** Row of the shared database that says it was filled. */
const FILLED_KEY = 'profile.sharedFilled';

/** The settings a finished request may have changed. */
export function changedPart(request: WorkerRequest): Part | undefined {
  switch (request.op) {
    case 'updateSettings':
    case 'putTheme':
    case 'deleteTheme':
      return 'general';
    case 'threadOp':
      return request.method === 'setAutoTitles' ? 'general' : undefined;
    case 'contextOp':
      return request.method === 'updateContextSettings' ? 'context' : undefined;
    case 'hotkeySettingsOp':
      return request.method === 'saveSettings' ? 'keybindings' : undefined;
    case 'subagentOp':
      return ['saveSettings', 'upsertProfile', 'deleteProfile'].includes(request.method)
        ? 'subagents'
        : undefined;
    case 'appOp': {
      if (request.method !== 'putSetting') return undefined;
      const { key, scope } = request.input as { readonly key: string; readonly scope: string };
      if (scope !== '') return undefined;
      return PARTS.find((part) => ROWS[part].some(({ where }) => where === appSetting(key).where));
    }
    default:
      return undefined;
  }
}

export interface OpenSharedSettings {
  readonly path: string;
  /**
   * `take` replaces the profile's settings with the shared ones. `give` does the opposite, after a backup was restored.
   * `restart` is `give` for the first other profile: whatever was shared or separate before no longer counts.
   */
  readonly how: 'take' | 'give' | 'restart';
  /** Only Default may fill a shared database that is still empty. */
  readonly mayFill: boolean;
}

export interface SharedSettingsStore {
  /** False when nothing is shared yet, because Default was never open since there are several profiles. */
  open(input: OpenSharedSettings): boolean;
  own(): SettingsGroup[];
  setOwn(input: { readonly group: SettingsGroup; readonly own: boolean }): SettingsGroup[];
  /** Ids of the projects all profiles have. */
  projects(): string[];
  setProject(input: {
    readonly projectId: string;
    readonly shared: boolean;
    /** Names of the variables this profile set for it. */
    readonly envNames: readonly string[];
  }): string[];
  /** Names of the variables other profiles set for a shared project. */
  envNames(input: { readonly rootPath: string }): string[];
  changeEnvNames(input: {
    readonly rootPath: string;
    readonly add: readonly string[];
    readonly remove: readonly string[];
  }): void;
}

/**
 * @primitive SharedSettingsStore
 * @invariants
 * - Every profile keeps a whole copy of its settings in its own database, so everything that reads, writes or backs
 *   them up knows nothing about sharing. The shared database has the same schema and holds only settings.
 * - Opening copies the shared settings into the profile; every later change of a shared group is copied back at once
 *   (`mirror`). Only one profile is open at a time, so the two can't disagree.
 * - A group in `own` is copied in neither direction. Making it the profile's own changes nothing; giving that up brings
 *   the shared values back.
 * - A copy that fails never fails the save it belongs to.
 * - Single projects are shared too, through `createSharedProjects`.
 * - Secrets, sign-ins, MCP servers, integrations, plugins, computer use, usage and project settings are never copied.
 * @consumers `sqlite-worker.ts` (`sharedOp`), `packages/engine/test/shared-settings.test.ts`
 */
export function createSharedSettingsStore(
  db: Database,
  now: () => number = Date.now,
): SharedSettingsStore & { mirror(part: Part): void; projectsChanged(): void } {
  let isOpen = false;
  const projects = createSharedProjects(db, now);

  const own = (): SettingsGroup[] => {
    const row = db
      .query<{ json: string }, [string]>(
        "SELECT json FROM main.app_setting WHERE key = ?1 AND scope = ''",
      )
      .get(OWN_KEY);
    try {
      const saved: unknown = JSON.parse(row?.json ?? '[]');
      return Array.isArray(saved) ? SETTINGS_GROUPS.filter((group) => saved.includes(group)) : [];
    } catch {
      return [];
    }
  };
  const put = (schema: 'main' | 'shared', key: string, value: unknown): void => {
    db.query(
      `INSERT OR REPLACE INTO ${schema}.app_setting (key, scope, json, updated_at) VALUES (?1, '', ?2, ?3)`,
    ).run(key, JSON.stringify(value), now());
  };
  const copy = (from: 'main' | 'shared', parts: readonly Part[]): void => {
    const to = from === 'main' ? 'shared' : 'main';
    for (const { table, where = '1' } of parts.flatMap((part) => ROWS[part])) {
      db.run(`DELETE FROM ${to}.${table} WHERE ${where}`);
      db.run(`INSERT INTO ${to}.${table} SELECT * FROM ${from}.${table} WHERE ${where}`);
    }
  };
  const sharedParts = (): Part[] => {
    const mine: readonly Part[] = own();
    return PARTS.filter((part) => !mine.includes(part));
  };

  return {
    open({ path, how, mayFill }) {
      if (!isOpen) {
        // Brings its schema up to date first: the rows are copied column by column.
        openProfileDb(path).db.close();
        db.query('ATTACH DATABASE ?1 AS shared').run(path);
      }
      isOpen = false;
      try {
        const isFilled =
          db.query('SELECT 1 FROM shared.app_setting WHERE key = ?1').get(FILLED_KEY) !== null;
        if (isFilled || mayFill) {
          db.transaction(() => {
            if (how === 'restart') put('main', OWN_KEY, []);
            // The first time everything goes over, so a group that is separate here still has something to share.
            if (!isFilled || how === 'restart') copy('main', PARTS);
            else copy(how === 'give' ? 'main' : 'shared', sharedParts());
            if (how === 'restart') projects.clear();
            projects.sync();
            put('shared', FILLED_KEY, true);
          })();
          isOpen = true;
        }
      } finally {
        if (!isOpen) db.run('DETACH DATABASE shared');
      }
      return isOpen;
    },
    own,
    setOwn({ group, own: isOwn }) {
      if (!isOpen) return own();
      db.transaction(() => {
        const others = own().filter((other) => other !== group);
        put('main', OWN_KEY, isOwn ? [...others, group] : others);
        if (!isOwn) copy('shared', [group]);
      })();
      return own();
    },
    projects: () => (isOpen ? projects.list() : []),
    setProject({ projectId, shared, envNames }) {
      if (!isOpen) return [];
      db.transaction(() => projects.set(projectId, shared, envNames))();
      return projects.list();
    },
    envNames: ({ rootPath }) => (isOpen ? projects.envNames(rootPath) : []),
    changeEnvNames({ rootPath, add, remove }) {
      if (isOpen) db.transaction(() => projects.changeEnvNames(rootPath, add, remove))();
    },
    projectsChanged() {
      if (!isOpen) return;
      try {
        db.transaction(projects.settle)();
      } catch (error) {
        console.warn(
          `[shared-projects] change not noted: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    },
    mirror(part) {
      if (!isOpen) return;
      try {
        if (sharedParts().includes(part)) db.transaction(() => copy('main', [part]))();
      } catch (error) {
        console.warn(
          `[shared-settings] ${part} not shared: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    },
  };
}
