import type { Database } from 'bun:sqlite';
import { type ProjectSharing, SETTINGS_GROUPS, type SettingsGroup } from '@usagii/shared';
import { openProfileDb } from './open';
import { createSharedProjects, keyOf, type ProjectRow } from './shared-projects';
import { createSharedSessions, type SharedSessionsPlace } from './shared-sessions';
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

/** How long sessions may keep the profile from opening; the rest follows in pieces. */
const OPEN_MS = 1_500;
const PIECE_MS = 100;
/** The host gives a closing engine a few seconds in all. */
const CLOSE_MS = 2_000;
/** After a change, before the session goes to the shared database. */
const PUSH_AFTER_MS = 1_500;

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
  readonly sessions: SharedSessionsPlace;
}

/** Ids of the projects all profiles have, and of those whose sessions they have too. */
export interface SharedProjectIds {
  readonly projects: readonly string[];
  readonly withSessions: readonly string[];
}

export interface SharedSettingsStore {
  /** False when nothing is shared yet, because Default was never open since there are several profiles. */
  open(input: OpenSharedSettings): boolean;
  own(): SettingsGroup[];
  setOwn(input: { readonly group: SettingsGroup; readonly own: boolean }): SettingsGroup[];
  projects(): SharedProjectIds;
  setProject(input: {
    readonly projectId: string;
    readonly share: ProjectSharing;
    /** Names of the variables this profile set for it. */
    readonly envNames: readonly string[];
  }): SharedProjectIds;
  /** Brings some sessions of other profiles that had no time while opening. */
  pullSome(): { readonly arrived: number; readonly left: number };
  /** Which sessions belong to which project, by project id. */
  sessionHomes(): Record<string, string[]>;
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
 * - Single projects are shared too, through `createSharedProjects`, and their sessions through
 *   `createSharedSessions`: a session goes to the shared database soon after it changed, at the latest on `close`.
 * - Secrets, sign-ins, MCP servers, integrations, plugins, computer use, usage and project settings are never copied.
 * @consumers `sqlite-worker.ts` (`sharedOp`), `packages/engine/test/shared-settings.test.ts`
 */
export function createSharedSettingsStore(
  db: Database,
  now: () => number = Date.now,
): SharedSettingsStore & {
  mirror(part: Part): void;
  projectsChanged(): void;
  /** After every request: shares the sessions it changed, a little later. */
  noteChange(): void;
  /** Shares what is left. */
  close(): void;
} {
  let isOpen = false;
  let sessions: ReturnType<typeof createSharedSessions> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let changesSeen = 0;
  /** Could not be brought in; not tried again before the next start. */
  const stuck = new Set<string>();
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

  const changes = (): number =>
    db.query<{ n: number }, []>('SELECT total_changes() AS n').get()?.n ?? 0;
  const failed = (id: string, error: unknown): void =>
    console.warn(
      `[shared-sessions] ${id} not shared: ${error instanceof Error ? error.message : String(error)}`,
    );
  /** Works through sessions until the time is up; returns how many are left. */
  const each = (ids: readonly string[], until: number, work: (id: string) => void): number => {
    for (const [index, id] of ids.entries()) {
      if (index > 0 && Date.now() >= until) return ids.length - index;
      try {
        work(id);
      } catch (error) {
        failed(id, error);
      }
    }
    return 0;
  };
  const pushSome = (until: number): number =>
    each(sessions?.toPush() ?? [], until, (id) => sessions?.push(id));
  const pullSome = (until: number): { arrived: number; left: number } => {
    let arrived = 0;
    const { known, fresh } = sessions?.toPull() ?? { known: [], fresh: [] };
    const pull = (id: string): void => {
      stuck.add(id);
      if (!sessions?.pull(id)) return;
      stuck.delete(id);
      arrived += 1;
    };
    const waiting = (ids: readonly string[]) => ids.filter((id) => !stuck.has(id));
    // Someone could go on writing in an old copy, so these don't wait.
    each(waiting(known), Number.POSITIVE_INFINITY, pull);
    const left = each(waiting(fresh), until, pull);
    return { arrived, left };
  };
  const shareLater = (delay: number): void => {
    timer ??= setTimeout(() => {
      timer = undefined;
      try {
        const left = pushSome(Date.now() + PIECE_MS);
        changesSeen = changes();
        if (left > 0) shareLater(20);
      } catch (error) {
        failed('sessions', error);
      }
    }, delay);
  };
  const ids = (): SharedProjectIds => {
    const withSessions = sessions?.sharing() ?? new Set<string>();
    return {
      projects: projects.list(),
      withSessions: db
        .query<ProjectRow, []>('SELECT project_id, root_path, distro FROM main.project')
        .all()
        .filter((row) => withSessions.has(keyOf(row)))
        .map((row) => row.project_id),
    };
  };

  return {
    open({ path, how, mayFill, sessions: place }) {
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
          sessions = createSharedSessions(db, now, place);
          if (how === 'restart') sessions.clear();
          else {
            sessions.comeHome();
            // Before the projects: one whose last session leaves may leave as well.
            sessions.sendHome();
          }
          db.transaction(() => {
            if (how === 'restart') put('main', OWN_KEY, []);
            // The first time everything goes over, so a group that is separate here still has something to share.
            if (!isFilled || how === 'restart') copy('main', PARTS);
            else copy(how === 'give' ? 'main' : 'shared', sharedParts());
            if (how === 'restart') projects.clear();
            projects.sync();
            put('shared', FILLED_KEY, true);
          })();
          stuck.clear();
          pullSome(Date.now() + OPEN_MS);
          isOpen = true;
          shareLater(PUSH_AFTER_MS);
        }
      } finally {
        if (!isOpen) {
          sessions = undefined;
          db.run('DETACH DATABASE shared');
        }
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
    projects: () => (isOpen ? ids() : { projects: [], withSessions: [] }),
    setProject({ projectId, share, envNames }) {
      if (!isOpen) return { projects: [], withSessions: [] };
      const project = db
        .query<ProjectRow, [string]>(
          'SELECT project_id, root_path, distro FROM main.project WHERE project_id = ?1',
        )
        .get(projectId);
      if (project) {
        db.transaction(() => projects.set(projectId, share !== 'nothing', envNames))();
        sessions?.setSharing(keyOf(project), share === 'sessions');
        shareLater(0);
      }
      return ids();
    },
    pullSome: () => (isOpen ? pullSome(Date.now() + PIECE_MS) : { arrived: 0, left: 0 }),
    sessionHomes: () => (isOpen && sessions ? sessions.homes() : {}),
    noteChange() {
      if (isOpen && !timer && changes() !== changesSeen) shareLater(PUSH_AFTER_MS);
    },
    close() {
      clearTimeout(timer);
      timer = undefined;
      if (isOpen) pushSome(Date.now() + CLOSE_MS);
      isOpen = false;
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
