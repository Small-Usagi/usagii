/**
 * State for the Subagents mock. The built-in roles, limits, tools and hook events are the real ones from
 * `@usagii/shared`; the repo scan is faked. A role's model is a `HarnessModelField` string.
 */
import {
  type AgentHookAction,
  type AgentHookEvent,
  DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS,
  DEFAULT_SUBAGENT_PROFILES,
  isSubagentInheritHarnessId,
  SUBAGENT_SHELL_TOOL_IDS,
  SUBAGENT_WRITE_TOOL_IDS,
  type SubagentColorId,
  type SubagentIconId,
  type SubagentProfile,
  type SubagentToolPolicy,
  type SubagentWorkspaceMode,
} from '@usagii/shared';
import { createStore } from 'solid-js';

export const MAX_ROLES = 16;

export interface RoleHook {
  readonly id: string;
  event: AgentHookEvent;
  action: AgentHookAction;
  /** Empty means every tool or file. */
  matcher: string;
  command: string;
  seconds: number;
}

export interface Looks {
  icon: SubagentIconId;
  color: SubagentColorId;
}

export interface MockRole extends Looks {
  readonly id: string;
  readonly builtin: boolean;
  /** The repo file it was imported from. */
  readonly source?: string;
  /** Goes up on a reset, so fields drop what was being typed. */
  revision: number;
  on: boolean;
  name: string;
  description: string;
  /** Runs on the chat's harness; `model` is then only remembered. */
  sameModel: boolean;
  model: string;
  backups: { readonly id: string; model: string }[];
  workspace: SubagentWorkspaceMode;
  steps: number;
  instructions: string;
  /** For every tool without a rule of its own. */
  rest: SubagentToolPolicy;
  /** Only the tools that differ from `rest`. */
  tools: Record<string, SubagentToolPolicy>;
  hooks: RoleHook[];
}

const LOOKS: Record<string, { icon: SubagentIconId; color: SubagentColorId }> = {
  explore: { icon: 'compass', color: 'honey' },
  implement: { icon: 'code', color: 'sky' },
  review: { icon: 'pr', color: 'violet' },
  verify: { icon: 'checks', color: 'emerald' },
};

const HOOK_SAMPLES: Record<string, RoleHook[]> = {
  implement: [
    {
      id: 'lint',
      event: 'onFileMutated',
      action: 'auto-fix',
      matcher: 'src/**',
      command: 'bun run lint --fix',
      seconds: 30,
    },
    {
      id: 'test',
      event: 'onTurnCompleted',
      action: 'command',
      matcher: '',
      command: 'bun test',
      seconds: 120,
    },
  ],
};

function builtinRole(profile: SubagentProfile): MockRole {
  const sameModel = isSubagentInheritHarnessId(profile.harnessId);
  return {
    id: profile.id,
    builtin: true,
    revision: 0,
    on: true,
    name: profile.name,
    description: profile.role,
    ...(LOOKS[profile.id] ?? { icon: 'bot', color: 'slate' }),
    sameModel,
    model: sameModel ? '' : `${profile.harnessId}|||${profile.reasoningEffort}`,
    backups: [],
    workspace: profile.workspaceMode,
    steps: profile.maxTurns,
    instructions: '',
    // Built-in roles list every tool and deny what they don't need; here that is one default plus the exceptions.
    rest: 'deny',
    tools: Object.fromEntries(
      Object.entries(profile.toolPolicies ?? {}).filter(([, policy]) => policy !== 'deny'),
    ),
    hooks: (HOOK_SAMPLES[profile.id] ?? []).map((hook) => ({ ...hook })),
  };
}

/** Tools a read-only role can never use, whatever its rules say. */
export const CHANGING_TOOLS: ReadonlySet<string> = new Set<string>([
  ...SUBAGENT_WRITE_TOOL_IDS,
  ...SUBAGENT_SHELL_TOOL_IDS,
]);

