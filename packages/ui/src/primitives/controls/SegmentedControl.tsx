import type { JSX } from '@solidjs/web';
import { For, Show } from 'solid-js';
import type { SupportedLocale } from '../../i18n/types';
import { cn } from '../../lib/cn';
import { PrimitiveErrorNote, PrimitiveStatusNote } from '../shared';

/**
 * Single option passed to {@link SegmentedControl}.
 */
export interface SegmentOption<T extends string = string> {
  readonly value: T;
  readonly label: JSX.Element;
  /** Optional leading glyph (an `<Icon />` wrapper), sized and spaced by `.ura-segmented-icon`; decorative only. */
  readonly icon?: () => JSX.Element;
  readonly disabled?: boolean;
}

/** Visual tone of {@link SegmentedControl}. */
export type SegmentedControlVariant = 'neutral' | 'accent';

/**
 * Props for {@link SegmentedControl}.
 */
export interface SegmentedControlProps<T extends string = string> {
  readonly ariaLabel: string;
  readonly options: readonly SegmentOption<T>[];
  readonly value: T;
  readonly variant?: SegmentedControlVariant;
  /**
   * How much it stands out, for controls below each other: `track` (default) is a filled bar, `pill` fills only the
   * chosen option, `text` marks it with a short line.
   */
  readonly look?: 'track' | 'pill' | 'text';
  readonly compact?: boolean;
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly loadingText?: string;
  readonly error?: string;
  readonly locale?: SupportedLocale;
  readonly onChange: (value: T) => void;
}

const TRACK_CLASS =
  'ura-segmented-track relative inline-grid m-0 w-fit max-w-full min-w-0 rounded-pill bg-element-fill-rest border border-solid border-edge-container p-1';

const SEGMENT_CLASS =
  'ura-segmented-btn relative z-10 inline-flex items-center justify-center rounded-pill border-0 bg-transparent hover:text-fg-primary aria-pressed:text-fg-primary px-control-padding-inline font-ui font-label text-body text-fg-secondary cursor-pointer transition-colors duration-fast ease-motion motion-reduce:transition-none disabled:cursor-not-allowed disabled:text-fg-disabled focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring';

function findNextEnabledWrap(
  count: number,
  fromIndex: number,
  step: 1 | -1,
  isDisabled: (index: number) => boolean,
): number {
  for (let offset = 1; offset <= count; offset += 1) {
    const candidate = (fromIndex + step * offset + count) % count;
    if (!isDisabled(candidate)) {
      return candidate;
    }
  }
  return -1;
}

function findEdgeEnabled(
  count: number,
  fromEnd: boolean,
  isDisabled: (index: number) => boolean,
): number {
  if (fromEnd) {
    for (let i = count - 1; i >= 0; i -= 1) {
      if (!isDisabled(i)) {
        return i;
      }
    }
  } else {
    for (let i = 0; i < count; i += 1) {
      if (!isDisabled(i)) {
        return i;
      }
    }
  }
  return -1;
}

/**
 * @primitive SegmentedControl
 * @invariants
 * - Equal-width grid pill track (`rounded-pill`) with a smooth spring-gliding active pill indicator (`260ms --ura-ease-spring-soft`), zero harsh border outlines around selected items.
 * - Preserves roving tabIndex and ArrowRight/ArrowLeft/Home/End keyboard navigation, with compact sizing for dense toolbars.
 * - An option's optional `icon` renders before its label inside `.ura-segmented-icon` (14px, `aria-hidden`, `--ura-space-1_5` gap), so the label stays the accessible name.
 * - `look` only changes the paint, not the size or keyboard use; `pill` and `text` drop the bar (`choice-fields.css`).
 * @consumers `AutomationTrigger` (`pill`, `text`), `AppearancePanel`, `DeviceEmulationBar`, `ThreadSidebar` (Active / Done, with `Pulse` / `CircleCheck` icons)
 */
