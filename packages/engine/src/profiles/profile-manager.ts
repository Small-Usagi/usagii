import { randomUUID } from 'node:crypto';
import { existsSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  DEFAULT_PROFILE_ID,
  isValidProfileId,
  type Profile,
  type ProfileSwitchedAgentEvent,
  profileIdSchema,
  type ResolvedSetting,
  type ResourceScope,
  type SettingValue,
  settingValueSchema,
} from '@usagii/shared';
import { buildHarnessKey, type HarnessPool } from '../context/harness-pool';
import { EventStoreRouter } from '../db/event-store-router';
import { GlobalStore, type ScopedProjectRow, type ScopedThreadRow } from '../db/global-store';
import { ProfileStore } from '../db/profile-store';
import { MachineStore } from './machine-store';

/**
 * @primitive ProfileManager
 * @invariants
 * - Coordinates the 3-tier storage hierarchy:
 *   - Tier 0 (`MachineStore`): `<dataRoot>/machine.json` + `<dataRoot>/tools/` (shared across all profiles).
 *   - Tier 1 (`GlobalStore`): `<dataRoot>/global.db` (profiles, global projects, global settings, global threads, global assets, secret-free templates).
 *   - Tier 2 (`ProfileStore`): `<dataRoot>/profiles/<profileId>/profile.db`, `cli-home/`, `webview2/`.
 * - Implements the 3-layer `SettingsResolver`: Built-In Defaults -> `global.db` -> `profile.db`,
 *   returning `{ value, source: 'default' | 'global' | 'profile' }`.
 * - Performs `<50ms` in-process `switchProfile(profileId)` without restarting the engine, swapping
 *   the active `ProfileStore` handle and emitting `profile_switched` with merged settings, visible
 *   projects (`global.db` + active `profile.db`), visible threads (`global.db` + active `profile.db`),
 *   and `webview2ProfileId`.
 * - Profile switching is strictly manual and human-initiated (zero automated failover or quota rotation).
 * @consumers `EnginePipeServer`, `DurableChatService`, `packages/engine/test/profiles.test.ts`
 */

export const BUILTIN_SETTING_DEFAULTS: Readonly<Record<string, SettingValue>> = Object.freeze({
  defaultThreadScope: 'profile',
  theme: 'system',
  compactDensity: false,
  sendOnEnter: true,
  autoGenerateThreadTitles: true,
});

export interface ProfileSwitchResult {
  readonly previousProfileId: string;
  readonly activeProfileId: string;
  readonly profile: Profile;
  readonly settings: Record<string, ResolvedSetting<SettingValue>>;
  readonly visibleProjects: readonly ScopedProjectRow[];
  readonly visibleThreads: readonly ScopedThreadRow[];
  readonly webview2ProfileId: string;
  readonly event: ProfileSwitchedAgentEvent;
  readonly durationMs: number;
}

export interface ProfileManagerOptions {
  readonly dataRoot: string;
  readonly builtInDefaults?: Readonly<Record<string, SettingValue>>;
  readonly harnessPool?: HarnessPool;
  readonly onProfileSwitched?: (result: ProfileSwitchResult) => void;
  readonly now?: () => number;
}

function slugifyProfileName(name: string): string {
  const base = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return base || `profile-${randomUUID().slice(0, 8)}`;
}

export class ProfileManager {
  readonly dataRoot: string;
  readonly machineStore: MachineStore;
  readonly globalStore: GlobalStore;
  readonly router: EventStoreRouter;
  private activeProfileStore: ProfileStore;
  private readonly builtInDefaults: Readonly<Record<string, SettingValue>>;
  private readonly harnessPool?: HarnessPool;
  private readonly onProfileSwitched?: (result: ProfileSwitchResult) => void;
  private readonly now: () => number;

  constructor(options: ProfileManagerOptions) {
    this.dataRoot = options.dataRoot;
    this.now = options.now ?? Date.now;
    this.harnessPool = options.harnessPool;
    this.onProfileSwitched = options.onProfileSwitched;
    this.builtInDefaults = {
      ...BUILTIN_SETTING_DEFAULTS,
      ...(options.builtInDefaults ?? {}),
    };

    this.machineStore = new MachineStore(this.dataRoot, { now: this.now });
    this.globalStore = new GlobalStore(this.dataRoot, { now: this.now });
    const bootProfileId = this.globalStore.getLastActiveProfileId();
    this.activeProfileStore = new ProfileStore(this.dataRoot, bootProfileId, {
      now: this.now,
    });
    this.router = new EventStoreRouter({
      globalStore: this.globalStore,
      activeProfileStore: this.activeProfileStore,
      getDefaultThreadScope: () => this.getDefaultThreadScope(),
      promoteProjectToGlobal: (projectId) => this.promoteProjectIfProfileOnly(projectId),
      now: this.now,
    });
  }

  getActiveProfileId(): string {
    return this.activeProfileStore.profileId;
  }