export interface RepoAgent {
  readonly path: string;
  readonly folder: string;
  readonly role: Pick<
    MockRole,
    'id' | 'name' | 'description' | 'icon' | 'color' | 'workspace' | 'hooks'
  >;
  readonly notes: readonly string[];
}

export const REPO_AGENTS: readonly RepoAgent[] = [
  {
    path: '.usagii/agents/docs-writer.md',
    folder: '.usagii',
    role: {
      id: 'docs-writer',
      name: 'Docs writer',
      description: 'Writes and updates the project documentation',
      icon: 'layers',
      color: 'coral',
      workspace: 'worktree',
      hooks: [],
    },
    notes: [],
  },
  {
    path: '.claude/agents/review.md',
    folder: '.claude',
    role: {
      id: 'review',
      name: 'Review',
      description: 'Reviews changes against the team checklist',
      icon: 'pr',
      color: 'violet',
      workspace: 'read_only',
      hooks: [],
    },
    notes: ['Has no model, so it uses the same one as the chat.'],
  },
  {
    path: '.cursor/agents/release-check.md',
    folder: '.cursor',
    role: {
      id: 'release-check',
      name: 'Release check',
      description: 'Makes sure a release is ready to ship',
      icon: 'shield',
      color: 'rose',
      workspace: 'inherit',
      hooks: [
        {
          id: 'build',
          event: 'onTurnCompleted',
          action: 'command',
          matcher: '',
          command: 'bun run build',
          seconds: 300,
        },
      ],
    },
    notes: [],
  },
];
export const UNREADABLE_AGENTS = [
  { path: '.opencode/agents/old.md', reason: 'The settings at the top are not valid.' },
];

export function createSubagentMock() {
  const [state, setState] = createStore({
    on: DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS.enableSubagents,
    limit: DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS.maxConcurrency,
    roles: DEFAULT_SUBAGENT_PROFILES.map(builtinRole),
  });
  const blank = (id: string, name: string): MockRole => ({
    id,
    builtin: false,
    revision: 0,
    on: true,
    name,
    description: '',
    icon: 'sparkles',
    color: 'amber',
    sameModel: true,
    model: '',
    backups: [],
    workspace: 'read_only',
    steps: 10,
    instructions: '',
    rest: 'inherit',
    tools: {},
    hooks: [],
  });
  return {
    state,
    set: (patch: Partial<{ on: boolean; limit: number }>) =>
      setState((draft) => {
        Object.assign(draft, patch);
      }),
    edit: (id: string, change: (role: MockRole) => void) =>
      setState((draft) => {
        const role = draft.roles.find((entry) => entry.id === id);
        if (role) change(role);
      }),
    /** Returns the new role's id. */
    add: (): string => {
      let number = 1;
      while (state.roles.some((role) => role.id === `custom-${number}`)) number += 1;
      const id = `custom-${number}`;
      setState((draft) => {
        draft.roles.push(blank(id, number === 1 ? 'New role' : `New role ${number}`));
      });
      return id;
    },
    remove: (id: string) =>
      setState((draft) => {
        draft.roles = draft.roles.filter((role) => role.id !== id);
      }),
    reset: (id: string) =>
      setState((draft) => {
        const index = draft.roles.findIndex((role) => role.id === id);
        const before = draft.roles[index];
        const profile = DEFAULT_SUBAGENT_PROFILES.find((entry) => entry.id === id);
        if (before && profile)
          draft.roles[index] = { ...builtinRole(profile), revision: before.revision + 1 };
      }),
    importRoles: (agents: readonly RepoAgent[]) =>
      setState((draft) => {
        for (const agent of agents) {
          const index = draft.roles.findIndex((role) => role.id === agent.role.id);
          const role: MockRole = {
            ...blank(agent.role.id, agent.role.name),
            ...agent.role,
            hooks: agent.role.hooks.map((hook) => ({ ...hook })),
            builtin: draft.roles[index]?.builtin ?? false,
            source: agent.path,
          };
          if (index < 0) draft.roles.push(role);
          else draft.roles[index] = role;
        }
      }),
  };
}

export type SubagentMockApi = ReturnType<typeof createSubagentMock>;
