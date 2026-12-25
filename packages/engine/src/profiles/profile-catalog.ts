import { randomUUID } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import {
  DEFAULT_PROFILE_ID,
  isValidProfileId,
  MAX_PROFILES,
  type Profile,
  type ProfileColor,
  type ProfileIcon,
  ProfileSchema,
  profileIdSchema,
} from '@usagii/shared';
import { z } from 'zod';
import { AppError } from '../app/router';

const LIST_FILE = 'profiles.json';
const DELETED_PREFIX = '.deleted-';

const DEFAULT_PROFILE: Profile = {
  id: DEFAULT_PROFILE_ID,
  name: 'Default',
  icon: 'home',
  color: 'honey',
  isDefault: true,
  createdAt: 0,
};

/** Ids are folder names, and Windows ignores their case: `Default` would be the Default profile's own folder. */
const listFileSchema = z
  .strictObject({
    version: z.literal(1),
    activeId: profileIdSchema,
    lastGoodId: profileIdSchema.optional(),
    unfinishedStarts: z.int().nonnegative().optional(),
    profiles: z.array(ProfileSchema).max(MAX_PROFILES),
  })
  .refine(({ profiles }) => profiles.every(({ id }) => id === id.toLowerCase()))
  .refine(({ profiles }) => new Set(profiles.map(({ id }) => id)).size === profiles.length);

interface ListState {
  readonly activeId: string;
  /** The last profile an engine started with. */
  readonly lastGoodId?: string | undefined;
  /** Starts of the active profile that never got ready, counting one that is under way. */
  readonly unfinishedStarts?: number | undefined;
  readonly profiles: readonly Profile[];
}

export interface ProfileLook {
  readonly name: string;
  readonly icon: ProfileIcon;
  readonly color: ProfileColor;
  readonly image?: string | undefined;
}

/** `image: null` removes the image. */
export type ProfileLookChange = Partial<Omit<ProfileLook, 'image'>> & {
  readonly image?: string | null | undefined;
};

function readList(file: string): ListState | undefined {
  try {
    const { activeId, lastGoodId, unfinishedStarts, profiles } = listFileSchema.parse(
      JSON.parse(readFileSync(file, 'utf8')),
    );
    const own = profiles.find(({ id }) => id === DEFAULT_PROFILE_ID) ?? DEFAULT_PROFILE;
    const all = [
      { ...own, isDefault: true },
      ...profiles
        .filter(({ id }) => id !== DEFAULT_PROFILE_ID)
        .map((profile) => ({ ...profile, isDefault: false })),
    ];
    return {
      activeId: all.some(({ id }) => id === activeId) ? activeId : DEFAULT_PROFILE_ID,
      lastGoodId,
      unfinishedStarts,
      profiles: all,
    };
  } catch {
    return undefined;
  }
}

function writeWhole(file: string, text: string): void {
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, text, 'utf8');
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/** Keeps a readable folder name; the random end keeps it unique after renames. */
function newId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 24)
    .replace(/^-+|-+$/g, '');
  return `${slug || 'profile'}-${randomUUID().slice(0, 8)}`;
}

/**
 * @primitive ProfileCatalog
 * @invariants
 * - The list of profiles and where each one lives. Every profile has its own folder with its own `profile.db`, which
 *   has the app's real schema. Default keeps the path it always had; nothing is moved.
 * - `sharedDir` is Default's folder. What belongs to the computer (installed harnesses, their checks, model facts,
 *   the process ledger) stays there for every profile. Anything that depends on an account never goes there.
 * - `openId` is the profile this engine opened. Only `beginStart` may change it, before anything is open.
 *   `activeId` is the one the next start opens.
 * - A profile that can't start doesn't lock the user out: `beginStart` then opens the last one that worked, or else
 *   Default, and `failedId` names the other. A newly chosen profile gets one try; the one that worked last time gets
 *   two, because the app may have been closed while it was starting. With only Default nothing is written.
 * - `profiles.json` is replaced as a whole and has a copy beside it. A damaged list is read from the copy, or else
 *   Default opens; the damaged file is kept and no profile folder is touched.
 * - Default and the open profile can't be deleted. A folder in use makes the deletion fail with nothing changed.
 * - Holds no secrets. Only the engine that has the lock may write.
 * @consumers `main.ts`, `registerProfilesFeature`, `registerBackupFeature`, `registerUpdatesFeature`,
 *   `packages/engine/test/profile-catalog.test.ts`
 */
export class ProfileCatalog {
  readonly sharedDir: string;
  private opened: string;
  private failed: string | undefined;
  private readonly profilesDir: string;
  private readonly file: string;
  private state: ListState;
  /** The list on disk couldn't be read: keep it before writing a new one. */
  private damaged: boolean;

  constructor(
    private readonly defaultDbPath: string,
    private readonly now: () => number = Date.now,
  ) {
    this.sharedDir = dirname(defaultDbPath);
    const parent = dirname(this.sharedDir);
    const standard =
      basename(this.sharedDir).toLowerCase() === DEFAULT_PROFILE_ID &&
      basename(parent).toLowerCase() === 'profiles';
    // A database chosen by hand (`--profile-db`) keeps its other profiles beside itself.
    this.profilesDir = standard ? parent : join(this.sharedDir, 'profiles');
    this.file = join(standard ? dirname(parent) : this.sharedDir, LIST_FILE);
    const saved = readList(this.file);
    this.damaged = !saved && existsSync(this.file);
    this.state = saved ??
      readList(`${this.file}.bak`) ?? {
        activeId: DEFAULT_PROFILE_ID,
        profiles: [DEFAULT_PROFILE],
      };
    this.opened = this.state.activeId;
  }

