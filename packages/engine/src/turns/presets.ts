import { type Agent, BUILTIN_AGENTS, newAgent } from '@usagii/shared';

/** An agent's id: `builder`, `reviewer`, or one the user made. */
export type PresetId = string;
export type Route = 'fake' | 'openrouter' | 'acp';

export interface PresetSnapshot {
  readonly id: PresetId;
  readonly instructions: string;
  readonly instructionsSha256: string;
  readonly mode: 'build' | 'review';
  readonly model: string;
  readonly permissions: 'chat-only';
  readonly maxSteps: 1;
  readonly tools: readonly never[];
  readonly delegation: readonly never[];
}

export const BUILDER_INSTRUCTIONS =
  'Answer as Builder. Provide practical implementation guidance in chat only.';
export const REVIEWER_INSTRUCTIONS =
  'Answer as Reviewer. Review for defects and risks in chat only.';

async function sha256(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

const cache = new Map<PresetId, Promise<PresetSnapshot>>();

/** Chat-only snapshot for `TurnService`; live chats use the agent's own settings. Returns a frozen snapshot; computed once per preset (exact UTF-8 hash). */
export function presetSnapshot(id: PresetId): Promise<PresetSnapshot> {
  const existing = cache.get(id);
  if (existing) return existing;
  const snapshot = (async (): Promise<PresetSnapshot> => {
    const instructions = id === 'reviewer' ? REVIEWER_INSTRUCTIONS : BUILDER_INSTRUCTIONS;
    return {
      id,
      instructions,
      instructionsSha256: await sha256(instructions),
      mode: id === 'reviewer' ? 'review' : 'build',
      model: 'fake-v1',
      permissions: 'chat-only',
      maxSteps: 1,
      tools: [],
      delegation: [],
    };
  })();
  cache.set(id, snapshot);
  return snapshot;
}

/** The agent as it comes with Usagii; an unknown one is a plain agent without instructions. */
export const builtinAgent = (id: PresetId): Agent =>
  BUILTIN_AGENTS.find((agent) => agent.id === id) ?? newAgent(id, id);

/** Model pinned to the route; openrouter uses the fixed direct model. */
export function modelForRoute(route: Route, harnessId?: string | null): string {
  if (route === 'openrouter') return 'openai/gpt-4.1-mini';
  if (route === 'acp') return harnessId ?? 'acp';
  return 'fake-v1';
}
