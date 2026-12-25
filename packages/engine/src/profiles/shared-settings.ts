import type { AppSettingKey, SettingsGroup } from '@usagii/shared';
import type { AppSettingsService } from '../app/settings';
import type { OpenSharedSettings } from '../db/shared-settings';
import type { SqliteWorkerClient } from '../db/worker-client';

export interface SharedSettingsDeps {
  readonly worker: Pick<SqliteWorkerClient, 'sharedOp'>;
  readonly path: string;
  readonly isDefault: boolean;
}

/**
 * @primitive SharedSettings
 * @invariants
 * - Which settings groups the open profile keeps to itself, and which projects all profiles have. `own` is `undefined` while nothing is shared: with one
 *   profile, or when the shared database can't be used. The profile then goes on with its own copy.
 * - Opened before anything reads a setting.
 * @consumers `main.ts`, `attachProfiles`, `packages/engine/test/shared-settings.test.ts`
 */
export class SharedSettings {
  private groups: readonly SettingsGroup[] | undefined;
  private shared: readonly string[] = [];

  constructor(private readonly deps: SharedSettingsDeps) {}

  get own(): readonly SettingsGroup[] | undefined {
    return this.groups;
  }

  /** Ids of the projects all profiles have; `undefined` together with `own`. */
  get projects(): readonly string[] | undefined {
    return this.groups && this.shared;
  }

  /** Never throws: settings that can't be shared must not keep a profile from opening. */
  async open(how: OpenSharedSettings['how']): Promise<void> {
    const { worker, path, isDefault } = this.deps;
    try {
      const input: OpenSharedSettings = { path, how, mayFill: isDefault };
      const isOpen = await worker.sharedOp<boolean>('open', input);
      this.groups = isOpen ? await worker.sharedOp<SettingsGroup[]>('own') : undefined;
      this.shared = isOpen ? await worker.sharedOp<string[]>('projects') : [];
    } catch (error) {
      this.groups = undefined;
      console.error(
        `usagii-engine: settings are not shared: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async setOwn(group: SettingsGroup, own: boolean): Promise<void> {
    if (!this.groups) return;
    this.groups = await this.deps.worker.sharedOp<SettingsGroup[]>('setOwn', { group, own });
  }

  async setProject(projectId: string, shared: boolean, envNames: readonly string[]): Promise<void> {
    if (!this.groups) return;
    this.shared = await this.deps.worker.sharedOp<string[]>('setProject', {
      projectId,
      shared,
      envNames,
    });
  }

  /** Variables another profile set for a shared project and this one did not. */
  async missingEnv(rootPath: string, have: readonly string[]): Promise<string[]> {
    if (!this.groups) return [];
    const mine = new Set(have.map((name) => name.toUpperCase()));
    const all = await this.deps.worker.sharedOp<string[]>('envNames', { rootPath });
    return all.filter((name) => !mine.has(name.toUpperCase()));
  }

  async noteEnv(
    rootPath: string,
    change: { readonly add?: string; readonly remove?: string | undefined },
  ): Promise<void> {
    if (!this.groups) return;
    await this.deps.worker.sharedOp('changeEnvNames', {
      rootPath,
      add: change.add === undefined ? [] : [change.add],
      remove: change.remove === undefined ? [] : [change.remove],
    });
  }
}

const APP_SETTING_GROUPS: Partial<Record<SettingsGroup, AppSettingKey>> = {
  notifications: 'notifications',
  browser: 'browser',
  agents: 'agents',
  skills: 'skills',
};

/** After the shared values came back: what the running engine still remembers of a group. */
export async function reloadSettingsGroup(
  group: SettingsGroup,
  deps: {
    readonly settings: Pick<AppSettingsService, 'reload'>;
    readonly subagents: {
      getSettings(): Promise<{ readonly settings: { readonly maxConcurrency: number } }>;
      configureConcurrency(input: { readonly maxConcurrency: number }): void;
    };
  },
): Promise<void> {
  const key = APP_SETTING_GROUPS[group];
  if (key) await deps.settings.reload(key);
  if (group === 'subagents') {
    deps.subagents.configureConcurrency((await deps.subagents.getSettings()).settings);
  }
}
