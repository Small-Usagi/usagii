import type { JSX } from '@solidjs/web';
import { createSignal, createUniqueId, For, Show } from 'solid-js';
import { cn } from '../../../lib/cn';
import { Check, ChevronDown } from '../../../primitives/icon';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { ComposerPopover } from './ComposerPopover';

export type ComposerTone =
  | 'amber'
  | 'sky'
  | 'emerald'
  | 'cyan'
  | 'violet'
  | 'coral'
  | 'orange'
  | 'rose'
  | 'red'
  | 'accent'
  | 'muted';

export interface IconPillOption<T extends string> {
  value: T;
  label: string;
  description?: string;
  hint?: string;
  tone?: ComposerTone;
  /** Shown before the label, in the option's tone. */
  icon?: () => JSX.Element;
  /** Unselectable row; the reason is shown as its tooltip. */
  disabledReason?: string;
}

export interface IconPillMenuGroup<T extends string> {
  sectionLabel: string;
  options: readonly IconPillOption<T>[];
  value: T;
  onChange(value: T): void;
}

export type IconPillMenuProps<T extends string> = {
  icon: JSX.Element | ((value: T) => JSX.Element);
  iconTone?: ComposerTone | ((value: T) => ComposerTone | undefined);
  /** `field` is a form control for settings rows: icon, chosen option and chevron. */
  triggerMode?: 'icon' | 'text' | 'field';
  tintedTrigger?: boolean;
  label: string;
  placement: 'up' | 'down';
  align: 'start' | 'end';
} & (IconPillMenuGroup<T> | { groups: readonly IconPillMenuGroup<T>[] });

