/**
 * State for the Agents mock: who you talk to, picked under the message box. The app has two fixed ones today
 * (`presetId: 'builder' | 'reviewer'`), Reviewer being the read-only one; adding and editing them is new.
 */
import type { SubagentToolPolicy } from '@usagii/shared';
import { createStore } from 'solid-js';
import type { ToolRules } from './RoleTools';
import type { Looks } from './subagent-mock';

export interface MockAgent extends Looks, ToolRules {
  readonly id: string;
  readonly builtin: boolean;
  /** Goes up on a reset, so fields drop what was being typed. */
  revision: number;
  on: boolean;
  name: string;
  /** A word or two at the end of its row in the menu. */
  note: string;
  description: string;
  /** Leaves the chat's model alone; `model` is then only remembered. */
  sameModel: boolean;
  model: string;
  readOnly: boolean;
  instructions: string;
  subagents: boolean;
  /** Subagent roles it may not use. */
  blockedRoles: Record<string, boolean>;
  rest: SubagentToolPolicy;
}

const blank = (id: string, name: string): MockAgent => ({
  id,
  builtin: false,
  revision: 0,
  on: true,
  name,
  note: '',
  description: '',
  icon: 'sparkles',
  color: 'violet',
  sameModel: true,
  model: '',
  readOnly: false,
  instructions: '',
  subagents: true,
  blockedRoles: {},
  rest: 'inherit',
  tools: {},
});

const BUILTIN: Record<string, () => MockAgent> = {
  builder: () => ({
    ...blank('builder', 'Builder'),
    builtin: true,
    description: 'Plans, writes and tests code.',
    icon: 'code',
    color: 'honey',
  }),
  reviewer: () => ({
    ...blank('reviewer', 'Reviewer'),
    builtin: true,
    note: 'Audit',
    description: 'Looks for bugs and risks without changing anything.',
    icon: 'pr',
    color: 'emerald',
    readOnly: true,
    instructions: 'Review for defects and risks.',
  }),
};

export function createAgentMock() {
  const [state, setState] = createStore({
    defaultId: 'builder',
    agents: Object.values(BUILTIN).map((create) => create()),
  });
  const active = () => state.agents.filter((agent) => agent.on);
  return {
    state,
    /** The agents in the menu, in its order. There is always at least one. */
    active,
    /** What new sessions start with: `wanted` while it is in the menu, else the app's choice, else the first one. */
    startsWith: (wanted?: string, menu: readonly MockAgent[] = active()): string =>
      [wanted, state.defaultId].find((id) => menu.some((agent) => agent.id === id)) ??
      menu[0]?.id ??
      '',
    setDefault: (id: string) =>
      setState((draft) => {
        draft.defaultId = id;
      }),
    edit: (id: string, change: (agent: MockAgent) => void) =>
      setState((draft) => {
        const agent = draft.agents.find((entry) => entry.id === id);
        if (agent) change(agent);
      }),
    /** Puts `id` where `target` is. */
    move: (id: string, target: string) =>
      setState((draft) => {
        const from = draft.agents.findIndex((agent) => agent.id === id);
        const to = draft.agents.findIndex((agent) => agent.id === target);
        const [agent] = from < 0 || to < 0 ? [] : draft.agents.splice(from, 1);
        if (agent) draft.agents.splice(to, 0, agent);
      }),
    /** Returns the new agent's id. */
    add: (): string => {
      let number = 1;
      while (state.agents.some((agent) => agent.id === `agent-${number}`)) number += 1;
      const id = `agent-${number}`;
      setState((draft) => {
        draft.agents.push(blank(id, number === 1 ? 'New agent' : `New agent ${number}`));
      });
      return id;
    },
    remove: (id: string) =>
      setState((draft) => {
        draft.agents = draft.agents.filter((agent) => agent.id !== id);
      }),
    /** Keeps it on or off, and where it is in the menu. */
    reset: (id: string) =>
      setState((draft) => {
        const index = draft.agents.findIndex((agent) => agent.id === id);
        const before = draft.agents[index];
        const fresh = BUILTIN[id]?.();
        if (before && fresh)
          draft.agents[index] = { ...fresh, on: before.on, revision: before.revision + 1 };
      }),
  };
}

export type AgentMockApi = ReturnType<typeof createAgentMock>;