  getActiveProfile(): Profile {
    const profile = this.globalStore.getProfile(this.activeProfileStore.profileId);
    if (!profile) {
      throw new Error(
        `Active profile "${this.activeProfileStore.profileId}" missing from global.db.`,
      );
    }
    return profile;
  }

  getActiveProfileStore(): ProfileStore {
    return this.activeProfileStore;
  }

  listProfiles(): Profile[] {
    return this.globalStore.listProfiles();
  }

  createProfile(input: {
    readonly id?: string;
    readonly name: string;
    readonly icon?: string;
    readonly color?: string;
  }): Profile {
    // Profile ids name directories, and NTFS paths are case-insensitive: ids are stored lowercase
    // and must be unique ignoring case, or `Work` and `work` would share one `profiles/work/`.
    const takenIds = new Set(this.globalStore.listProfiles().map((p) => p.id.toLowerCase()));
    let id: string;
    if (input.id) {
      id = profileIdSchema.parse(input.id).toLowerCase();
      if (takenIds.has(id)) {
        throw new Error(`Profile "${id}" already exists.`);
      }
    } else {
      // Derived ids get a numeric suffix until they are free and not a reserved device name.
      const base = slugifyProfileName(input.name);
      id = base;
      for (let n = 1; takenIds.has(id) || !isValidProfileId(id); n += 1) {
        id = `${base.slice(0, 48)}-${n}`;
      }
    }
    // Never adopt a directory a failed earlier delete left behind (old logins, cookies, secrets).
    this.tombstoneProfileDir(id);
    const created = this.globalStore.createProfile({
      id,
      name: input.name,
      icon: input.icon,
      color: input.color,
    });
    // Pre-initialize the Tier 2 directory structure (`profile.db`, `cli-home/`, `webview2/`).
    const initialized = new ProfileStore(this.dataRoot, created.id, { now: this.now });
    initialized.close();
    return created;
  }

  /**
   * Switches the active profile in-process (`<50ms`), swapping `profile.db` handles and emitting
   * `profile_switched` with merged settings, visible projects, visible threads, and `webview2ProfileId`.
   */
  switchProfile(profileId: string): ProfileSwitchResult {
    const startedAt = performance.now();
    const targetId = profileIdSchema.parse(profileId);
    const targetProfile = this.globalStore.getProfile(targetId);
    if (!targetProfile) {
      throw new Error(`Profile "${targetId}" does not exist.`);
    }

    const previousProfileId = this.activeProfileStore.profileId;
    if (previousProfileId !== targetId) {
      const nextStore = new ProfileStore(this.dataRoot, targetId, { now: this.now });
      const prevStore = this.activeProfileStore;
      this.activeProfileStore = nextStore;
      this.router.setActiveProfileStore(nextStore);
      prevStore.close();
    }
    this.globalStore.setLastActiveProfileId(targetId);

    const settings = this.resolveAllSettings();
    const visibleProjects = this.listVisibleProjects();
    const visibleThreads = this.router.listVisibleThreads();
    const switchedAt = this.now();

    const event: ProfileSwitchedAgentEvent = {
      v: 1,
      kind: 'profile_switched',
      previousProfileId,
      activeProfileId: targetId,
      switchedAt,
      visibleProjectCount: visibleProjects.length,
      visibleThreadCount: visibleThreads.length,
    };

    const result: ProfileSwitchResult = {
      previousProfileId,
      activeProfileId: targetId,
      profile: targetProfile,
      settings,
      visibleProjects,
      visibleThreads,
      webview2ProfileId: targetId,
      event,
      durationMs: performance.now() - startedAt,
    };

    this.onProfileSwitched?.(result);
    return result;
  }

  deleteProfile(profileId: string): {
    readonly deletedProfileId: string;
    readonly activeProfileId: string;
  } {
    const targetId = profileIdSchema.parse(profileId);
    if (targetId === DEFAULT_PROFILE_ID) {
      throw new Error('Cannot delete the default profile.');
    }
    if (this.activeProfileStore.profileId === targetId) {
      this.switchProfile(DEFAULT_PROFILE_ID);
    }
    // Move the directory out of the way first: if WebView2 or a CLI still holds a file under it,
    // the rename fails and the profile row stays, so a later profile with this id can never pick
    // up the old `profile.db`, `cli-home/` logins or `webview2/` cookies.
    this.tombstoneProfileDir(targetId);
    this.globalStore.deleteProfile(targetId);
    return {
      deletedProfileId: targetId,
      activeProfileId: this.activeProfileStore.profileId,
    };
  }

  /**
   * Renames `profiles/<id>` to a `.deleted-*` tombstone (not a valid profile id, so never opened
   * again) and then removes it best-effort. Throws if the rename fails.
   */
  private tombstoneProfileDir(profileId: string): void {
    const dir = join(this.dataRoot, 'profiles', profileId);
    if (!existsSync(dir)) return;
    const tombstone = join(this.dataRoot, 'profiles', `.deleted-${profileId}-${randomUUID()}`);
    renameSync(dir, tombstone);
    try {
      rmSync(tombstone, { recursive: true, force: true });
    } catch {
      // A locked file keeps the tombstone around; it is unreachable and harmless.
    }
  }

