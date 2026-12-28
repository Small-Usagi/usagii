import type { JSX } from '@solidjs/web';
import { For } from 'solid-js';
import { createPrimitiveId } from '../shared';

/** Props for {@link StackedChoice}. */
export interface StackedChoiceProps<T extends string> {
  readonly ariaLabel: string;
  readonly options: readonly { readonly value: T; readonly label: string }[];
  readonly value: T;
  readonly disabled?: boolean;
  readonly onChange: (value: T) => void;
}

/**
 * @primitive StackedChoice
 * @invariants
 * - Two or three words above each other, one of them chosen, to stand beside a 42px headline as its unit.
 * - Native radio buttons, so arrow keys move between them and screen readers name the group.
 * - The chosen word springs to full size. Each keeps the room of its bold form, so choosing moves nothing beside it.
 * - Controlled: it shows `value` and only reports a change.
 * - Zero `features/*`, `adapters/*` or domain-schema imports.
 * @consumers `AutomationTrigger` (minutes or hours, in the `aside` of a `NumberStepper`; every day or weekdays)
 */
export function StackedChoice<T extends string>(props: StackedChoiceProps<T>): JSX.Element {
  const name = createPrimitiveId('stacked-choice');
  return (
    <div class="ura-stacked-choice" role="radiogroup" aria-label={props.ariaLabel}>
      <For each={props.options}>
        {(option) => (
          <label class="ura-stacked-choice-item">
            <input
              type="radio"
              class="sr-only"
              name={name}
              value={option.value}
              checked={option.value === props.value}
              disabled={props.disabled}
              onChange={() => props.onChange(option.value)}
            />
            <span class="ura-stacked-choice-word" data-word={option.label}>
              {option.label}
            </span>
          </label>
        )}
      </For>
    </div>
  );
}
