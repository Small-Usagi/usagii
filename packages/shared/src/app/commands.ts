import { z } from 'zod';
import { itemGroupSchema, slashCommandDefSchema } from '../composer';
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
const revision = z.string().regex(/^[0-9a-f]{64}$/);
const commandName = slashCommandDefSchema.shape.name.max(160);

/** Characters of a prompt written in Settings; a chat message holds 16 KB, arguments included. */
export const COMMAND_PROMPT_MAX = 12_000;
export const COMMAND_DESCRIPTION_MAX = 2_000;
/** Commands one list holds; the rest are left out. */
export const COMMAND_LIST_MAX = 512;

/** What a new or changed command name must look like. */
export const COMMAND_NAME_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;

/** Names the app or a harness already uses. */
export const RESERVED_COMMAND_NAMES: ReadonlySet<string> = new Set([
  'rewind',
  'spawn',
  'macro',
  'compact',
  'automate',
  'clear',
  'init',
  'help',
]);

const commandOrigin = z.enum(['own', 'project', 'plugin']);
const commandFile = z.string().max(4_096);

/** One saved prompt of the `/` menu. */
export const appCommandSchema = slashCommandDefSchema.extend({
  /** `own`: written by the user. `project`: comes with the repo. `plugin`: comes with a plugin. */
  origin: commandOrigin,
  /** Where it is, to show: the file (from the project's folder, or from `~`), or the plugin's id. */
  file: commandFile.optional(),
  /** Only on the user's own commands, which can be edited: identifies the text that was read. */
  revision: revision.optional(),
});
export type AppCommand = z.infer<typeof appCommandSchema>;

const commandFields = {
  name: commandName,
  description: z.string().max(COMMAND_DESCRIPTION_MAX),
  prompt: z.string().min(1).max(65_536),
  /** Leave out for none. */
  group: itemGroupSchema.optional(),
};

/** Shell commands one command file may run. */
export const COMMAND_SHELL_MAX = 16;
const shellCommands = z.array(z.string().max(65_536)).max(COMMAND_SHELL_MAX);
/** Made up by the window, so it knows which `commands.rendered` answers its call. */
const requestId = z.string().min(1).max(64);

/** The user's own slash commands: methods, events and settings on the app channel. */
export const COMMANDS_METHODS = {
  /** The user's own commands. With `project`, everything the `/` menu offers there. */
  'commands.list': appMethod(
    z.strictObject({ project: projectRoot.optional() }),
    z.strictObject({ commands: z.array(appCommandSchema).max(COMMAND_LIST_MAX) }),
  ),
  'commands.create': appMethod(z.strictObject(commandFields), z.strictObject({ revision })),
  /** Changes, and with another `name` renames, one of the user's own commands. */
  'commands.save': appMethod(
    z.strictObject({ ...commandFields, from: commandName, revision }),
    z.strictObject({ revision }),
  ),
  'commands.delete': appMethod(z.strictObject({ name: commandName }), z.strictObject({})),
  /**
   * Fills in a command file as the message to send: `{{…}}` values, what `@`, `$` and `#` name, and the output of
   * each `` !`cmd` ``. `ask`: nothing ran yet, because the file isn't the user's own or a permission rule says to
   * ask; call again with those `commands` as `approved`. `running`: the message arrives as `commands.rendered`.
   */
  'commands.render': appMethod(
    z.strictObject({
      id: requestId,
      chat: chatPlaceSchema,
      /** Whose list the name is from, as in `commands.list`. */
      project: projectRoot.optional(),
      name: commandName,
      args: z.string().max(65_536).optional(),
      values: z.record(z.string().max(64), z.string().max(65_536)).optional(),
      approved: shellCommands.optional(),
    }),
    z.discriminatedUnion('state', [
      z.strictObject({ state: z.literal('done'), prompt: z.string() }),
      z.strictObject({
        state: z.literal('ask'),
        commands: shellCommands,
        origin: commandOrigin,
        file: commandFile.optional(),
      }),
      z.strictObject({ state: z.literal('running') }),
    ]),
  ),
} as const satisfies AppMethodMap;

export const COMMANDS_EVENTS = {
  /** A command was added, changed or removed: read the list again. */
  'commands.changed': z.strictObject({}),
  /** The message of a `commands.render` that ran shell commands; `error` is a stable code when there is none. */
  'commands.rendered': z.strictObject({
    id: requestId,
    prompt: z.string().optional(),
    error: z.string().max(64).optional(),
  }),
} as const satisfies AppEventMap;

export const COMMANDS_SETTINGS = {
  commands: appSetting(switchListSchema, SWITCH_LIST_DEFAULTS, ['projectEnabled']),
} as const satisfies AppSettingMap;