export function SegmentedControl<T extends string = string>(
  props: SegmentedControlProps<T>,
): JSX.Element {
  const buttonRefs: Array<HTMLButtonElement | undefined> = [];
  const selectedIndex = (): number => props.options.findIndex((o) => o.value === props.value);

  const isIndexDisabled = (index: number): boolean =>
    Boolean(props.disabled || props.options[index]?.disabled);
  /** The selected option holds the tab stop; with no match, the first enabled option does, unselected. */
  const isTabStop = (index: number): boolean => {
    if (isIndexDisabled(index)) return false;
    const selected = selectedIndex();
    if (selected >= 0 && !isIndexDisabled(selected)) return index === selected;
    return index === props.options.findIndex((_, i) => !isIndexDisabled(i));
  };

  const activateIndex = (index: number): void => {
    if (index < 0 || isIndexDisabled(index)) {
      return;
    }
    const next = props.options[index];
    if (next === undefined) {
      return;
    }
    props.onChange(next.value);
    buttonRefs[index]?.focus();
  };

  const handleKeyDown = (index: number, event: KeyboardEvent): void => {
    if (props.disabled) {
      return;
    }
    const count = props.options.length;
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      activateIndex(findNextEnabledWrap(count, index, 1, isIndexDisabled));
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      activateIndex(findNextEnabledWrap(count, index, -1, isIndexDisabled));
    } else if (event.key === 'Home') {
      event.preventDefault();
      activateIndex(findEdgeEnabled(count, false, isIndexDisabled));
    } else if (event.key === 'End') {
      event.preventDefault();
      activateIndex(findEdgeEnabled(count, true, isIndexDisabled));
    }
  };

  return (
    <div class="flex flex-col gap-2 font-ui">
      <fieldset
        aria-label={props.ariaLabel}
        aria-busy={props.loading ? 'true' : undefined}
        aria-disabled={props.disabled ? 'true' : undefined}
        data-variant={props.variant ?? 'neutral'}
        data-look={props.look === 'track' ? undefined : props.look}
        style={{
          '--ura-seg-count': String(Math.max(1, props.options.length)),
          '--ura-seg-index': String(Math.max(0, selectedIndex())),
        }}
        class={cn(
          TRACK_CLASS,
          Boolean(props.error) && 'border-safety-error-border',
          Boolean(props.compact) && 'ura-segmented-compact',
        )}
      >
        <Show when={selectedIndex() >= 0}>
          <span
            aria-hidden="true"
            class="ura-segmented-indicator rounded-pill bg-element-fill-selected pointer-events-none"
          />
        </Show>
        <For each={props.options}>
          {(option, index) => {
            const isSelected = () => option.value === props.value;
            const isDisabled = () => isIndexDisabled(index());

            return (
              <button
                ref={(el) => {
                  buttonRefs[index()] = el;
                }}
                type="button"
                aria-pressed={isSelected() ? 'true' : 'false'}
                disabled={isDisabled()}
                aria-disabled={isDisabled() ? 'true' : undefined}
                data-press-mode="none"
                tabindex={isTabStop(index()) ? 0 : -1}
                class={SEGMENT_CLASS}
                onClick={() => {
                  if (!isDisabled()) {
                    props.onChange(option.value);
                  }
                }}
                onKeyDown={(event) => handleKeyDown(index(), event)}
              >
                <Show when={option.icon}>
                  {(icon) => (
                    <span aria-hidden="true" class="ura-segmented-icon">
                      {icon()()}
                    </span>
                  )}
                </Show>
                {option.label}
              </button>
            );
          }}
        </For>
      </fieldset>
      <Show when={props.loading}>
        <PrimitiveStatusNote loading text={props.loadingText} locale={props.locale} />
      </Show>
      <Show when={props.error !== undefined && props.error.length > 0}>
        <PrimitiveErrorNote message={props.error ?? ''} />
      </Show>
    </div>
  );
}
