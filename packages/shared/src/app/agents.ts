import { z } from 'zod';
import { agentIdSchema } from '../model-controls';
import {
  SUBAGENT_MAX_INSTRUCTIONS_CHARS,
  subagentColorSchema,
  subagentIconSchema,
  subagentToolPolicySchema,
} from '../subagents';
import { type AppEventMap, type AppMethodMap, type AppSettingMap, appSetting } from './contract';
import { harnessModelChoiceSchema } from './model-choice';

export const AGENTS_MAX = 32;
export const AGENT_NOTE_MAX = 16;
/** The tool rule for every MCP server and integration without one of its own. */
export const ANY_SERVER_TOOL = 'mcp__*';

/** Who you talk to, picked under the message box. */
export const agentSchema = z.strictObject({
  id: agentIdSchema,
  /** In the menu. A chat that already uses an agent keeps it. */
  on: z.boolean(),
  name: z.string().trim().min(1).max(80),
  /** A word or two at the end of its row in the menu. */
  note: z.string().max(AGENT_NOTE_MAX),
  /** For the user only; the agent never sees it. */
  description: z.string().max(400),
  icon: subagentIconSchema,
  color: subagentColorSchema,
  /** The model a chat switches to when the agent is picked; `null` leaves the chat's model alone. */
  model: harnessModelChoiceSchema.nullable(),
  readOnly: z.boolean(),
  /** Added to every message, after the project's rules. */
  instructions: z.string().max(SUBAGENT_MAX_INSTRUCTIONS_CHARS),
  subagents: z.boolean(),
  /** Subagent roles it may not use. */
  blockedRoles: z.array(z.string().min(1).max(64)).max(64),
  /** What single tools may do; a missing one follows the chat's permissions. */
  toolPolicies: z
    .record(z.string().min(1).max(128), subagentToolPolicySchema)
    .refine((map) => Object.keys(map).length <= 128),
});
export type Agent = z.output<typeof agentSchema>;

export const newAgent = (id: string, name: string): Agent => ({
  id,
  on: true,
  name,
  note: '',
  description: '',
  icon: 'sparkles',
  color: 'violet',
  model: null,
  readOnly: false,
  instructions: '',
  subagents: true,
  blockedRoles: [],
  toolPolicies: {},
});

/** The agents Usagii comes with, as they are until changed. */
export const BUILTIN_AGENTS: readonly Agent[] = [
  { ...newAgent('builder', 'Build'), icon: 'code', color: 'honey' },
  {
    // The id is from when it was called Reviewer; saved chats and projects name it.
    ...newAgent('reviewer', 'Ask'),
    icon: 'compass',
    color: 'emerald',
    readOnly: true,
    instructions:
      'Answer questions and explain. Look things up in the project instead of guessing.',
  },
];

/** Builder and Reviewer as they were saved before they became Build and Ask. What the user changed stays. */
function renameBuiltins(settings: AgentsSettings): AgentsSettings {
  const [build, ask] = BUILTIN_AGENTS;
  return {
    ...settings,
    agents: settings.agents.map((agent) => {
      if (agent.id === 'builder' && agent.name === 'Builder' && build) {
        return { ...agent, name: build.name };
      }
      if (agent.id !== 'reviewer' || !ask) return agent;
      return {
        ...agent,
        ...(agent.name === 'Reviewer' ? { name: ask.name } : {}),
        ...(agent.icon === 'pr' ? { icon: ask.icon } : {}),
        ...(agent.note === 'Audit' ? { note: ask.note } : {}),
        ...(agent.instructions === 'Review for defects and risks.'
          ? { instructions: ask.instructions }
          : {}),
      };
    }),
  };
}

export const agentsSettingsSchema = z.strictObject({
  /** What new sessions start with, while it is in the menu. */
  defaultId: agentIdSchema,
  /** In the menu's order. */
  agents: z
    .array(agentSchema)
    .min(1)
    .max(AGENTS_MAX)
    .refine((agents) => new Set(agents.map((agent) => agent.id)).size === agents.length),
});
export type AgentsSettings = z.output<typeof agentsSettingsSchema>;

interface ProjectAgents {
  readonly agent: string | null;
  readonly agents: Readonly<Record<string, boolean>>;
}

/** The agents offered in a menu. A project that would leave it empty follows the app; the menu is never empty. */
export function agentMenu(settings: AgentsSettings, own?: ProjectAgents | null): readonly Agent[] {
  const { agents } = settings;
  const mine = agents.filter((agent) => own?.agents[agent.id] ?? agent.on);
  if (mine.length > 0) return mine;
  const app = agents.filter((agent) => agent.on);
  return app.length > 0 ? app : agents.slice(0, 1);
}

/** What a new session starts with: the project's agent, else the app's, else the first one in the menu. */
export function startAgent(settings: AgentsSettings, own?: ProjectAgents | null): string {
  const menu = agentMenu(settings, own);
  const wanted = [own?.agent, settings.defaultId].find((id) =>
    menu.some((agent) => agent.id === id),
  );
  return wanted ?? menu[0]?.id ?? 'builder';
}

/** Agents and their per-project choices: methods, events and settings on the app channel. */
export const AGENTS_METHODS = {} as const satisfies AppMethodMap;

export const AGENTS_EVENTS = {} as const satisfies AppEventMap;

export const AGENTS_SETTINGS = {
  agents: appSetting(
    agentsSettingsSchema,
    { defaultId: 'builder', agents: [...BUILTIN_AGENTS] },
    [],
    renameBuiltins,
  ),
} as const satisfies AppSettingMap;