  get openId(): string {
    return this.opened;
  }

  /** The profile that could not start, until the user closes the message. */
  get failedId(): string | undefined {
    return this.failed;
  }

  dismissFailed(): void {
    this.failed = undefined;
  }

  /** Call before opening `openId`, and `endStart` once the engine answers. */
  beginStart(): void {
    if (this.state.profiles.length < 2) return;
    const { activeId, lastGoodId, unfinishedStarts = 0 } = this.state;
    let next = activeId;
    if (unfinishedStarts >= (lastGoodId === activeId ? 2 : 1)) {
      const known = this.state.profiles.some(({ id }) => id === lastGoodId);
      next = known && lastGoodId && lastGoodId !== activeId ? lastGoodId : DEFAULT_PROFILE_ID;
      if (next !== activeId) this.failed = activeId;
    }
    this.save({
      ...this.state,
      activeId: next,
      unfinishedStarts: next === activeId ? unfinishedStarts + 1 : 1,
    });
    this.opened = next;
  }

  /** `ready: false` when the engine was asked to stop before it was done: that is no failure. */
  endStart(ready: boolean): void {
    if (!this.state.unfinishedStarts) return;
    this.save({
      ...this.state,
      unfinishedStarts: undefined,
      lastGoodId: ready ? this.opened : this.state.lastGoodId,
    });
  }

  get activeId(): string {
    return this.state.activeId;
  }

  list(): Profile[] {
    return this.state.profiles.map((profile) => ({ ...profile }));
  }

  dbPath(id: string): string {
    this.find(id);
    return id === DEFAULT_PROFILE_ID
      ? this.defaultDbPath
      : join(this.profilesDir, id, 'profile.db');
  }

  /** The settings all profiles share; beside the list, because they belong to no profile. */
  get sharedSettingsPath(): string {
    return join(dirname(this.file), 'shared-settings.db');
  }

  /** Blobs of shared sessions; separate from Default's own `blobs` folder so unsharing never deletes Default's files. */
  get sharedBlobsDir(): string {
    return join(dirname(this.file), 'shared-blobs');
  }

  /** Chooses the profile the next start opens. */
  setActive(id: string): void {
    this.find(id);
    if (id === this.state.activeId) return;
    this.save({ ...this.state, activeId: id, unfinishedStarts: undefined });
  }

  create(look: ProfileLook): Profile {
    if (this.state.profiles.length >= MAX_PROFILES) throw new AppError('too_many_profiles');
    this.requireFreeName(look.name);
    let id = newId(look.name);
    while (!isValidProfileId(id) || existsSync(join(this.profilesDir, id))) id = newId(look.name);
    const profile = ProfileSchema.parse({ ...look, id, isDefault: false, createdAt: this.now() });
    this.save({ ...this.state, profiles: [...this.state.profiles, profile] });
    return { ...profile };
  }

  update(id: string, change: ProfileLookChange): Profile {
    const old = this.find(id);
    if (change.name !== undefined) this.requireFreeName(change.name, id);
    const { image = old.image, ...rest } = change;
    const profile = ProfileSchema.parse({ ...old, ...rest, image: image ?? undefined });
    this.save({
      ...this.state,
      profiles: this.state.profiles.map((other) => (other.id === id ? profile : other)),
    });
    return { ...profile };
  }

  requireDeletable(id: string): void {
    this.find(id);
    if (id === DEFAULT_PROFILE_ID) throw new AppError('default_profile');
    if (id === this.openId || id === this.activeId) throw new AppError('profile_open');
  }

  async delete(id: string): Promise<void> {
    this.requireDeletable(id);
    const folder = join(this.profilesDir, id);
    const aside = join(this.profilesDir, `${DELETED_PREFIX}${id}-${this.now()}`);
    const exists = existsSync(folder);
    if (exists) {
      try {
        renameSync(folder, aside);
      } catch {
        throw new AppError('profile_in_use');
      }
    }
    try {
      this.save({
        ...this.state,
        profiles: this.state.profiles.filter((profile) => profile.id !== id),
      });
    } catch (error) {
      if (exists) renameSync(aside, folder);
      throw error;
    }
    if (this.failed === id) this.failed = undefined;
    if (exists) await rm(aside, { recursive: true, force: true }).catch(() => undefined);
  }

  /** Finishes deletions an earlier run couldn't: those folders may still hold sign-ins. */
  async removeLeftovers(): Promise<void> {
    if (!existsSync(this.profilesDir)) return;
    for (const entry of readdirSync(this.profilesDir)) {
      if (!entry.startsWith(DELETED_PREFIX)) continue;
      await rm(join(this.profilesDir, entry), { recursive: true, force: true }).catch(
        () => undefined,
      );
    }
  }

  private find(id: string): Profile {
    const profile = this.state.profiles.find((other) => other.id === id);
    if (!profile) throw new AppError('not_found');
    return profile;
  }

  private requireFreeName(name: string, exceptId?: string): void {
    const wanted = name.trim().toLowerCase();
    if (
      this.state.profiles.some(
        (profile) => profile.id !== exceptId && profile.name.toLowerCase() === wanted,
      )
    ) {
      throw new AppError('name_taken');
    }
  }

  private save(next: ListState): void {
    mkdirSync(dirname(this.file), { recursive: true });
    if (this.damaged) {
      copyFileSync(this.file, `${this.file}.damaged-${this.now()}`);
      this.damaged = false;
    }
    const text = JSON.stringify({ version: 1, ...next }, null, 2);
    writeWhole(this.file, text);
    this.state = next;
    try {
      writeWhole(`${this.file}.bak`, text);
    } catch {
      // The list itself is saved; the next change writes the copy again.
    }
  }
}
