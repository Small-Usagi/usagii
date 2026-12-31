/**
 * @primitive App channel contracts (`APP_METHODS`, `APP_EVENTS`, `APP_SETTINGS`)
 * @invariants
 * - Single source of truth for `app.call` / `app.result` / `app.event`: a method, topic or settings key that is
 *   not in these maps does not exist. The engine validates params and results; the UI validates results and events.
 * - A new feature adds one file next to this one and spreads its maps below. No new wire frame, fixture or Rust
 *   type is needed.
 * - A call must be answered within a few seconds, because the shell relays one request at a time. Long work
 *   returns at once and reports through an event.
 * - Settings documents hold preferences only, never secrets (`EngineSecretStore` does).
 * @consumers `packages/engine/src/app/*`, `packages/ui/src/lib/app-rpc.ts`, `packages/ui/src/lib/app-settings.ts`,
 *   `src-tauri/src/host_bridge.rs` (`host.*`)
 */
import { z } from 'zod';
import { AGENTS_EVENTS, AGENTS_METHODS, AGENTS_SETTINGS } from './agents';
import { APPEARANCE_EVENTS, APPEARANCE_METHODS, APPEARANCE_SETTINGS } from './appearance';
import { AUTOMATIONS_EVENTS, AUTOMATIONS_METHODS, AUTOMATIONS_SETTINGS } from './automations';
import { BACKGROUND_EVENTS, BACKGROUND_METHODS, BACKGROUND_SETTINGS } from './background';
import { BACKUP_EVENTS, BACKUP_METHODS, BACKUP_SETTINGS } from './backup';
import { BROWSER_EVENTS, BROWSER_METHODS, BROWSER_SETTINGS } from './browser';
import { COMMANDS_EVENTS, COMMANDS_METHODS, COMMANDS_SETTINGS } from './commands';
import { COMPACTION_EVENTS, COMPACTION_METHODS, COMPACTION_SETTINGS } from './compaction';
import { COMPUTER_EVENTS, COMPUTER_METHODS, COMPUTER_SETTINGS } from './computer';
import {
  type AppEventMap,
  type AppMethodMap,
  type AppSettingDef,
  type AppSettingMap,
  appMethod,
  appMethodNameSchema,
} from './contract';
import { DRAFTS_EVENTS, DRAFTS_METHODS, DRAFTS_SETTINGS } from './drafts';
import { GITHUB_EVENTS, GITHUB_METHODS, GITHUB_SETTINGS } from './github';
import { IMPORT_EVENTS, IMPORT_METHODS, IMPORT_SETTINGS } from './imports';
import { INTEGRATIONS_EVENTS, INTEGRATIONS_METHODS, INTEGRATIONS_SETTINGS } from './integrations';
import { MCP_EVENTS, MCP_METHODS, MCP_SETTINGS } from './mcp';
import {
  NOTIFICATIONS_EVENTS,
  NOTIFICATIONS_METHODS,
  NOTIFICATIONS_SETTINGS,
} from './notifications';
import { PLUGINS_EVENTS, PLUGINS_METHODS, PLUGINS_SETTINGS } from './plugins';
import { PROFILES_EVENTS, PROFILES_METHODS, PROFILES_SETTINGS } from './profiles';
import { PROJECT_EVENTS, PROJECT_METHODS, PROJECT_SETTINGS } from './project';
import { PROVIDERS_EVENTS, PROVIDERS_METHODS, PROVIDERS_SETTINGS } from './providers';
import { AGENT_SETTINGS_AREAS } from './settings-change';
import { SKILLS_EVENTS, SKILLS_METHODS, SKILLS_SETTINGS } from './skills';
import { SNIPPETS_EVENTS, SNIPPETS_METHODS, SNIPPETS_SETTINGS } from './snippets';
import { UPDATES_EVENTS, UPDATES_METHODS, UPDATES_SETTINGS } from './updates';
import { USAGE_EVENTS, USAGE_METHODS, USAGE_SETTINGS } from './usage';

const projectRoot = z.string().min(1).max(1024);
const jsonRecord = z.record(z.string().max(128), z.unknown());
const settingKey = appMethodNameSchema.or(z.string().regex(/^[a-z][a-zA-Z0-9]{0,63}$/));

