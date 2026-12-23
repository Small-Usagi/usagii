/** A subagent role's icon in its colour, in the same tile as every other settings row. */

import { Dynamic } from '@solidjs/web';
import type { SubagentColorId, SubagentIconId, SubagentProfile } from '@usagii/shared';
import {
  Bot,
  Code,
  Compass,
  Cpu,
  FlaskConical,
  GitPullRequest,
  Globe,
  Layers,
  ListChecks,
  ShieldCheck,
  Sparkles,
  Terminal,
} from '../../../primitives/icon';
import type { RowGlyph } from './SettingsRows';

export const ROLE_GLYPHS: Record<SubagentIconId, RowGlyph> = {
  compass: Compass,
  code: Code,
  pr: GitPullRequest,
  checks: ListChecks,
  bot: Bot,
  shield: ShieldCheck,
  sparkles: Sparkles,
  terminal: Terminal,
  bug: FlaskConical,
  database: Cpu,
  layers: Layers,
  globe: Globe,
};

export const RoleGlyph = (props: { readonly icon: SubagentIconId }) => (
  <Dynamic component={ROLE_GLYPHS[props.icon]} class="stroke-icon w-4 h-4" aria-hidden="true" />
);

export function RoleTile(props: {
  readonly icon: SubagentIconId;
  readonly color: SubagentColorId;
}) {
  return (
    <span class="ura-prop-icon ura-set-role-tile ura-role-tint" data-role-color={props.color}>
      <RoleGlyph icon={props.icon} />
    </span>
  );
}

/** The picked icon, else the one the role comes with. */
export function roleIcon(
  profile: Pick<SubagentProfile, 'icon' | 'roleKind' | 'id'>,
): SubagentIconId {
  if (profile.icon) return profile.icon;
  const key = profile.roleKind ?? profile.id;
  if (key === 'explore') return 'compass';
  if (key === 'implement') return 'code';
  if (key === 'review') return 'pr';
  if (key === 'verify') return 'checks';
  return 'bot';
}

/** The picked colour, else the one the role comes with. */
export function roleColor(
  profile: Pick<SubagentProfile, 'color' | 'roleKind' | 'id'>,
): SubagentColorId {
  if (profile.color) return profile.color;
  const key = profile.roleKind ?? profile.id;
  if (key === 'explore') return 'honey';
  if (key === 'implement') return 'sky';
  if (key === 'review') return 'violet';
  if (key === 'verify') return 'emerald';
  return 'slate';
}
