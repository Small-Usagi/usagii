import type { JSX } from '@solidjs/web';
import { createMemo, For } from 'solid-js';

export interface ToggleGridOption {
  readonly value: number;
  readonly label: string;
  /** The full name, when `label` is short. */
  readonly ariaLabel?: string;
  /** Columns it takes; a wide one never joins its neighbours. Only for the last option. */
  readonly span?: number;
}

/** Props for {@link ToggleGrid}. */
export interface ToggleGridProps {
  readonly ariaLabel: string;
  readonly options: readonly ToggleGridOption[];
  readonly selected: readonly number[];
  /** Buttons in one row. */
  readonly columns: number;
  /** `quiet` fills only the chosen ones, for grids with many rows. */
  readonly tone?: 'filled' | 'quiet';
  readonly onToggle: (value: number) => void;
}

/**
 * @primitive ToggleGrid
 * @invariants
 * - Short round toggles in fixed columns, for choosing any number of days or the like. Each is a button with
 *   `aria-pressed`; a chosen one takes the accent fill.
 * - Chosen neighbours in a row join into one pill. The fill grows and shrinks; the buttons never move.
 * - Controlled: it shows `selected` and only reports clicks, also for the last one chosen.
 * - Zero `features/*`, `adapters/*` or domain-schema imports.
 * @consumers `AutomationTrigger` (`features/automations`: days of the week and month)
 */
export function ToggleGrid(props: ToggleGridProps): JSX.Element {
  const chosen = createMemo(() => new Set(props.selected));
  /** Whether the option at `index` and the one before it are one run. */
  const joins = (index: number): boolean => {
    const before = props.options[index - 1];
    const option = props.options[index];
    return (
      before !== undefined &&
      option !== undefined &&
      index % props.columns !== 0 &&
      option.span === undefined &&
      chosen().has(before.value) &&
      chosen().has(option.value)
    );
  };
  return (
    <fieldset
      class="ura-toggle-grid"
      aria-label={props.ariaLabel}
      data-tone={props.tone ?? 'filled'}
      style={{ '--ura-toggle-columns': String(props.columns) }}
    >
      <For each={props.options}>
        {(option, index) => (
          <button
            type="button"
            class="ura-toggle-grid-item"
            aria-label={option.ariaLabel}
            aria-pressed={chosen().has(option.value) ? 'true' : 'false'}
            data-join-start={joins(index()) ? 'true' : undefined}
            data-join-end={joins(index() + 1) ? 'true' : undefined}
            data-wide={option.span === undefined ? undefined : 'true'}
            style={option.span === undefined ? undefined : { 'grid-column': `span ${option.span}` }}
            onClick={() => props.onToggle(option.value)}
          >
            {option.label}
          </button>
        )}
      </For>
    </fieldset>
  );
}
