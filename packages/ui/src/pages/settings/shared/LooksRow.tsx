/** Icon and colour of an agent or a subagent role, picked in one popover. */
import type { JSX } from '@solidjs/web';
import {
  SUBAGENT_COLOR_IDS,
  SUBAGENT_ICON_IDS,
  type SubagentColorId,
  type SubagentIconId,
} from '@usagii/shared';
import { usePrimitiveTranslate } from '../../../components/primitives';
import { LookPickerRow } from './LookPickerRow';
import { ROLE_GLYPHS, RoleTile } from './RoleTile';

export function LooksRow(props: {
  readonly icon: SubagentIconId;
  readonly color: SubagentColorId;
  readonly description?: string;
  readonly onChange: (change: {
    readonly icon: SubagentIconId;
    readonly color: SubagentColorId;
  }) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <LookPickerRow
      description={props.description ?? t('subagentsPage.looks.info')}
      settingId="subagents.role.looks"
      icons={SUBAGENT_ICON_IDS}
      colors={SUBAGENT_COLOR_IDS}
      glyphs={ROLE_GLYPHS}
      icon={props.icon}
      color={props.color}
      preview={
        <span
          class="ura-role-tint ura-subagent-appearance-preview-tile"
          data-role-color={props.color}
          aria-hidden="true"
        >
          <RoleTile icon={props.icon} color={props.color} />
        </span>
      }
      colorLabel={(color) => color}
      iconLabel={(icon) => icon}
      onChange={(change) => props.onChange({ icon: props.icon, color: props.color, ...change })}
    />
  );
}
