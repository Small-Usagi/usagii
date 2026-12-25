import { z } from 'zod';
import { ProfileSchema, profileIdSchema, profileImageSchema } from '../profiles';
import { type AppEventMap, type AppMethodMap, type AppSettingMap, appMethod } from './contract';

export const PROFILE_ICONS = [
  'home',
  'briefcase',
  'code',
  'user',
  'team',
  'building',
  'school',
  'book',
  'terminal',
  'bot',
  'brain',
  'flask',
  'lightbulb',
  'compass',
  'palette',
  'camera',
  'music',
  'game',
  'coffee',
  'shopping',
  'rocket',
  'star',
  'heart',
  'leaf',
] as const;
export type ProfileIcon = (typeof PROFILE_ICONS)[number];

export const PROFILE_COLORS = [
  'honey',
  'sky',
  'emerald',
  'violet',
  'coral',
  'amber',
  'rose',
  'slate',
] as const;
export type ProfileColor = (typeof PROFILE_COLORS)[number];

export const MAX_PROFILES = 32;

const look = {
  name: z.string().trim().min(1).max(40),
  icon: z.enum(PROFILE_ICONS),
  color: z.enum(PROFILE_COLORS),
};

/**
 * Settings that are the same in every profile until one of them keeps its own. `general` is General and Appearance.
 * What decides what agents may reach (MCP servers, integrations, plugins, computer use) is never shared.
 */
export const SETTINGS_GROUPS = [
  'general',
  'notifications',
  'keybindings',
  'browser',
  'context',
  'agents',
  'subagents',
  'skills',
] as const;
export type SettingsGroup = (typeof SETTINGS_GROUPS)[number];
const settingsGroupSchema = z.enum(SETTINGS_GROUPS);

const profileListSchema = z.strictObject({
  profiles: z.array(ProfileSchema).min(1).max(MAX_PROFILES),
  /** The profile this engine has open. */
  openId: profileIdSchema,
  /** Opens as soon as the running chats are finished. */
  waitingFor: profileIdSchema.optional(),
  /** Could not start, so the profile before it was opened again. */
  failedId: profileIdSchema.optional(),
  /** The groups only the open profile uses. Missing while no settings are shared. */
  ownSettings: z.array(settingsGroupSchema).max(SETTINGS_GROUPS.length).optional(),
  /** Ids of the projects every profile has. Missing together with `ownSettings`. */
  sharedProjects: z.array(z.string().min(1).max(128)).max(1000).optional(),
  /** Those of them whose sessions all profiles have too. */
  sharedSessions: z.array(z.string().min(1).max(128)).max(1000).optional(),
});
export type ProfileList = z.infer<typeof profileListSchema>;

/** What a switch would stop: chats at work, by id, and open terminals (dev servers run in one). */
const profileWorkSchema = z.strictObject({
  chats: z.array(z.string().min(1).max(128)).max(1000),
  terminals: z.int().nonnegative(),
});
export type ProfileWork = z.infer<typeof profileWorkSchema>;

const projectSharingSchema = z.enum(['nothing', 'project', 'sessions']);
/** What all profiles have of a project. */
export type ProjectSharing = z.infer<typeof projectSharingSchema>;

const switchWhenSchema = z.enum(['ask', 'finished', 'now']);
export type ProfileSwitchWhen = z.infer<typeof switchWhenSchema>;

const switchResultSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('open') }),
  z.strictObject({ status: z.literal('switching') }),
  z.strictObject({ status: z.literal('waiting') }),
  z.strictObject({ status: z.literal('busy'), work: profileWorkSchema }),
]);
export type ProfileSwitchResult = z.infer<typeof switchResultSchema>;

/** The user's profiles. Default always exists, comes first and can't be deleted. */
export const PROFILES_METHODS = {
  'profiles.list': appMethod(z.strictObject({}), profileListSchema),
  /** Adds an empty profile. It is not opened. */
  'profiles.create': appMethod(
    z.strictObject({ ...look, image: profileImageSchema.optional() }),
    z.strictObject({ profile: ProfileSchema }),
  ),
  'profiles.update': appMethod(
    z.strictObject({
      id: profileIdSchema,
      name: look.name.optional(),
      icon: look.icon.optional(),
      color: look.color.optional(),
      /** `null` removes it. */
      image: profileImageSchema.nullable().optional(),
    }),
    z.strictObject({ profile: ProfileSchema }),
  ),
  /** Deletes the profile with its chats, settings and sign-ins. Its backups stay. */
  'profiles.delete': appMethod(z.strictObject({ id: profileIdSchema }), z.strictObject({})),
  /**
   * Opens another profile: the engine restarts and the window reloads. `ask` changes nothing while work is running
   * and says what is; `finished` waits for the chats; `now` stops everything.
   */
  'profiles.switch': appMethod(
    z.strictObject({ id: profileIdSchema, when: switchWhenSchema }),
    switchResultSchema,
  ),
  /** Stops waiting for running chats and stays in this profile. */
  'profiles.cancelSwitch': appMethod(z.strictObject({}), z.strictObject({})),
  /** Keeps a group of settings to the open profile, or gives that up and takes the shared ones again. */
  'profiles.setOwnSettings': appMethod(
    z.strictObject({ group: settingsGroupSchema, own: z.boolean() }),
    z.strictObject({}),
  ),
  /**
   * Gives a project (its name and folder) to all profiles, also with its sessions, or keeps it to this one. The others
   * see the change when they open. A session goes back to the profile it was started in once its project stops sharing
   * them; a profile with sessions of its own there keeps the project.
   */
  'profiles.shareProject': appMethod(
    z.strictObject({ projectId: z.string().min(1).max(128), share: projectSharingSchema }),
    z.strictObject({}),
  ),
  /** Closes the "could not open" message. */
  'profiles.dismissFailed': appMethod(z.strictObject({}), z.strictObject({})),
} as const satisfies AppMethodMap;

export const PROFILES_EVENTS = {
  'profiles.changed': profileListSchema,
  /** After the start, sessions of other profiles came in. */
  'profiles.sessionsArrived': z.strictObject({}),
} as const satisfies AppEventMap;

export const PROFILES_SETTINGS = {} as const satisfies AppSettingMap;
