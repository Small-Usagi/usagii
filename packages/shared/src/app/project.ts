import { z } from 'zod';
import { browserSettingsSchema } from '../browser-settings';
import { composerMentionKindSchema, RESOLVED_PILL_CONTENT_MAX_CHARS } from '../composer';
import {
  type ContextSettings,
  compactionModelSchema,
  switchReplayModeSchema,
} from '../context-protocol';
import { agentIdSchema, permissionLevelSchema, sendQueueModeSchema } from '../model-controls';
import { subagentColorSchema } from '../subagents';
import {
  type AppEventMap,
  type AppMethodMap,
  type AppSettingMap,
  appMethod,
  appSetting,
  chatPlaceSchema,
} from './contract';
import { harnessModelChoiceSchema } from './model-choice';

const projectRoot = z.string().min(1).max(1024);
const switches = z.record(z.string().min(1).max(128), z.boolean());

/** Icons a project can have. */
export const PROJECT_ICONS = [
  'folder',
  'code',
  'terminal',
  'globe',
  'phone',
  'package',
  'bot',
  'game',
  'flask',
  'book',
  'palette',
  'music',
  'camera',
  'rocket',
  'briefcase',
  'home',
  'leaf',
  'star',
] as const;
export type ProjectIcon = (typeof PROJECT_ICONS)[number];

/** Most environment variables one project may have. */
export const PROJECT_ENV_MAX = 128;
export const PROJECT_ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** Usagii strips these before it starts a harness, so that a subscription is never silently billed as an API key. */
const PROVIDER_KEY_NAME =
  /^(?:ANTHROPIC|OPENAI|GEMINI|GOOGLE|OPENROUTER|XAI|DEEPSEEK)_(?:API_KEY|AUTH_TOKEN)$/i;
/** These decide where programs and a profile's sign-ins are found. */
const RESERVED_NAME =
  /^(?:HOME|USERPROFILE|APPDATA|LOCALAPPDATA|CLAUDE_CONFIG_DIR|CODEX_HOME|GEMINI_CLI_HOME|PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|WSLENV|USAGII_.*)$/i;

/** Why a variable name can't be used, or `null` when it can. */
export function projectEnvNameProblem(name: string): 'name' | 'provider' | 'reserved' | null {
  if (!PROJECT_ENV_NAME.test(name) || name.length > 128) return 'name';
  if (PROVIDER_KEY_NAME.test(name)) return 'provider';
  return RESERVED_NAME.test(name) ? 'reserved' : null;
}

/**
 * What a project changes for itself. `null`, or a missing entry in a switch list, follows the app. Skills, plugins,
 * computer use and the browser permissions are project fields of their own settings instead.
 */
export const projectOverridesSchema = z.strictObject({
  /** The agent new sessions start with. */
  agent: agentIdSchema.nullable().default(null),
  /** Which agents its menu shows. */
  agents: switches.default({}),
  /** Harness, model and effort new sessions start with. */
  model: harnessModelChoiceSchema.nullable().default(null),
  permission: permissionLevelSchema.nullable().default(null),
  sendMode: sendQueueModeSchema.nullable().default(null),
  visualResponses: z.boolean().nullable().default(null),
  notifications: z.boolean().nullable().default(null),
  homepage: browserSettingsSchema.shape.homepage.unwrap().nullable().default(null),
  screenSize: z.string().min(1).max(64).nullable().default(null),
  switchReplayMode: switchReplayModeSchema.nullable().default(null),
  switchBudgetTokens: z.int().min(2_000).max(64_000).nullable().default(null),
  /** When a long chat is summarised: at a share of the model's window, or at a number of tokens. */
  compactLimit: z
    .union([
      z.strictObject({ percent: z.int().min(10).max(100) }),
      z.strictObject({ tokens: z.int().min(10_000).max(250_000) }),
    ])
    .nullable()
    .default(null),
  compactionModel: compactionModelSchema.nullable().default(null),
  backgroundCompactionEnabled: z.boolean().nullable().default(null),
  autoSpillToolOutputs: z.boolean().nullable().default(null),
  collapsePassingChecks: z.boolean().nullable().default(null),
  subagents: z.boolean().nullable().default(null),
  subagentLimit: z.int().min(1).max(4).nullable().default(null),
  roles: switches.default({}),
  /** The color of its icon. The app gives a new project a random one. */
  color: subagentColorSchema.nullable().default(null),
  /** Its icon; `null` is a folder. */
  icon: z.enum(PROJECT_ICONS).nullable().default(null),
});
export type ProjectOverrides = z.output<typeof projectOverridesSchema>;
export const PROJECT_OVERRIDES_DEFAULTS: ProjectOverrides = projectOverridesSchema.parse({});

