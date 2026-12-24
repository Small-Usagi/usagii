/** Icon and colour of an agent or a subagent role, picked in one popover. */
import type { JSX } from '@solidjs/web';
import {
  SUBAGENT_COLOR_IDS,
  SUBAGENT_ICON_IDS,
  type SubagentColorId,
  type SubagentIconId,
} from '@usagii/shared';
import { createSignal, For } from 'solid-js';
import { usePrimitiveTranslate } from '../../../components/primitives';
import { PropertyRow } from '../../../primitives/form';
import { ChevronDown, Palette } from '../../../primitives/icon';
import { GlassPopover } from '../../../primitives/overlay/GlassPopover';
import { ROLE_GLYPHS, RoleTile } from './RoleTile';
import { rowIcon } from './SettingsRows';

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
  const [open, setOpen] = createSignal(false);
  const [anchor, setAnchor] = createSignal<HTMLButtonElement>();
  return (
    <PropertyRow
      label={t('subagentsPage.looks.label')}
      description={props.description ?? t('subagentsPage.looks.info')}
      settingId="subagents.role.looks"
      leading={rowIcon(Palette)}
    >
      <button
        ref={setAnchor}
        type="button"
        class="ura-subagent-appearance-field-btn"
        aria-label={t('subagentsPage.looks.label')}
        aria-haspopup="dialog"
        aria-expanded={open() ? 'true' : 'false'}
        onClick={() => setOpen(!open())}
      >
        <span
          class="ura-role-tint ura-subagent-appearance-preview-tile"
          data-role-color={props.color}
          aria-hidden="true"
        >
          <RoleTile icon={props.icon} color={props.color} />
        </span>
        <span class="ura-subagent-appearance-color-name">{props.color}</span>
        <ChevronDown
          class="ura-cmp-field-chevron stroke-icon"
          data-open={open() ? 'true' : undefined}
          aria-hidden="true"
        />
      </button>
      <GlassPopover
        open={open()}
        onClose={() => setOpen(false)}
        anchorEl={anchor}
        placement="down"
        align="end"
        role="dialog"
        ariaLabel={t('subagentsPage.looks.label')}
        class="ura-subagent-appearance-pop"
      >
        <div class="ura-subagent-appearance-body">
          <fieldset
            class="ura-subagent-swatch-row border-0 p-0 m-0"
            aria-label={t('subagentsPage.looks.color')}
          >
            <For each={SUBAGENT_COLOR_IDS}>
              {(color) => (
                <button
                  type="button"
                  class="ura-role-tint ura-subagent-swatch"
                  aria-label={color}
                  aria-pressed={props.color === color ? 'true' : 'false'}
                  data-role-color={color}
                  onClick={() => props.onChange({ icon: props.icon, color })}
                />
              )}
            </For>
          </fieldset>
          <fieldset
            class="ura-subagent-icon-grid border-0 p-0 m-0"
            aria-label={t('subagentsPage.looks.icon')}
          >
            <For each={SUBAGENT_ICON_IDS}>
              {(icon) => {
                const Glyph = ROLE_GLYPHS[icon];
                return (
                  <button
                    type="button"
                    class="ura-role-tint ura-subagent-icon-choice"
                    aria-label={icon}
                    aria-pressed={props.icon === icon ? 'true' : 'false'}
                    data-role-color={props.color}
                    onClick={() => props.onChange({ icon, color: props.color })}
                  >
                    <Glyph class="stroke-icon w-4 h-4" aria-hidden="true" />
                  </button>
                );
              }}
            </For>
          </fieldset>
        </div>
      </GlassPopover>
    </PropertyRow>
  );
}
