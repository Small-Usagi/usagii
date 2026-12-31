/** Every panel the left side can show, by the id saved with the layout. */
const LEFT_PANELS = [
  'threads',
  'archive',
  'explorer',
  'parallel',
  'git',
  'automation',
  'devservers',
] as const;

export type LeftPanelId = (typeof LEFT_PANELS)[number];

export function isLeftPanelId(value: unknown): value is LeftPanelId {
  return LEFT_PANELS.includes(value as LeftPanelId);
}
