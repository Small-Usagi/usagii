import type { Database } from 'bun:sqlite';
import { mainCheckoutOf, projectFolder } from '../app/project-overrides';

export interface ProjectRow {
  readonly project_id: string;
  readonly root_path: string;
  readonly distro: string | null;
}

/** Projects of the open profile that came from another one, so they can go again when they are no longer shared. */
const TAKEN_KEY = 'profile.takenProjects';
/** Shared projects the user removed from the open profile's sidebar. */
const HIDDEN_KEY = 'profile.hiddenProjects';
/** In the shared database, scoped to a project: names of the variables some profile has set for it. */
const ENV_KEY = 'profile.projectEnvNames';

/** One spelling per folder: Windows ignores case and which slash is used. */
const pathKey = (path: string): string =>
  /^[a-z]:|^[\\/]{2}/i.test(path)
    ? path.replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase()
    : path.replace(/\/+$/, '');
export const keyOf = ({ root_path, distro }: Pick<ProjectRow, 'root_path' | 'distro'>): string =>
  `${distro ?? ''}|${pathKey(root_path)}`;

const names = (json: string | undefined): string[] => {
  try {
    const saved: unknown = JSON.parse(json ?? '[]');
    return Array.isArray(saved) ? saved.filter((item) => typeof item === 'string') : [];
  } catch {
    return [];
  }
};

/**
 * @primitive SharedProjects
 * @invariants
 * - A shared project is a row of the shared database's `project` table. Every profile has its own row as well, so
 *   nothing that reads projects knows about sharing. Only name and folder are shared here (sessions: `createSharedSessions`);
 *   settings and the values of variables stay in each profile; the names of variables are shared, to show which are missing.
 * - `sync` runs when a profile opens. It adds shared projects the profile lacks, except ones removed from it, and takes
 *   away a project that came from another profile once it is no longer shared, but never one with chats.
 * - Projects are matched by folder, not by id.
 * - Needs the shared database attached as `shared`.
 * @consumers `createSharedSettingsStore`, `packages/engine/test/shared-projects.test.ts`
 */
