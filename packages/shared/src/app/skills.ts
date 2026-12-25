import { z } from 'zod';
import { itemGroupSchema } from '../composer';
import { skillHarnessOriginSchema } from '../skills-import-protocol';
import {
  type AppEventMap,
  type AppMethodMap,
  type AppSettingMap,
  appMethod,
  appSetting,
  chatPlaceSchema,
} from './contract';
import { SWITCH_LIST_DEFAULTS, switchListSchema } from './switches';

const projectRoot = z.string().min(1).max(1024);
const itemId = z.string().regex(/^[0-9a-f]{24}$/);
const revision = z.string().regex(/^[0-9a-f]{64}$/);
const name = z.string().min(1).max(128);
const description = z.string().max(4096);
const instructions = z.string().max(262_144);

/**
 * When a skill is used. `auto`: agents pick it by themselves, and `$name` works. `ask`: only `$name`.
 * `off`: neither.
 */
export const skillUseSchema = z.enum(['auto', 'ask', 'off']);
export type SkillUse = z.infer<typeof skillUseSchema>;

/** A skill the user can call as `$name` and, when its `use` is `auto`, that agents pick by themselves. */
export const skillItemSchema = z.strictObject({
  id: itemId,
  /** Key of the on/off choice in the `skills` settings; plugin skills follow their plugin instead. */
  key: z.string().min(1).max(128),
  name,
  description,
  /**
   * `builtin`: comes with the app and can't be edited. `user`: the user's own folders. `project`: comes with the
   * repo. `plugin`: comes with a plugin.
   */
  scope: z.enum(['builtin', 'user', 'project', 'plugin']),
  use: skillUseSchema,
  /** Whose folders hold a copy. */
  origins: z.array(skillHarnessOriginSchema).max(6),
  /** Name of the plugin that brings a `plugin` skill. */
  pluginName: z.string().min(1).max(80).optional(),
});
export type SkillItem = z.infer<typeof skillItemSchema>;

export const skillTextSchema = z.strictObject({
  id: itemId,
  name,
  description,
  instructions,
  /** Identifies the text that was read; a save with an older one is refused. */
  revision,
  /** How many files hold this skill; a save changes all of them. */
  copies: z.int().positive(),
});
export type SkillText = z.infer<typeof skillTextSchema>;

/** What a new or changed skill name must look like. */
export const SKILL_NAME_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
export const SKILL_NAME_MAX = 64;

/** Skills from Usagii's own folders an agent is told about at most, so the list can't fill its context. */
export const AGENT_SKILLS_MAX = 60;

/** Key of a skill's on/off choice: its name, whatever the case. */
export const skillKey = (skillName: string): string => skillName.trim().toLowerCase().slice(0, 128);

/** Skills: methods, events and settings on the app channel. */
export const SKILLS_METHODS = {
  /** The user's skills and those of plugins, plus the ones in `project`'s repo when given. */
  'skills.list': appMethod(
    z.strictObject({ project: projectRoot.optional() }),
    z.strictObject({ skills: z.array(skillItemSchema).max(2048) }),
  ),
  /** The skills `$name` can use in a chat: only those switched on. */
  'skills.forChat': appMethod(
    z.strictObject({ chat: chatPlaceSchema }),
    z.strictObject({ skills: z.array(z.strictObject({ name, description })).max(2048) }),
  ),
  'skills.read': appMethod(
    z.strictObject({ id: itemId, project: projectRoot.optional() }),
    skillTextSchema,
  ),
  'skills.save': appMethod(
    z.strictObject({
      id: itemId,
      project: projectRoot.optional(),
      revision,
      name,
      description,
      instructions,
    }),
    skillTextSchema,
  ),
  /** Adds one to the user's own skills. */
  'skills.create': appMethod(
    z.strictObject({ name, description, instructions }),
    z.strictObject({ id: itemId }),
  ),
  /** Sets when a skill is used. `on` switches it back on the way it was. Answers with the skill as it is now. */
  'skills.setUse': appMethod(
    z.strictObject({ id: itemId, use: z.enum([...skillUseSchema.options, 'on']) }),
    skillTextSchema,
  ),
  'skills.delete': appMethod(
    z.strictObject({ id: itemId, project: projectRoot.optional() }),
    z.strictObject({}),
  ),
  /** Shows the user's skills folder in Explorer. */
  'skills.openFolder': appMethod(z.strictObject({}), z.strictObject({})),
} as const satisfies AppMethodMap;

export const SKILLS_EVENTS = {
  /** A skill was added, changed or removed: read the list again. */
  'skills.changed': z.strictObject({}),
} as const satisfies AppEventMap;

export const SKILLS_SETTINGS = {
  skills: appSetting(
    switchListSchema.extend({
      /** Skills that wait for `$name` when they are on. For the user's own, the skill's file decides. */
      instructed: z.record(z.string().min(1).max(128), z.boolean()),
      /** Skill key to the name of the user's group it stands in. */
      groups: z.record(z.string().min(1).max(128), itemGroupSchema),
    }),
    { ...SWITCH_LIST_DEFAULTS, instructed: {}, groups: {} },
    ['projectEnabled'],
  ),
} as const satisfies AppSettingMap;
