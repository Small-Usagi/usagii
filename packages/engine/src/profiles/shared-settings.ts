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
 * - Which settings groups the open profile keeps to itself. `own` is `undefined` while nothing is shared: with one
 *   profile, or when the shared database can't be used. The profile then goes on with its own copy.
 * - Opened before anything reads a setting.
 * @consumers `main.ts`, `attachProfiles`, `packages/engine/test/shared-settings.test.ts`
 */
export class SharedSettings {
  private groups: readonly SettingsGroup[] | undefined;

  constructor(private readonly deps: SharedSettingsDeps) {}

  get own(): readonly SettingsGroup[] | undefined {
    return this.groups;
  }

  /** Never throws: settings that can't be shared must not keep a profile from opening. */
  async open(how: OpenSharedSettings['how']): Promise<void> {
    const { worker, path, isDefault } = this.deps;
    try {
      const input: OpenSharedSettings = { path, how, mayFill: isDefault };
      const isOpen = await worker.sharedOp<boolean>('open', input);
      this.groups = isOpen ? await worker.sharedOp<SettingsGroup[]>('own') : undefined;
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