/** What is stored for one key: the app-wide value and each project's own fields. */
const storedSetting = z.strictObject({
  value: jsonRecord,
  projects: z.record(projectRoot, jsonRecord),
});

/** Settings reads and writes, and the desktop host's answers. */
const CORE_METHODS = {
  'settings.get': appMethod(z.strictObject({ key: settingKey }), storedSetting),
  /** Merges top-level fields into the app-wide value, or into one project's own fields. */
  'settings.patch': appMethod(
    z.strictObject({ key: settingKey, patch: jsonRecord, project: projectRoot.optional() }),
    storedSetting,
  ),
  /** Without `project`: back to the defaults. With it: the project follows the app again (all or some fields). */
  'settings.reset': appMethod(
    z.strictObject({
      key: settingKey,
      project: projectRoot.optional(),
      fields: z.array(z.string().max(128)).max(64).optional(),
    }),
    storedSetting,
  ),
  /** Answer of the desktop host to a `host.request` event. Never accepted from the webview. */
  'host.reply': appMethod(
    z.strictObject({
      requestId: z.string().min(1).max(64),
      ok: z.boolean(),
      value: z.unknown().optional(),
      code: z.string().max(64).optional(),
    }),
    z.strictObject({}),
  ),
  /** Something happened in the host (a notification was clicked, the window was hidden, ...). */
  'host.notice': appMethod(
    z.strictObject({ kind: z.string().min(1).max(64), data: jsonRecord }),
    z.strictObject({}),
  ),
} as const satisfies AppMethodMap;

const CORE_EVENTS = {
  'settings.changed': z.strictObject({
    key: settingKey,
    value: jsonRecord,
    projects: z.record(projectRoot, jsonRecord),
  }),
  /** An agent changed settings the window keeps its own copy of, with the user's approval. */
  'settings.outside': z.strictObject({ area: z.enum(AGENT_SETTINGS_AREAS) }),
  /** Work for the desktop host. The shell handles it and never forwards it to the webview. */
  'host.request': z.strictObject({
    requestId: z.string().min(1).max(64),
    kind: z.string().min(1).max(64),
    args: jsonRecord,
  }),
} as const satisfies AppEventMap;

export const APP_METHODS = {
  ...CORE_METHODS,
  ...AGENTS_METHODS,
  ...APPEARANCE_METHODS,
  ...AUTOMATIONS_METHODS,
  ...BACKGROUND_METHODS,
  ...BACKUP_METHODS,
  ...BROWSER_METHODS,
  ...COMMANDS_METHODS,
  ...COMPACTION_METHODS,
  ...COMPUTER_METHODS,
  ...GITHUB_METHODS,
  ...IMPORT_METHODS,
  ...DRAFTS_METHODS,
  ...INTEGRATIONS_METHODS,
  ...MCP_METHODS,
  ...NOTIFICATIONS_METHODS,
  ...PLUGINS_METHODS,
  ...PROFILES_METHODS,
  ...PROJECT_METHODS,
  ...PROVIDERS_METHODS,
  ...SKILLS_METHODS,
  ...SNIPPETS_METHODS,
  ...UPDATES_METHODS,
  ...USAGE_METHODS,
} as const satisfies AppMethodMap;

export const APP_EVENTS = {
  ...CORE_EVENTS,
  ...AGENTS_EVENTS,
  ...APPEARANCE_EVENTS,
  ...AUTOMATIONS_EVENTS,
  ...BACKGROUND_EVENTS,
  ...BACKUP_EVENTS,
  ...BROWSER_EVENTS,
  ...COMMANDS_EVENTS,
  ...COMPACTION_EVENTS,
  ...COMPUTER_EVENTS,
  ...GITHUB_EVENTS,
  ...IMPORT_EVENTS,
  ...DRAFTS_EVENTS,
  ...INTEGRATIONS_EVENTS,
  ...MCP_EVENTS,
  ...NOTIFICATIONS_EVENTS,
  ...PLUGINS_EVENTS,
  ...PROFILES_EVENTS,
  ...PROJECT_EVENTS,
  ...PROVIDERS_EVENTS,
  ...SKILLS_EVENTS,
  ...SNIPPETS_EVENTS,
  ...UPDATES_EVENTS,
  ...USAGE_EVENTS,
} as const satisfies AppEventMap;

