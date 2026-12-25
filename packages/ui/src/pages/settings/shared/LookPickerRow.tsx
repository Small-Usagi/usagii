/** One settings row with a button that opens a picker for a color and an icon. */
import type { JSX } from '@solidjs/web';
import { createSignal, For } from 'solid-js';
import { usePrimitiveTranslate } from '../../../components/primitives';
import { cn } from '../../../lib/cn';
import { PropertyRow } from '../../../primitives/form';
import { ChevronDown, Palette, type User } from '../../../primitives/icon';
import { GlassPopover } from '../../../primitives/overlay/GlassPopover';
import { rowIcon } from './SettingsRows';

export function LookPickerRow<Icon extends string, Color extends string>(props: {
  readonly description?: string;
  readonly settingId: string;
  readonly icons: readonly Icon[];
  readonly colors: readonly Color[];
  readonly glyphs: Readonly<Record<Icon, typeof User>>;
  readonly icon: string;
  readonly color: string;
  /** What the button shows before the color's name. */
  readonly preview: JSX.Element;
  readonly colorLabel: (color: Color) => string;
  readonly iconLabel: (icon: Icon) => string;
  /** Round icon choices, for a look that is shown as a circle. */
  readonly round?: boolean;
  readonly disabled?: boolean;
  readonly onChange: (change: { readonly icon?: Icon; readonly color?: Color }) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [open, setOpen] = createSignal(false);
  const [anchor, setAnchor] = createSignal<HTMLButtonElement>();
  const colorName = (): string => {
    const known = props.colors.find((color) => color === props.color);
    return known ? props.colorLabel(known) : props.color;
  };
  return (
    <PropertyRow
      label={t('subagentsPage.looks.label')}
      description={props.description}
      settingId={props.settingId}
      leading={rowIcon(Palette)}
      disabled={props.disabled}
    >
      <button
        ref={setAnchor}
        type="button"
        class="ura-subagent-appearance-field-btn"
        aria-label={t('subagentsPage.looks.label')}
        aria-haspopup="dialog"
        aria-expanded={open() ? 'true' : 'false'}
        disabled={props.disabled}
        onClick={() => setOpen(!open())}
      >
        {props.preview}
        <span class="ura-subagent-appearance-color-name">{colorName()}</span>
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
            <For each={props.colors}>
              {(color) => (
                <button
                  type="button"
                  class="ura-role-tint ura-subagent-swatch"
                  aria-label={props.colorLabel(color)}
                  aria-pressed={props.color === color ? 'true' : 'false'}
                  data-role-color={color}
                  onClick={() => props.onChange({ color })}
                />
              )}
            </For>
          </fieldset>
          <fieldset
            class="ura-subagent-icon-grid border-0 p-0 m-0"
            aria-label={t('subagentsPage.looks.icon')}
          >
            <For each={props.icons}>
              {(icon) => {
                const Glyph = props.glyphs[icon];
                return (
                  <button
                    type="button"
                    class={cn(
                      'ura-role-tint ura-subagent-icon-choice',
                      props.round && 'ura-look-choice-round',
                    )}
                    aria-label={props.iconLabel(icon)}
                    aria-pressed={props.icon === icon ? 'true' : 'false'}
                    data-role-color={props.color}
                    onClick={() => props.onChange({ icon })}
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