export function createSharedProjects(db: Database, now: () => number) {
  const rows = (schema: 'main' | 'shared'): ProjectRow[] =>
    db.query<ProjectRow, []>(`SELECT project_id, root_path, distro FROM ${schema}.project`).all();
  const read = (schema: 'main' | 'shared', key: string, scope = ''): string[] =>
    names(
      db
        .query<{ json: string }, [string, string]>(
          `SELECT json FROM ${schema}.app_setting WHERE key = ?1 AND scope = ?2`,
        )
        .get(key, scope)?.json,
    );
  const write = (
    schema: 'main' | 'shared',
    key: string,
    value: readonly string[],
    scope = '',
  ): void => {
    if (value.length === 0) {
      db.query(`DELETE FROM ${schema}.app_setting WHERE key = ?1 AND scope = ?2`).run(key, scope);
      return;
    }
    db.query(
      `INSERT OR REPLACE INTO ${schema}.app_setting (key, scope, json, updated_at) VALUES (?1, ?2, ?3, ?4)`,
    ).run(key, scope, JSON.stringify(value), now());
  };
  const copy = (from: 'main' | 'shared', projectId: string): void => {
    const to = from === 'main' ? 'shared' : 'main';
    db.query(
      `INSERT OR IGNORE INTO ${to}.project SELECT * FROM ${from}.project WHERE project_id = ?1`,
    ).run(projectId);
  };
  /** Chats in the folder itself or in a Git worktree of it. */
  const hasChats = (project: ProjectRow): boolean => {
    const target = keyOf(project);
    const folder = pathKey(project.root_path);
    const beside = `${folder.replace(/[\\/][^\\/]*$/, '')}${folder.includes('\\') ? '\\' : '/'}usagii-worktree-`;
    return db
      .query<{ root_path: string; distro: string | null }, []>(
        'SELECT DISTINCT root_path, distro FROM main.thread_worktree',
      )
      .all()
      .some((row) => {
        if (keyOf(row) === target) return true;
        if (row.distro !== project.distro) return false;
        const main = mainCheckoutOf(projectFolder(row.root_path, row.distro));
        if (main !== null) {
          return (
            keyOf({ root_path: main, distro: row.distro }) === target ||
            keyOf({ root_path: projectFolder(main, row.distro), distro: row.distro }) === target
          );
        }
        return pathKey(row.root_path).startsWith(beside);
      });
  };

  const settle = (): void => {
    const mine = new Set(rows('main').map(keyOf));
    write(
      'main',
      HIDDEN_KEY,
      rows('shared')
        .map(keyOf)
        .filter((key) => !mine.has(key)),
    );
    write(
      'main',
      TAKEN_KEY,
      read('main', TAKEN_KEY).filter((key) => mine.has(key)),
    );
  };

  const findShared = (rootPath: string): string | undefined => {
    const normalized = pathKey(rootPath);
    const project = rows('main').find((row) => pathKey(row.root_path) === normalized);
    if (!project) return undefined;
    const key = keyOf(project);
    return rows('shared').some((row) => keyOf(row) === key) ? key : undefined;
  };

  return {
    /** Nothing is shared any more; every profile keeps the projects it has. */
    clear(): void {
      db.run('DELETE FROM shared.project');
      db.query('DELETE FROM shared.app_setting WHERE key = ?1').run(ENV_KEY);
      write('main', TAKEN_KEY, []);
      write('main', HIDDEN_KEY, []);
    },
    sync(): void {
      const mine = rows('main');
      const have = new Set(mine.map(keyOf));
      const shared = rows('shared');
      const sharedKeys = new Set(shared.map(keyOf));
      const hidden = new Set(read('main', HIDDEN_KEY));
      const taken = new Set(read('main', TAKEN_KEY));
      for (const project of mine) {
        const key = keyOf(project);
        if (!taken.has(key) || sharedKeys.has(key)) continue;
        if (!hasChats(project)) {
          db.query('DELETE FROM main.project WHERE project_id = ?1').run(project.project_id);
        }
        taken.delete(key);
      }
      for (const project of shared) {
        const key = keyOf(project);
        if (have.has(key) || hidden.has(key)) continue;
        copy('shared', project.project_id);
        taken.add(key);
      }
      write('main', TAKEN_KEY, [...taken]);
      settle();
    },
    /** After a project was added to or removed from the open profile. */
    settle,
    /** Ids of the shared projects, in this profile's spelling where it has them. */
    list(): string[] {
      const shared = rows('shared');
      const keys = new Set(shared.map(keyOf));
      const mine = rows('main').filter((row) => keys.has(keyOf(row)));
      return [...new Set([...mine, ...shared].map((row) => row.project_id))];
    },
    /** Making a project private keeps it in this profile, and in the one it came from. */
    set(projectId: string, isShared: boolean, envNames: readonly string[]): void {
      const project = rows('main').find((row) => row.project_id === projectId);
      if (!project) return;
      const key = keyOf(project);
      const others = rows('shared').filter((row) => keyOf(row) === key);
      if (isShared) {
        if (others.length > 0) return;
        copy('main', projectId);
        write('shared', ENV_KEY, envNames, key);
        return;
      }
      for (const row of others) {
        db.query('DELETE FROM shared.project WHERE project_id = ?1').run(row.project_id);
      }
      write('shared', ENV_KEY, [], key);
      write(
        'main',
        TAKEN_KEY,
        read('main', TAKEN_KEY).filter((other) => other !== key),
      );
    },
    /** Names of the variables other profiles set for this project; empty when it is not shared. */
    envNames(rootPath: string): string[] {
      const key = findShared(rootPath);
      return key === undefined ? [] : read('shared', ENV_KEY, key);
    },
    changeEnvNames(rootPath: string, add: readonly string[], remove: readonly string[]): void {
      const key = findShared(rootPath);
      if (key === undefined) return;
      const gone = new Set([...add, ...remove].map((name) => name.toUpperCase()));
      const kept = read('shared', ENV_KEY, key).filter((name) => !gone.has(name.toUpperCase()));
      write('shared', ENV_KEY, [...kept, ...add], key);
    },
  };
}
