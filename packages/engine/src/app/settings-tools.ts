import {
  AGENT_SETTINGS_AREAS,
  type AgentSettingsArea,
  type AppearanceSettings,
  type AppearanceState,
  type AppSettingKey,
  agentSchema,
  appearanceSettingsSchema,
  appSettingDef,
  BUILTIN_AGENTS,
  DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS,
  newAgent,
  type SettingsChange,
  type SettingsChangeRow,
  SUBAGENT_INHERIT_HARNESS_ID,
  type SubagentOrchestrationSettings,
  subagentOrchestrationSettingsSchema,
} from '@usagii/shared';
import { z } from 'zod';
import { type McpRelayServer, type McpRelaySession, mcpRelayEntry } from '../mcp/relay';
import { rpcSession } from '../mcp/rpc-session';
import type { McpTurn, McpTurnInput } from '../mcp/service';
import type { AppSettingsService } from './settings';

/** The name agents see in front of the tools. Users' own servers can't take it. */
export const SETTINGS_SERVER = 'usagii-settings';
/** The user has to read all of a change, so a huge one is refused instead of cut. */
const MAX_CHANGE_CHARS = 60_000;

type Doc = Record<string, unknown>;

/** What the engine knows about one area besides its schema. */
interface AreaDef {
  readonly about: string;
  /** Fields that decide what agents may do; `all` for every one. */
  readonly access: readonly string[] | 'all';
  /** Fields that hold named entries: a change names only those it is about, and `null` removes one. */
  readonly entries?: readonly string[];
  /** Fields agents don't get. */
  readonly hidden?: readonly string[];
  /** The field with a list of agents or subagents, changed one at a time with `item`. */
  readonly list?: 'agents' | 'profiles';
}

const AREAS: Readonly<Record<AgentSettingsArea, AreaDef>> = {
  appearance: {
    about: 'Theme, fonts, sizes, motion, language, time format, and how chats look and scroll.',
    access: [],
  },
  notifications: {
    about: 'When to notify, about what, and sounds.',
    access: [],
    entries: ['events'],
  },
  browser: {
    about: 'Screen size of new browser tabs, and what agents may do in the browser.',
    access: ['agentControl', 'agentPasswords', 'agentResize'],
    hidden: ['homepage', 'playwrightEnabled'],
  },
  agents: {
    about:
      'The agents the user picks under the message box: name, icon, model, instructions, read-only, tools. defaultId is what new sessions start with.',
    access: ['readOnly', 'subagents', 'blockedRoles', 'toolPolicies'],
    entries: ['toolPolicies'],
    list: 'agents',
  },
  subagents: {
    about:
      'Subagents on or off, how many run at once, and each role: when to use it, model, instructions, workspace, tools, hooks.',
    access: [
      'enableSubagents',
      'enabled',
      'toolPolicies',
      'hooks',
      'workspaceMode',
      'sandboxPolicy',
      'approvalMode',
      'roleKind',
    ],
    entries: ['toolPolicies'],
    list: 'profiles',
  },
  project: {
    about:
      "What this chat's project does differently from the app: agent, model, permission, sending, context, subagents. null follows the app. icon and color are its look in the session list.",
    access: ['permission', 'subagents', 'roles'],
    entries: ['agents', 'roles'],
  },
  skills: {
    about: 'Skills on or off (by name), and the group each one stands in.',
    access: [],
    entries: ['enabled', 'projectEnabled', 'groups'],
    hidden: ['instructed'],
  },
  updates: { about: 'Whether Usagii looks for updates, and the channel.', access: [] },
  backup: {
    about: 'How often backups run, how many are kept, and their folder.',
    access: ['folder'],
  },
  computer: { about: "Whether agents may use other apps' windows, and which.", access: 'all' },
  mcp: {
    about: 'Which MCP servers and integrations are on (by id).',
    access: 'all',
    entries: ['enabled', 'projectEnabled'],
  },
  plugins: {
    about: 'Which plugins are on (by id).',
    access: 'all',
    entries: ['enabled', 'projectEnabled'],
  },
};