export const APP_SETTINGS = {
  ...AGENTS_SETTINGS,
  ...APPEARANCE_SETTINGS,
  ...AUTOMATIONS_SETTINGS,
  ...BACKGROUND_SETTINGS,
  ...BACKUP_SETTINGS,
  ...BROWSER_SETTINGS,
  ...COMMANDS_SETTINGS,
  ...COMPACTION_SETTINGS,
  ...COMPUTER_SETTINGS,
  ...GITHUB_SETTINGS,
  ...IMPORT_SETTINGS,
  ...DRAFTS_SETTINGS,
  ...INTEGRATIONS_SETTINGS,
  ...MCP_SETTINGS,
  ...NOTIFICATIONS_SETTINGS,
  ...PLUGINS_SETTINGS,
  ...PROFILES_SETTINGS,
  ...PROJECT_SETTINGS,
  ...PROVIDERS_SETTINGS,
  ...SKILLS_SETTINGS,
  ...SNIPPETS_SETTINGS,
  ...UPDATES_SETTINGS,
  ...USAGE_SETTINGS,
} as const satisfies AppSettingMap;

export type AppMethodName = keyof typeof APP_METHODS;
export type AppMethodParams<M extends AppMethodName> = z.input<(typeof APP_METHODS)[M]['params']>;
export type AppMethodArgs<M extends AppMethodName> = z.output<(typeof APP_METHODS)[M]['params']>;
export type AppMethodResult<M extends AppMethodName> = z.output<(typeof APP_METHODS)[M]['result']>;

export type AppEventTopic = keyof typeof APP_EVENTS;
export type AppEventData<T extends AppEventTopic> = z.output<(typeof APP_EVENTS)[T]>;

export type AppSettingKey = keyof typeof APP_SETTINGS;
export type AppSettingValue<K extends AppSettingKey> =
  (typeof APP_SETTINGS)[K] extends AppSettingDef<infer S> ? z.output<S> : never;

export interface StoredAppSetting {
  readonly value: Readonly<Record<string, unknown>>;
  readonly projects: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}

/** `text` without the `char`s at its end. A loop, since `/x+$/` gets slow on long runs of `x`. */
function trimEnd(text: string, char: string): string {
  let end = text.length;
  while (end > 0 && text[end - 1] === char) end -= 1;
  return text.slice(0, end);
}

/** The stored spelling of a project root, so `C:\Repo` and `c:/repo/` are one project. */
export function projectScope(root: string, stored?: StoredAppSetting): string {
  const projects = stored?.projects ?? {};
  if (Object.hasOwn(projects, root)) return root;
  const norm = (path: string) => {
    const flat = trimEnd(path.replaceAll('/', '\\'), '\\');
    return /^[a-z]:|^\\\\/i.test(path) ? flat.toLowerCase() : trimEnd(path, '/');
  };
  const wanted = norm(root);
  return Object.keys(projects).find((known) => norm(known) === wanted) ?? root;
}

/** The definition of a key, typed for generic code. */
export function appSettingDef(key: AppSettingKey): AppSettingDef {
  return (APP_SETTINGS as AppSettingMap)[key] as AppSettingDef;
}

/**
 * The value in effect: stored fields over the defaults, then the project's own fields. A field that no longer
 * parses falls back alone, so one bad or outdated field never resets the rest.
 */
export function resolveAppSetting<K extends AppSettingKey>(
  key: K,
  stored: StoredAppSetting | undefined,
  project?: string | null,
): AppSettingValue<K> {
  const def = appSettingDef(key);
  const own = project ? stored?.projects[projectScope(project, stored)] : undefined;
  const allowed = Object.fromEntries(
    Object.entries(own ?? {}).filter(([field]) => def.projectFields.includes(field)),
  );
  const defaults = def.defaults as Record<string, unknown>;
  let current = defaults;
  for (const layer of [stored?.value ?? {}, allowed]) {
    const whole = def.schema.safeParse({ ...current, ...layer });
    if (whole.success) {
      current = whole.data as Record<string, unknown>;
      continue;
    }
    for (const [field, value] of Object.entries(layer)) {
      const one = def.schema.safeParse({ ...current, [field]: value });
      if (one.success) current = one.data as Record<string, unknown>;
    }
  }
  return (def.upgrade ? def.upgrade(current) : current) as AppSettingValue<K>;
}
