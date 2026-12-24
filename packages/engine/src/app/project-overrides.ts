import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, posix } from 'node:path';
import {
  type ContextSettings,
  PROJECT_ENV_MAX,
  type ProjectOverrides,
  type ProjectRecord,
  projectContextSettings,
  projectEnvNameProblem,
} from '@usagii/shared';
import { classifyPath, toWslUnc } from '../wsl/paths';
import { AppError } from './router';
import type { EngineSecretStore } from './secrets';
import type { AppSettingsService } from './settings';

/** One spelling per folder: Windows ignores case and which slash is used. */
export const folderKey = (path: string): string =>
  /^[a-z]:|^\\\\/i.test(path)
    ? path.replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase()
    : path.replace(/\/+$/, '');

/** The path this process can open: a Linux folder inside WSL is reached through its share. */
export function projectFolder(rootPath: string, distro?: string | null): string {
  return distro && classifyPath(rootPath).kind === 'posix' ? toWslUnc(distro, rootPath) : rootPath;
}

/** The repository's main folder when `root` is a linked Git worktree, else `null`. */
export function mainCheckoutOf(root: string): string | null {
  try {
    const link = join(root, '.git');
    if (!statSync(link).isFile()) return null;
    const raw = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(link, 'utf8'))?.[1];
    if (!raw) return null;
    const target = /^(?:[a-z]:[\\/]|\\\\|\/)/i.test(raw) ? raw : join(root, raw);
    const main = /^(.+?)[\\/]\.git[\\/]worktrees[\\/][^\\/]+$/.exec(target)?.[1];
    return main ?? null;
  } catch {
    return null;
  }
}

export interface ProjectOverridesDeps {
  readonly settings: Pick<AppSettingsService, 'get' | 'stored'>;
  readonly secrets: Pick<EngineSecretStore, 'get' | 'set' | 'delete'>;
  /** Projects in the sidebar. */
  readonly projects: () => Promise<readonly ProjectRecord[]>;
}

/**
 * @primitive ProjectOverridesService
 * @invariants
 * - Answers "what does this folder's project change for itself" for chats, checks, terminals and the browser. A folder
 *   that is not a project itself but a Git worktree of one uses that project's settings.
 * - Never throws for a reader: settings that can't be read mean "follow the app", variables that can't be read mean
 *   none, so a chat still starts.
 * - Environment variables are one encrypted entry per project in `EngineSecretStore`. Only their names are ever sent
 *   to the UI; names that would redirect sign-ins, keys or program lookup are refused.
 * @consumers `DurableChatService`, `main.ts` (terminals, inline shell, browser rules), `registerProjectFeature`,
 *   `registerNotificationsFeature`, `packages/engine/test/app-project.test.ts`
 */
export class ProjectOverridesService {
  /** Folder -> the project it belongs to. Cleared when projects or settings change. */
  private readonly owners = new Map<string, Promise<string>>();

  constructor(private readonly deps: ProjectOverridesDeps) {}

  /** The project root whose settings apply in `root`. */
  owner(root: string): Promise<string> {
    const key = folderKey(root);
    const known = this.owners.get(key);
    if (known) return known;
    const found = this.findOwner(root).catch(() => root);
    this.owners.set(key, found);
    // Projects are added and removed while the app runs.
    setTimeout(() => this.owners.delete(key), 5_000).unref?.();
    return found;
  }

  private async findOwner(root: string): Promise<string> {
    const projects = await this.deps.projects();
    const find = (path: string): string | undefined => {
      const want = folderKey(path);
      return projects.find(
        (project) =>
          folderKey(project.rootPath) === want ||
          folderKey(projectFolder(project.rootPath, project.distro)) === want,
      )?.rootPath;
    };
    const own = find(root);
    if (own) return own;
    const main = mainCheckoutOf(root);
    if (!main) return root;
    // Inside WSL the link names a Linux path; the project may be stored with its share path.
    const place = classifyPath(root);
    return (
      find(main) ??
      (place.kind === 'wsl' ? find(toWslUnc(place.distro, posix.normalize(main))) : undefined) ??
      main
    );
  }

  async get(root: string | null | undefined): Promise<ProjectOverrides | null> {
    if (!root) return null;
    try {
      return await this.deps.settings.get('project', await this.owner(root));
    } catch {
      return null;
    }
  }

  async contextSettings(
    app: ContextSettings,
    root: string | null | undefined,
  ): Promise<ContextSettings> {
    const own = await this.get(root);
    return own ? projectContextSettings(app, own) : app;
  }

  /** The project's environment variables, for a program that is about to start in `root`. */
  async env(root: string | null | undefined): Promise<Readonly<Record<string, string>>> {
    if (!root) return {};
    try {
      return await this.readEnv(await this.owner(root));
    } catch (error) {
      console.error(
        `usagii-engine: project variables unavailable: ${error instanceof Error ? error.message : String(error)}`,
      );
      return {};
    }
  }

  async envNames(project: string): Promise<string[]> {
    return Object.keys(await this.readEnv(project));
  }

  async setEnv(
    project: string,
    change: { readonly from?: string; readonly name: string; readonly value?: string },
  ): Promise<string[]> {
    const current = await this.readEnv(project);
    const same = (a: string, b: string) => a.toUpperCase() === b.toUpperCase();
    if (projectEnvNameProblem(change.name)) throw new AppError('invalid_name');
    const value = change.value ?? (change.from === undefined ? undefined : current[change.from]);
    if (value === undefined) throw new AppError('missing_value');
    if (
      Object.keys(current).some((name) => same(name, change.name) && name !== change.from) &&
      change.from !== undefined
    ) {
      throw new AppError('name_taken');
    }
    const next: Record<string, string> = {};
    let placed = false;
    for (const [name, old] of Object.entries(current)) {
      if (name === change.from || same(name, change.name)) {
        if (!placed) next[change.name] = value;
        placed = true;
      } else {
        next[name] = old;
      }
    }
    if (!placed) next[change.name] = value;
    return await this.writeEnv(project, next);
  }

  async removeEnv(project: string, name: string): Promise<string[]> {
    const { [name]: _removed, ...rest } = await this.readEnv(project);
    return await this.writeEnv(project, rest);
  }

  private secretId(project: string): string {
    const digest = createHash('sha256').update(folderKey(project)).digest('hex').slice(0, 32);
    return `project:${digest}:env`;
  }

  private async readEnv(project: string): Promise<Record<string, string>> {
    const raw = await this.deps.secrets.get(this.secretId(project));
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] =>
          typeof entry[1] === 'string' && projectEnvNameProblem(entry[0]) === null,
      ),
    );
  }

  private async writeEnv(project: string, env: Record<string, string>): Promise<string[]> {
    const names = Object.keys(env);
    if (names.length > PROJECT_ENV_MAX) throw new AppError('too_many');
    const id = this.secretId(project);
    if (names.length === 0) await this.deps.secrets.delete(id);
    else await this.deps.secrets.set(id, JSON.stringify(env));
    return names;
  }
}

/** Whether `path` is a folder this process can open. */
export const isFolder = (path: string): boolean => existsSync(path) && statSync(path).isDirectory();
