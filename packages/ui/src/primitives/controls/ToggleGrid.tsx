import type { JSX } from '@solidjs/web';
import { For } from 'solid-js';

export interface ToggleGridOption {
  readonly value: number;
  readonly label: string;
  /** The full name, when `label` is short. */
  readonly ariaLabel?: string;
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
 * - Controlled: it shows `selected` and only reports clicks, also for the last one chosen.
 * - Zero `features/*`, `adapters/*` or domain-schema imports.
 * @consumers `AutomationTrigger` (`features/automations`: days of the week and month)
 */
export function ToggleGrid(props: ToggleGridProps): JSX.Element {
  return (
    <fieldset
      class="ura-toggle-grid"
      aria-label={props.ariaLabel}
      data-tone={props.tone ?? 'filled'}
      style={{ '--ura-toggle-columns': String(props.columns) }}
    >
      <For each={props.options}>
        {(option) => (
          <button
            type="button"
            class="ura-toggle-grid-item"
            aria-label={option.ariaLabel}
            aria-pressed={props.selected.includes(option.value) ? 'true' : 'false'}
            onClick={() => props.onToggle(option.value)}
          >
            {option.label}
          </button>
        )}
      </For>
    </fieldset>
  );
}
