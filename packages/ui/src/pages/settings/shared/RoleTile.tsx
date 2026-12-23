/** A subagent role's icon in its colour, in the same tile as every other settings row. */

import { Dynamic } from '@solidjs/web';
import type { SubagentColorId, SubagentIconId } from '@usagii/shared';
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
