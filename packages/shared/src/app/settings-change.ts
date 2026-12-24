import { z } from 'zod';

/** Parts of Settings an agent can read and ask to change. */
export const AGENT_SETTINGS_AREAS = [
  'appearance',
  'notifications',
  'browser',
  'agents',
  'subagents',
  'project',
  'skills',
  'updates',
  'backup',
  'computer',
  'mcp',
  'plugins',
] as const;
export type AgentSettingsArea = (typeof AGENT_SETTINGS_AREAS)[number];

const value = z.union([z.boolean(), z.string()]).nullable();

/** One changed setting, as the user is shown it. `null` stands for nothing set. */
export const settingsChangeRowSchema = z.strictObject({
  field: z.string().min(1).max(64),
  /** Which entry of a list of switches or rules. */
  name: z.string().min(1).max(160).optional(),
  before: value,
  after: value,
  /** It decides what agents may do. */
  access: z.boolean(),
});
export type SettingsChangeRow = z.output<typeof settingsChangeRowSchema>;

/** What an agent wants to change in Settings; the approval card shows all of it. */
export const settingsChangeSchema = z.strictObject({
  area: z.enum(AGENT_SETTINGS_AREAS),
  action: z.enum(['set', 'add', 'remove']),
  /** Name of the agent or subagent it is about. */
  item: z.string().min(1).max(80).optional(),
  /** Only for the chat's project. */
  project: z.boolean(),
  rows: z.array(settingsChangeRowSchema).max(64),
});
export type SettingsChange = z.output<typeof settingsChangeSchema>;
