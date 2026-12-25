import { z } from 'zod';
import { ProfileSchema, profileIdSchema } from '../profiles';
import { type AppEventMap, type AppMethodMap, type AppSettingMap, appMethod } from './contract';

export const PROFILE_ICONS = ['home', 'briefcase', 'code', 'user'] as const;
export type ProfileIcon = (typeof PROFILE_ICONS)[number];

export const PROFILE_COLORS = ['honey', 'sky', 'emerald', 'violet'] as const;
export type ProfileColor = (typeof PROFILE_COLORS)[number];

export const MAX_PROFILES = 32;

const look = {
  name: z.string().trim().min(1).max(40),
  icon: z.enum(PROFILE_ICONS),
  color: z.enum(PROFILE_COLORS),
};

const profileListSchema = z.strictObject({
  profiles: z.array(ProfileSchema).min(1).max(MAX_PROFILES),
  /** The profile this engine has open. */
  openId: profileIdSchema,
});
export type ProfileList = z.infer<typeof profileListSchema>;

/** The user's profiles. Default always exists, comes first and can't be deleted. */
export const PROFILES_METHODS = {
  'profiles.list': appMethod(z.strictObject({}), profileListSchema),
  /** Adds an empty profile. It is not opened. */
  'profiles.create': appMethod(z.strictObject(look), z.strictObject({ profile: ProfileSchema })),
  'profiles.update': appMethod(
    z.strictObject({
      id: profileIdSchema,
      name: look.name.optional(),
      icon: look.icon.optional(),
      color: look.color.optional(),
    }),
    z.strictObject({ profile: ProfileSchema }),
  ),
  /** Deletes the profile with its chats, settings and sign-ins. Its backups stay. */
  'profiles.delete': appMethod(z.strictObject({ id: profileIdSchema }), z.strictObject({})),
} as const satisfies AppMethodMap;

export const PROFILES_EVENTS = {
  'profiles.changed': profileListSchema,
} as const satisfies AppEventMap;

export const PROFILES_SETTINGS = {} as const satisfies AppSettingMap;