const changeArgs = z.strictObject({
  area: z.enum(AGENT_SETTINGS_AREAS),
  action: z.enum(['set', 'add', 'remove']).default('set'),
  item: z.string().min(1).max(64).optional(),
  project: z.boolean().default(false),
  set: z.record(z.string().max(128), z.unknown()).default({}),
});
type ChangeArgs = z.output<typeof changeArgs>;

const AREA = { type: 'string', enum: AGENT_SETTINGS_AREAS };
const TOOLS = [
  {
    name: 'read',
    description:
      'Reads the settings of Usagii, the app this chat runs in. Without area: what there is. With area: its values and what each field accepts. With item: one agent or subagent, by id. Read an area before you change it.',
    inputSchema: {
      type: 'object',
      properties: { area: AREA, item: { type: 'string' }, project: { type: 'boolean' } },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'change',
    description:
      'Asks the user to change settings of Usagii, and waits for the answer. The user sees every value before and after on a card and allows or rejects it. Only for changes the user asked for.',
    inputSchema: {
      type: 'object',
      properties: {
        area: AREA,
        item: {
          type: 'string',
          description: 'Id of the agent or subagent. Leave out for settings of the area itself.',
        },
        action: {
          type: 'string',
          enum: ['set', 'add', 'remove'],
          description: 'add and remove are for agents and subagents. Default: set.',
        },
        project: {
          type: 'boolean',
          description: "true: only for this chat's project, for the fields read lists as such.",
        },
        set: { type: 'object', description: 'Only the fields to change, with their new values.' },
      },
      required: ['area'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
] as const;

/** An answer to the agent that ends the call. */
class Refusal extends Error {}

export interface SettingsToolsDeps {
  readonly settings: Pick<AppSettingsService, 'get' | 'patch'>;
  readonly appearance: {
    getState(): Promise<AppearanceState>;
    updateSettings(settings: AppearanceSettings): Promise<AppearanceState>;
  };
  readonly subagents: {
    getSettings(): Promise<{ readonly settings: SubagentOrchestrationSettings }>;
    updateSettings(
      mutate: (current: SubagentOrchestrationSettings) => SubagentOrchestrationSettings,
    ): Promise<SubagentOrchestrationSettings>;
  };
  /** The project a chat's folder belongs to. */
  readonly owner: (root: string) => Promise<string>;
  readonly names: (
    area: 'mcp' | 'plugins',
  ) => Promise<readonly { readonly id: string; readonly name: string }[]>;
  readonly relay: Pick<McpRelayServer, 'open' | 'listen' | 'pipeName'>;
  /** The window keeps its own copy of these areas and has to load them again. */
  readonly onOutsideChange: (area: AgentSettingsArea) => void;
}

interface Plan {
  readonly change: SettingsChange;
  /** The fields to write. */
  readonly patch: Doc;
}

/**
 * @primitive SettingsTools
 * @invariants
 * - The tools (`usagii-settings`: `read`, `change`) an agent uses for Usagii's own settings. A read-only chat only
 *   gets `read`.
 * - Every change waits for the user on an approval card with all values before and after, whatever the chat's
 *   permissions and earlier answers. Fields that decide what agents may do are marked with `access`.
 * - What is written is what was shown: the change is worked out again after the answer, and refused when it differs.
 * - Only the areas in `AGENT_SETTINGS_AREAS`. Keys, sign-ins, passwords, and adding MCP servers or plugins are out of
 *   reach: no area holds them.
 * @consumers `DurableChatService`, `packages/engine/test/settings-tools.test.ts`
 */
export class SettingsTools {
  private writes: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: SettingsToolsDeps) {}

  /** Whether a turn that starts now can get the tools. */
  async isOn(): Promise<boolean> {
    await this.deps.relay.listen();
    return true;
  }

  openTurn(input: McpTurnInput): McpTurn {
    const { relay } = this.deps;
    const over = new AbortController();
    const handle = relay.open(() => this.session(input, over.signal));
    return {
      entries: [
        mcpRelayEntry({ name: SETTINGS_SERVER, pipeName: relay.pipeName, token: handle.token }),
      ],
      asksItself: (title) =>
        new RegExp(`^(?:mcp__${SETTINGS_SERVER}__|${SETTINGS_SERVER}[_./:]+ ?)[\\w.-]+$`, 'i').test(
          title.trim(),
        ),
      close: () => {
        handle.close();
        over.abort();
      },
    };
  }

  private session(input: McpTurnInput, over: AbortSignal): McpRelaySession {
    return rpcSession({
      name: 'Usagii settings',
      tools: async () => TOOLS.filter((tool) => tool.annotations.readOnlyHint || !input.readOnly),
      call: async (name, args, signal) => {
        try {
          if (await input.refuses(`mcp__${SETTINGS_SERVER}__${name}`, { ...args })) {
            throw new Refusal('The user does not allow this tool.');
          }
          if (name === 'read') return text(await this.read(args, input.root));
          if (name !== 'change') throw new Refusal(`There is no tool named ${name}.`);
          if (input.readOnly) throw new Refusal('This chat is read-only.');
          return text(await this.change(args, input, AbortSignal.any([signal, over])));
        } catch (error) {
          if (!(error instanceof Refusal)) {
            console.error(
              `usagii-engine: settings tool failed: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
          return {
            isError: true,
            ...text(error instanceof Refusal ? error.message : 'This did not work.'),
          };
        }
      },
    });
  }

  private async read(args: Doc, root: string | null): Promise<string> {
    if (args.area === undefined) {
      return Object.entries(AREAS)
        .map(([id, { about }]) => `${id}: ${about}`)
        .join('\n');
    }
    const parsed = changeArgs.pick({ area: true, item: true, project: true }).safeParse(args);
    if (!parsed.success) throw new Refusal(problems(parsed.error));
    const { area, item, project } = parsed.data;
    const def = AREAS[area];
    const doc = await this.load(area, await this.scope(area, project, root));
    const { fields, itemFields } = schemasOf(area);
    if (item !== undefined) {
      const found = def.list && itemsOf(doc, def.list).find(({ id }) => id === item);
      if (!found || !itemFields) throw new Refusal(`There is no ${item} in ${area}.`);
      return JSON.stringify({ values: found, accepts: describe(itemFields) });
    }
    const values = Object.fromEntries(
      Object.keys(fields.shape)
        .filter((field) => field !== def.list && !def.hidden?.includes(field))
        .map((field) => [field, doc[field]]),
    );
    const own = settingKey(area) ? appSettingDef(settingKey(area) as AppSettingKey) : undefined;
    return JSON.stringify({
      values,
      accepts: describe(fields, Object.keys(values)),
      ...(area !== 'project' && own?.projectFields.length
        ? { fieldsForOneProject: own.projectFields }
        : {}),
      ...(def.list
        ? {
            items: itemsOf(doc, def.list).map(({ id, name, on, enabled, role, description }) => ({
              id,
              name,
              on: on ?? enabled ?? true,
              about: role ?? description,
            })),
          }
        : {}),
      ...(area === 'mcp' || area === 'plugins'
        ? { known: (await this.deps.names(area)).map(({ id, name }) => ({ id, name })) }
        : {}),
      ...(area === 'appearance'
        ? {
            importedThemes: (await this.deps.appearance.getState()).themes.map(
              ({ themeId, label }) => ({ themeId, label }),
            ),
          }
        : {}),
    });
  }

  private async change(raw: Doc, input: McpTurnInput, signal: AbortSignal): Promise<string> {
    const parsed = changeArgs.safeParse(raw);
    if (!parsed.success) throw new Refusal(problems(parsed.error));
    const args = parsed.data;
    const scope = await this.scope(args.area, args.project, input.root);
    const { change } = await this.plan(args, scope);
    if (change.rows.length === 0 && change.action === 'set') return 'It is already set like that.';
    const yes = await input.ask(
      {
        toolKey: `mcp__${SETTINGS_SERVER}__change`,
        title: titleOf(change),
        force: true,
        change,
      },
      signal,
    );
    if (!yes) throw new Refusal('The user did not allow this. Do not ask again on your own.');
    const run = this.writes.then(async () => {
      signal.throwIfAborted();
      const again = await this.plan(args, scope);
      if (JSON.stringify(again.change) !== JSON.stringify(change)) {
        throw new Refusal('These settings changed in the meantime. Read them again.');
      }
      await this.store(args.area, again.patch, scope);
    });
    this.writes = run.catch(() => undefined);
    await run;
    return 'The user allowed it, and it is changed.';
  }

  /** The project a change is for, or `null` for the whole app. */
  private async scope(
    area: AgentSettingsArea,
    project: boolean,
    root: string | null,
  ): Promise<string | null> {
    if (area !== 'project' && !project) return null;
    if (!root) throw new Refusal('This chat is not in a project.');
    return this.deps.owner(root);
  }

  private async load(area: AgentSettingsArea, project: string | null): Promise<Doc> {
    if (area === 'appearance') return { ...(await this.deps.appearance.getState()).settings };
    if (area === 'subagents') return { ...(await this.deps.subagents.getSettings()).settings };
    return { ...((await this.deps.settings.get(area, project)) as Doc) };
  }

  private async store(area: AgentSettingsArea, patch: Doc, project: string | null): Promise<void> {
    if (area === 'appearance') {
      const { settings } = await this.deps.appearance.getState();
      await this.deps.appearance.updateSettings({ ...settings, ...patch });
      this.deps.onOutsideChange(area);
    } else if (area === 'subagents') {
      await this.deps.subagents.updateSettings((current) => ({ ...current, ...patch }));
      this.deps.onOutsideChange(area);
    } else {
      await this.deps.settings.patch(area, patch as never, project);
    }
  }

  private async plan(args: ChangeArgs, project: string | null): Promise<Plan> {
    const { area, action, item, set } = args;
    const def = AREAS[area];
    const { fields, itemFields } = schemasOf(area);
    const doc = await this.load(area, project);
    const change = { area, action, project: project !== null };
    if (item === undefined && action === 'set') {
      const own = settingKey(area) ? appSettingDef(settingKey(area) as AppSettingKey) : undefined;
      for (const field of Object.keys(set)) {
        if (field === def.list) throw new Refusal(`Change ${field} one at a time, with item.`);
        if (!Object.hasOwn(fields.shape, field) || def.hidden?.includes(field)) {
          throw new Refusal(`${area} has no field ${field}.`);
        }
        if (project && !own?.projectFields.includes(field)) {
          throw new Refusal(`${field} can't be set for one project.`);
        }
      }
      const next = merge(doc, set, def);
      const whole = fields.safeParse(next);
      if (!whole.success) throw new Refusal(problems(whole.error));
      const patch = Object.fromEntries(
        Object.keys(set).map((field) => [field, (whole.data as Doc)[field]]),
      );
      const known =
        area === 'mcp' || area === 'plugins'
          ? new Map((await this.deps.names(area)).map(({ id, name }) => [id, name]))
          : undefined;
      if (known) {
        const unknown = Object.values(set)
          .flatMap((entries) => Object.keys(entries as Doc))
          .find((id) => !known.has(id));
        if (unknown) throw new Refusal(`There is no ${unknown} in ${area}.`);
      }
      return { patch, change: { ...change, rows: rowsOf(doc, patch, def, known) } };
    }

    if (!def.list || !itemFields) throw new Refusal(`${area} has no items.`);
    if (project) throw new Refusal(`${area} can't be changed for one project. Use area project.`);
    const items = itemsOf(doc, def.list);
    const current = items.find(({ id }) => id === item);
    const save = (next: readonly Doc[], rows: SettingsChangeRow[], name: string): Plan => {
      const patch = { [def.list as string]: next };
      const whole = fields.safeParse({ ...doc, ...patch });
      if (!whole.success) throw new Refusal(problems(whole.error));
      return { patch, change: { ...change, item: name, rows } };
    };
    if (action === 'add') {
      if (item !== undefined && !/^[a-z0-9][a-z0-9-]{0,63}$/.test(item)) {
        throw new Refusal('An id uses small letters, numbers and dashes.');
      }
      const name = typeof set.name === 'string' ? set.name.trim() : '';
      if (!item || !name) throw new Refusal('Give a new item id, and a name in set.');
      if (current) throw new Refusal(`${item} exists already. Use action set.`);
      const blank = blankItem(area, item, name);
      const made = checked(itemFields, merge(blank, set, def), item);
      const patch = Object.fromEntries(Object.keys(set).map((field) => [field, made[field]]));
      return save([...items, made], rowsOf({}, patch, def), name);
    }
    if (!current || item === undefined) throw new Refusal(`There is no ${item} in ${area}.`);
    const name = String(current.name);
    if (action === 'remove') {
      if (builtInIds(area).has(item)) {
        throw new Refusal(`${name} comes with Usagii and can only be switched off.`);
      }
      return save(
        items.filter((other) => other !== current),
        [],
        name,
      );
    }
    const next = checked(itemFields, merge(current, set, def), item);
    const patch = Object.fromEntries(Object.keys(set).map((field) => [field, next[field]]));
    return save(
      items.map((other) => (other === current ? next : other)),
      rowsOf(current, patch, def),
      name,
    );
  }
}

const text = (value: string) => ({ content: [{ type: 'text' as const, text: value }] });

const problems = (error: z.ZodError): string =>
  `Not accepted. ${error.issues
    .slice(0, 5)
    .map(({ path, message }) => `${path.join('.') || 'value'}: ${message}`)
    .join('; ')}`;

/** What fields accept, as JSON Schema; only the `shownFields` when given. */
const describe = (schema: z.ZodType, shownFields?: readonly string[]): object => {
  const { $schema: _, ...rest } = z.toJSONSchema(schema, {
    io: 'output',
    unrepresentable: 'any',
  });
  if (!shownFields) return rest;
  const { required: _required, ...whole } = rest;
  return {
    ...whole,
    properties: Object.fromEntries(
      Object.entries(rest.properties ?? {}).filter(([field]) => shownFields.includes(field)),
    ),
  };
};

const settingKey = (area: AgentSettingsArea): AppSettingKey | null =>
  area === 'appearance' || area === 'subagents' ? null : area;

/** The fields of an area, and of one agent or subagent in it. */
function schemasOf(area: AgentSettingsArea): {
  readonly fields: z.ZodObject;
  readonly itemFields?: z.ZodObject;
} {
  if (area === 'appearance') return { fields: appearanceSettingsSchema };
  if (area === 'subagents') return SUBAGENT_FIELDS;
  const fields = appSettingDef(area).schema as unknown as z.ZodObject;
  return area === 'agents' ? { fields, itemFields: agentSchema } : { fields };
}

const itemsOf = (doc: Doc, list: 'agents' | 'profiles'): readonly Doc[] =>
  (doc[list] ?? []) as readonly Doc[];

const builtInIds = (area: AgentSettingsArea): ReadonlySet<string> =>
  new Set(
    (area === 'agents' ? BUILTIN_AGENTS : DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS.profiles).map(
      ({ id }) => id,
    ),
  );

/** A new one starts out like one added in Settings. */
const blankItem = (area: AgentSettingsArea, id: string, name: string): Doc =>
  area === 'agents'
    ? { ...newAgent(id, name) }
    : {
        id,
        name,
        role: name,
        icon: 'sparkles',
        color: 'amber',
        harnessId: SUBAGENT_INHERIT_HARNESS_ID,
        providerId: 'default',
        modelId: 'default',
        reasoningEffort: 'default',
        workspaceMode: 'read_only',
        maxTurns: 10,
      };

/** The item after the change, with the same id. */
function checked(schema: z.ZodObject, next: Doc, id: string): Doc {
  if (next.id !== id) throw new Refusal("An id can't be changed.");
  const parsed = schema.safeParse(next);
  if (!parsed.success) throw new Refusal(problems(parsed.error));
  return parsed.data;
}

const isDoc = (value: unknown): value is Doc =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** `set` over `doc`. In fields with named entries only the named ones change. */
function merge(doc: Doc, set: Doc, def: AreaDef): Doc {
  const next = { ...doc };
  for (const [field, value] of Object.entries(set)) {
    if (!def.entries?.includes(field)) {
      next[field] = value;
      continue;
    }
    if (!isDoc(value)) throw new Refusal(`${field} takes an object.`);
    next[field] = Object.fromEntries(
      Object.entries({ ...((doc[field] as Doc | undefined) ?? {}), ...value }).filter(
        ([, entry]) => entry !== null,
      ),
    );
  }
  return next;
}

/** Every difference, in the words of the card. */
function rowsOf(
  before: Doc,
  patch: Doc,
  def: AreaDef,
  names?: ReadonlyMap<string, string>,
): SettingsChangeRow[] {
  const rows: SettingsChangeRow[] = [];
  for (const [field, after] of Object.entries(patch)) {
    const access = def.access === 'all' || def.access.includes(field);
    const add = (was: unknown, now: unknown, name?: string) => {
      if (JSON.stringify(was) === JSON.stringify(now)) return;
      rows.push({
        field,
        ...(name ? { name: name.slice(0, 160) } : {}),
        before: shown(was),
        after: shown(now),
        access,
      });
    };
    if (!def.entries?.includes(field)) {
      add(before[field], after);
      continue;
    }
    const [was, now] = [(before[field] ?? {}) as Doc, (after ?? {}) as Doc];
    // Everything in a list of switches is on until it is switched off.
    const missing = field === 'enabled' ? true : undefined;
    for (const key of new Set([...Object.keys(was), ...Object.keys(now)])) {
      add(was[key] ?? missing, now[key] ?? missing, names?.get(key) ?? key);
    }
  }
  if (rows.length > 64 || JSON.stringify(rows).length > MAX_CHANGE_CHARS) {
    throw new Refusal('That is too much for one change. Split it.');
  }
  return rows;
}

function shown(value: unknown): boolean | string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'boolean' || typeof value === 'string') return value;
  if (Array.isArray(value) && value.every((entry) => typeof entry === 'string')) {
    return value.length > 0 ? value.join(', ') : null;
  }
  return typeof value === 'object' && Object.keys(value).length === 0
    ? null
    : JSON.stringify(value);
}

/** For notifications and the log; the card has its own words. */
function titleOf({ area, action, item }: SettingsChange): string {
  if (action === 'add') return `Add ${item} to ${area}`;
  if (action === 'remove') return `Delete ${item} from ${area}`;
  return `Change Usagii settings: ${item ?? area}`;
}

const SUBAGENT_FIELDS = subagentFields();

/** The schemas inside the ones that also read old saved data. */
function subagentFields(): { readonly fields: z.ZodObject; readonly itemFields: z.ZodObject } {
  const inner = (schema: unknown): z.ZodObject =>
    schema instanceof z.ZodPipe ? inner(schema.out) : (schema as z.ZodObject);
  const fields = inner(subagentOrchestrationSettingsSchema);
  const list = fields.shape.profiles;
  const array = (list instanceof z.ZodDefault ? list.unwrap() : list) as z.ZodArray;
  return { fields, itemFields: inner(array.element) };
}