/** The context settings in effect for a project: the app's, with the project's own on top. */
export function projectContextSettings(
  app: ContextSettings,
  own: ProjectOverrides,
): ContextSettings {
  const { autoCompactThreshold: _appShare, ...rest } = app;
  const limit =
    own.compactLimit === null
      ? app
      : 'percent' in own.compactLimit
        ? { ...app, autoCompactThreshold: own.compactLimit.percent / 100 }
        : { ...rest, compactionThresholdTokens: own.compactLimit.tokens };
  return {
    ...limit,
    switchReplayMode: own.switchReplayMode ?? app.switchReplayMode,
    switchBudgetTokens: own.switchBudgetTokens ?? app.switchBudgetTokens,
    compactionModel: own.compactionModel ?? app.compactionModel,
    backgroundCompactionEnabled: own.backgroundCompactionEnabled ?? app.backgroundCompactionEnabled,
    autoSpillToolOutputs: own.autoSpillToolOutputs ?? app.autoSpillToolOutputs,
    collapsePassingChecks: own.collapsePassingChecks ?? app.collapsePassingChecks,
  };
}

const projectRules = z.strictObject({
  /** What `AGENTS.md` says; `null` when the project has none. */
  text: z.string().max(65_536).nullable(),
  /** Identifies the text that was read; a save with an older one is refused. */
  revision: z.string().max(64),
});

const projectEnv = z.strictObject({
  names: z.array(z.string().max(128)).max(PROJECT_ENV_MAX),
  /** Names another profile set for a shared project and this one did not. */
  missing: z.array(z.string().max(128)),
});

/** What a context chip sends, for its preview. The text is only its start, with secrets hidden. */
export const contextPreviewSchema = z.strictObject({
  tokens: z.int().nonnegative(),
  secrets: z.int().nonnegative(),
  text: z.string().max(4096),
  truncated: z.boolean(),
});
export type ContextPreview = z.infer<typeof contextPreviewSchema>;

/** Settings of one project: methods, events and settings on the app channel. */
export const PROJECT_METHODS = {
  /** Best matches for `query` among the files or folders the chat works in, as `/`-separated paths. */
  'project.search': appMethod(
    z.strictObject({
      chat: chatPlaceSchema,
      kind: z.enum(['file', 'folder']),
      query: z.string().max(256),
    }),
    z.strictObject({ paths: z.array(z.string().max(4096)).max(50) }),
  ),
  /**
   * What `ref` (such as `@file:src/a.ts`) would send from this chat right now; `null` when there is nothing to
   * read. `content` is text the window already holds, such as terminal output.
   */
  'project.context': appMethod(
    z.strictObject({
      chat: chatPlaceSchema,
      ref: z.string().min(2).max(1024),
      kind: composerMentionKindSchema,
      content: z.string().max(RESOLVED_PILL_CONTENT_MAX_CHARS).optional(),
    }),
    z.strictObject({ context: contextPreviewSchema.nullable() }),
  ),
  /**
   * The project a chat belongs to (a worktree counts as its repository's project), and the folder the
   * chat works in: the project's own, or the worktree.
   */
  'project.ofChat': appMethod(
    z.strictObject({ chat: chatPlaceSchema }),
    z.strictObject({ project: projectRoot.nullable(), folder: projectRoot.nullable() }),
  ),
  /** The project's `AGENTS.md`. */
  'project.rules': appMethod(z.strictObject({ project: projectRoot }), projectRules),
  'project.saveRules': appMethod(
    z.strictObject({
      project: projectRoot,
      text: z.string().max(65_536),
      revision: z.string().max(64),
    }),
    projectRules,
  ),
  /** Names of the project's environment variables. Their values never leave the engine. */
  'project.env': appMethod(z.strictObject({ project: projectRoot }), projectEnv),
  /** Adds, renames or replaces one variable. `value` may be left out when `from` names a saved one. */
  'project.setEnv': appMethod(
    z.strictObject({
      project: projectRoot,
      from: z.string().max(128).optional(),
      name: z.string().max(128).regex(PROJECT_ENV_NAME),
      value: z.string().max(16_384).optional(),
    }),
    projectEnv,
  ),
  'project.removeEnv': appMethod(
    z.strictObject({ project: projectRoot, name: z.string().max(128) }),
    projectEnv,
  ),
} as const satisfies AppMethodMap;

export const PROJECT_EVENTS = {} as const satisfies AppEventMap;

export const PROJECT_SETTINGS = {
  project: appSetting(
    projectOverridesSchema,
    PROJECT_OVERRIDES_DEFAULTS,
    Object.keys(projectOverridesSchema.shape) as (keyof ProjectOverrides)[],
  ),
} as const satisfies AppSettingMap;
