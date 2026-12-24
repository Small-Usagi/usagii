import type { SubagentColorId } from '@usagii/shared';
import type { ComposerTone } from './IconPillMenu';

/** The colour of an agent's name in menus. */
export const AGENT_TONES: Readonly<Record<SubagentColorId, ComposerTone>> = {
  honey: 'amber',
  sky: 'sky',
  emerald: 'emerald',
  violet: 'violet',
  coral: 'coral',
  amber: 'orange',
  rose: 'rose',
  slate: 'muted',
};