  // --- 3-Layer Settings Resolver (`default -> global -> profile`) ---

  resolveSetting<T extends SettingValue = SettingValue>(key: string): ResolvedSetting<T> {
    const profileVal = this.activeProfileStore.getSettingOverride(key);
    if (profileVal !== undefined) {
      return { value: profileVal as T, source: 'profile' };
    }
    const globalVal = this.globalStore.getSetting(key);
    if (globalVal !== undefined) {
      return { value: globalVal as T, source: 'global' };
    }
    const defaultVal = this.builtInDefaults[key] ?? null;
    return { value: defaultVal as T, source: 'default' };
  }

  resolveAllSettings(): Record<string, ResolvedSetting<SettingValue>> {
    const keys = new Set<string>([
      ...Object.keys(this.builtInDefaults),
      ...Object.keys(this.globalStore.getAllSettings()),
      ...Object.keys(this.activeProfileStore.getAllSettingOverrides()),
    ]);
    const out: Record<string, ResolvedSetting<SettingValue>> = {};
    for (const key of keys) {
      out[key] = this.resolveSetting(key);
    }
    return out;
  }

  setSetting(
    key: string,
    value: SettingValue,
    scope: ResourceScope,
  ): ResolvedSetting<SettingValue> {
    const validated = settingValueSchema.parse(value);
    if (scope === 'global') {
      this.globalStore.setSetting(key, validated);
    } else {
      this.activeProfileStore.setSettingOverride(key, validated);
    }
    return this.resolveSetting(key);
  }

  clearSettingOverride(key: string): ResolvedSetting<SettingValue> {
    this.activeProfileStore.deleteSettingOverride(key);
    return this.resolveSetting(key);
  }

  getDefaultThreadScope(): ResourceScope {
    const resolved = this.resolveSetting('defaultThreadScope');
    return resolved.value === 'global' ? 'global' : 'profile';
  }

  // --- Scoped Projects (`global.db` + active `profile.db`) ---

  createProject(input: {
    readonly id?: string;
    readonly name: string;
    readonly rootPath: string;
    readonly scope?: ResourceScope;
    readonly metadata?: Record<string, unknown>;
  }): ScopedProjectRow {
    const scope = input.scope ?? 'profile';
    const now = this.now();
    const row = {
      id: input.id ?? randomUUID(),
      name: input.name,
      rootPath: input.rootPath,
      metadataJson: JSON.stringify(input.metadata ?? {}),
      createdAt: now,
      updatedAt: now,
    };
    return scope === 'global'
      ? this.globalStore.upsertProject(row)
      : this.activeProfileStore.upsertProject(row);
  }

  listVisibleProjects(): ScopedProjectRow[] {
    const merged = [...this.globalStore.listProjects(), ...this.activeProfileStore.listProjects()];
    return merged.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  setProjectScope(projectId: string, targetScope: ResourceScope): ScopedProjectRow {
    const inGlobal = this.globalStore.getProject(projectId);
    const inProfile = this.activeProfileStore.getProject(projectId);
    const existing = inGlobal ?? inProfile;
    if (!existing) {
      throw new Error(`Project "${projectId}" not found.`);
    }
    if (existing.scope === targetScope) {
      return existing;
    }
    const updated = {
      id: existing.id,
      name: existing.name,
      rootPath: existing.rootPath,
      metadataJson: existing.metadataJson,
      createdAt: existing.createdAt,
      updatedAt: this.now(),
    };
    if (targetScope === 'global') {
      const moved = this.globalStore.upsertProject(updated);
      this.activeProfileStore.deleteProject(projectId);
      return moved;
    }
    // Global threads stay visible to every profile; their project must too.
    if (this.globalStore.listThreads().some((t) => t.projectId === projectId)) {
      throw new Error(
        `Project "${projectId}" still has global threads; demote them before the project.`,
      );
    }
    const moved = this.activeProfileStore.upsertProject(updated);
    this.globalStore.deleteProject(projectId);
    return moved;
  }

  private promoteProjectIfProfileOnly(projectId: string): boolean {
    const inProfile = this.activeProfileStore.getProject(projectId);
    if (!inProfile) return false;
    this.setProjectScope(projectId, 'global');
    return true;
  }

  /** Builds a profile-isolated `HarnessPool` key `(profileId, harnessId, worktreePath)`. */
  buildProfileHarnessKey(input: {
    readonly route: string;
    readonly harnessId: string | null;
    readonly providerId?: string | null;
    readonly worktreePath?: string | null;
  }): string {
    return buildHarnessKey({
      ...input,
      profileId: this.activeProfileStore.profileId,
    });
  }

  getHarnessPool(): HarnessPool | undefined {
    return this.harnessPool;
  }

  close(): void {
    this.activeProfileStore.close();
    this.globalStore.close();
  }
}