export function IconPillMenu<T extends string>(props: IconPillMenuProps<T>): JSX.Element {
  const t = usePrimitiveTranslate();
  const [open, setOpen] = createSignal(false);
  const id = createUniqueId();
  let trigger!: HTMLButtonElement;
  let initial: 'checked' | 'first' | 'last' = 'checked';
  const options = (surface: HTMLElement) =>
    Array.from(surface.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'));
  const groups = () => ('groups' in props ? props.groups : [props]);
  const active = () =>
    'groups' in props ? undefined : props.options.find((option) => option.value === props.value);
  const tone = () => {
    const iconTone = props.iconTone;
    return (
      (typeof iconTone === 'function'
        ? 'groups' in props
          ? undefined
          : iconTone(props.value)
        : iconTone) ?? active()?.tone
    );
  };
  const tooltip = () => {
    const option = active();
    return option
      ? t('chat.composer.menu.trigger', { label: props.label, option: option.label })
      : props.label;
  };

  function moveFocus(event: KeyboardEvent & { currentTarget: HTMLButtonElement }) {
    const surface = event.currentTarget.closest<HTMLElement>('[role="menu"]');
    if (!surface) return;
    const rows = options(surface);
    const index = rows.indexOf(event.currentTarget);
    const last = rows.length - 1;
    let next: number;
    switch (event.key) {
      case 'ArrowDown':
        next = (index + 1) % rows.length;
        break;
      case 'ArrowUp':
        next = index > 0 ? index - 1 : last;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = last;
        break;
      default:
        return;
    }
    event.preventDefault();
    rows[next]?.focus();
  }

  return (
    <div class="ura-cmp-anchor">
      <button
        type="button"
        ref={trigger}
        class={cn(
          (props.triggerMode ?? 'icon') === 'icon' ? 'ura-icon-pressable' : 'ura-pressable',
          {
            'ura-cmp-pill': (props.triggerMode ?? 'icon') === 'icon',
            'ura-cmp-menu-field': props.triggerMode === 'field',
            'ura-cmp-agent-pill': props.triggerMode === 'text',
            'ura-cmp-pill-tinted': Boolean(props.tintedTrigger && tone()),
            'ura-cmp-pill-tone-amber': tone() === 'amber',
            'ura-cmp-pill-tone-sky': tone() === 'sky',
            'ura-cmp-pill-tone-emerald': tone() === 'emerald',
            'ura-cmp-pill-tone-violet': tone() === 'violet',
            'ura-cmp-pill-tone-accent': tone() === 'accent',
            'ura-cmp-pill-tone-muted': tone() === 'muted',
          },
        )}
        aria-label={props.label}
        title={tooltip()}
        aria-haspopup="menu"
        aria-expanded={open() ? 'true' : 'false'}
        aria-controls={open() ? id : undefined}
        onClick={() => {
          initial = 'checked';
          setOpen(!open());
        }}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          event.preventDefault();
          initial = event.key === 'ArrowUp' ? 'last' : 'first';
          if (open()) {
            const surface = trigger.ownerDocument.getElementById(id);
            if (!surface) return;
            const rows = options(surface);
            (initial === 'last' ? rows.at(-1) : rows[0])?.focus();
          } else {
            setOpen(true);
          }
        }}
      >
        <Show
          when={props.triggerMode === 'text'}
          fallback={
            <span
              class={
                tone() ? `ura-cmp-trigger-icon ura-cmp-tone-${tone()}` : 'ura-cmp-trigger-icon'
              }
              aria-hidden="true"
            >
              {/* An icon element can itself be a function, so only a single group calls it with a value. */}
              {!('groups' in props) && typeof props.icon === 'function'
                ? props.icon(props.value)
                : (props.icon as JSX.Element)}
            </span>
          }
        >
          <span class={tone() ? `ura-cmp-tone-${tone()}` : undefined}>
            {active()?.label ?? props.label}
          </span>
        </Show>
        <Show when={props.triggerMode === 'field'}>
          <span>{active()?.label ?? props.label}</span>
          <ChevronDown
            class="ura-cmp-field-chevron stroke-icon"
            data-open={open() ? 'true' : undefined}
            aria-hidden="true"
          />
        </Show>
      </button>
      <ComposerPopover
        id={id}
        role="menu"
        label={'groups' in props ? props.label : props.sectionLabel}
        class="ura-cmp-menu"
        open={open()}
        onClose={() => setOpen(false)}
        align={props.align}
        placement={props.placement}
        anchor={() => trigger}
        focusFirst={(surface) => {
          const rows = options(surface);
          const checked = rows.find((row) => row.getAttribute('aria-checked') === 'true');
          (initial === 'last'
            ? rows.at(-1)
            : initial === 'first'
              ? rows[0]
              : (checked ?? rows[0])
          )?.focus();
        }}
      >
        <For each={groups()}>
          {(group) => (
            <fieldset class="min-w-0 m-0 border-0 p-0" aria-label={group.sectionLabel}>
              <div class="ura-cmp-section" aria-hidden="true">
                {group.sectionLabel}
              </div>
              <For each={group.options}>
                {(option, index) => (
                  <button
                    class="ura-cmp-option ura-cmp-row-in"
                    style={{ '--i': index() }}
                    type="button"
                    role="menuitemradio"
                    tabindex={-1}
                    aria-label={option.label}
                    aria-description={option.description}
                    aria-checked={group.value === option.value ? 'true' : 'false'}
                    aria-disabled={option.disabledReason ? 'true' : undefined}
                    title={option.disabledReason}
                    onKeyDown={moveFocus}
                    onClick={() => {
                      if (option.disabledReason) return;
                      group.onChange(option.value);
                      setOpen(false);
                      trigger.focus();
                    }}
                  >
                    <Show when={option.icon}>
                      {(icon) => (
                        <span
                          class={cn(
                            'ura-cmp-option-glyph',
                            option.tone && `ura-cmp-tone-${option.tone}`,
                          )}
                          aria-hidden="true"
                        >
                          {icon()()}
                        </span>
                      )}
                    </Show>
                    <span class="flex flex-col">
                      <span
                        class={
                          option.tone
                            ? `ura-cmp-option-label ura-cmp-tone-${option.tone}`
                            : 'ura-cmp-option-label'
                        }
                      >
                        {option.label}
                      </span>
                      <Show when={option.description}>
                        <span class="ura-cmp-option-desc">{option.description}</span>
                      </Show>
                    </span>
                    <Show
                      when={group.value === option.value}
                      fallback={
                        <Show when={option.hint}>
                          <span class="ura-cmp-option-hint">{option.hint}</span>
                        </Show>
                      }
                    >
                      <Check aria-hidden="true" class="ura-cmp-check ura-cmp-icon-sm" />
                    </Show>
                  </button>
                )}
              </For>
            </fieldset>
          )}
        </For>
      </ComposerPopover>
    </div>
  );
}
