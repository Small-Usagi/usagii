import { z } from 'zod';

const switches = z.record(z.string().min(1).max(128), z.boolean());

/**
 * On/off choices for a list whose items come from disk (skills, plugins). `enabled` is the app-wide choice and
 * `projectEnabled` a project's own; an item nobody switched is on.
 */
export const switchListSchema = z.strictObject({ enabled: switches, projectEnabled: switches });
export type SwitchList = z.infer<typeof switchListSchema>;

export const SWITCH_LIST_DEFAULTS: SwitchList = { enabled: {}, projectEnabled: {} };

/** Whether an item is on. Pass the value resolved for the project to respect that project's choice. */
export function isSwitchedOn(list: SwitchList, id: string): boolean {
  return list.projectEnabled[id] ?? list.enabled[id] ?? true;
}
