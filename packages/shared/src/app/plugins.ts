import { z } from 'zod';
import {
  type AppEventMap,
  type AppMethodMap,
  type AppSettingMap,
  appMethod,
  appSetting,
} from './contract';
import { SWITCH_LIST_DEFAULTS, switchListSchema } from './switches';

const lookupId = z.string().min(1).max(64);

export const pluginIdSchema = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);

const contribution = z.strictObject({
  name: z.string().min(1).max(160),
  description: z.string().max(4096),
});

/**
 * A plugin is a folder with a manifest that adds commands and skills. Usagii never runs code from it, so what is
 * listed here is all it can do.
 */
export const pluginItemSchema = z.strictObject({
  id: pluginIdSchema,
  name: z.string().min(1).max(80),
  version: z.string().max(32),
  description: z.string().max(2_000),
  commands: z.array(contribution).max(256),
  skills: z.array(contribution).max(256),
  /** Parts of the plugin Usagii does not use. */
  unused: z.array(z.enum(['code', 'agents', 'mcp'])).max(3),
});
export type PluginItem = z.infer<typeof pluginItemSchema>;

/** Plugins: methods, events and settings on the app channel. */
export const PLUGINS_METHODS = {
  'plugins.list': appMethod(
    z.strictObject({}),
    z.strictObject({ plugins: z.array(pluginItemSchema).max(256) }),
  ),
  /** Reads a plugin without installing it. Answers at once; the result follows as `plugins.found`. */
  'plugins.lookUp': appMethod(
    z.union([
      z.strictObject({ folder: z.string().min(1).max(1024) }),
      z.strictObject({ address: z.string().min(1).max(2048) }),
    ]),
    z.strictObject({ lookupId }),
  ),
  /** Installs what a look-up found, replacing an installed plugin with the same id. */
  'plugins.install': appMethod(
    z.strictObject({ lookupId }),
    z.strictObject({ id: pluginIdSchema }),
  ),
  'plugins.remove': appMethod(z.strictObject({ id: pluginIdSchema }), z.strictObject({})),
  /** Shows the plugins folder in Explorer. */
  'plugins.openFolder': appMethod(z.strictObject({}), z.strictObject({})),
} as const satisfies AppMethodMap;

export const PLUGINS_EVENTS = {
  /** A plugin was installed, removed, or switched: read the list again. */
  'plugins.changed': z.strictObject({}),
  'plugins.found': z.strictObject({
    lookupId,
    plugin: pluginItemSchema.optional(),
    /** The version installed now, when there is one. */
    installed: z.string().max(32).optional(),
    /** Why there is no plugin. */
    code: z.string().max(64).optional(),
  }),
} as const satisfies AppEventMap;

export const PLUGINS_SETTINGS = {
  plugins: appSetting(switchListSchema, SWITCH_LIST_DEFAULTS, ['projectEnabled']),
} as const satisfies AppSettingMap;
