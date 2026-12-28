import type { JSX } from '@solidjs/web';
import { createMemo, For, Show } from 'solid-js';

export interface QuickPick<T extends string | number> {
  readonly value: T;
  readonly label: string;
  readonly disabled?: boolean;
}

/** Props for {@link QuickPicks}. */
export interface QuickPicksProps<T extends string | number> {
  readonly ariaLabel: string;
  readonly options: readonly QuickPick<T>[];
  /** The value set now. Its pick is lit; leave it out for picks that are only actions. */
  readonly value?: T;
  /** Equal columns; without it the picks take their own width and wrap. */
  readonly columns?: number;
  /** `quiet` tints the lit pick instead of filling it, for picks right below the field they set. */
  readonly tone?: 'filled' | 'quiet';
  readonly onPick: (value: T) => void;
}

/**
 * @primitive QuickPicks
 * @invariants
 * - Small round buttons that set another field to a common value in one click. That field stays the source: a value
 *   without a pick lights none.
 * - In `columns` the lit fill springs from pick to pick.
 * - Two rows in `columns` are as tall as a 56px headline field.
 * - Zero `features/*`, `adapters/*` or domain-schema imports.
 * @consumers `DatePicker` (today, tomorrow, in a week), `AutomationTrigger` (common intervals; weekdays and weekends)
 */
export function QuickPicks<T extends string | number>(props: QuickPicksProps<T>): JSX.Element {
  const litIndex = (): number => props.options.findIndex((option) => option.value === props.value);
  /** The lit fill leaves from where it last was. */
  const fill = createMemo<number>((last) => (litIndex() < 0 ? (last ?? 0) : litIndex()));
  const columns = (): number => Math.max(1, Math.floor(props.columns ?? 1));

  return (
    <fieldset
      class="ura-quick-picks"
      aria-label={props.ariaLabel}
      data-columns={props.columns}
      data-tone={props.tone}
      style={{
        '--ura-quick-columns': String(columns()),
        '--ura-quick-column': String(fill() % columns()),
        '--ura-quick-row': String(Math.floor(fill() / columns())),
      }}
    >
      <Show when={props.columns !== undefined && props.value !== undefined}>
        <span
          class="ura-quick-fill"
          data-off={litIndex() < 0 ? 'true' : undefined}
          aria-hidden="true"
        />
      </Show>
      <For each={props.options}>
        {(option) => (
          <button
            type="button"
            class="ura-quick-pick"
            disabled={option.disabled}
            aria-pressed={
              props.value === undefined
                ? undefined
                : option.value === props.value
                  ? 'true'
                  : 'false'
            }
            onClick={() => props.onPick(option.value)}
          >
            {option.label}
          </button>
        )}
      </For>
    </fieldset>
  );
}
