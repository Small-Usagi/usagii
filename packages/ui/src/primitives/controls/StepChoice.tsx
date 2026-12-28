import type { JSX } from '@solidjs/web';
import { createSignal, For, Show } from 'solid-js';
import { createMovingFill } from '../motion/moving-fill';
import { createPrimitiveId } from '../shared';

export interface StepChoiceOption<T extends string> {
  readonly value: T;
  readonly label: string;
  /** A few words at the end of the row. */
  readonly hint?: string;
}

/** Props for {@link StepChoice}. */
export interface StepChoiceProps<T extends string> {
  readonly ariaLabel: string;
  /** In the order they happen. */
  readonly options: readonly StepChoiceOption<T>[];
  readonly value: T;
  readonly onChange: (value: T) => void;
}

/**
 * @primitive StepChoice
 * @invariants
 * - One choice out of steps that follow each other: a dot per step on a vertical line, in the given order.
 * - Native radio buttons with one name; the whole row is the hit target.
 * - One lit row springs from step to step (`createMovingFill`). Choosing never changes a row's size.
 * - Controlled: it shows `value` and only reports a change.
 * - Zero `features/*`, `adapters/*` or domain-schema imports.
 * @consumers `AutomationHooks` (`features/automations`)
 */
export function StepChoice<T extends string>(props: StepChoiceProps<T>): JSX.Element {
  const name = createPrimitiveId('step-choice');
  const [root, setRoot] = createSignal<HTMLElement | null>(null);
  const setFill = createMovingFill(root, '.ura-step-choice-item:has(:checked)', () => props.value);

  return (
    <div class="ura-step-choice" role="radiogroup" aria-label={props.ariaLabel} ref={setRoot}>
      <span class="ura-step-choice-fill" aria-hidden="true" ref={setFill} />
      <For each={props.options}>
        {(option) => (
          <label class="ura-step-choice-item">
            <input
              type="radio"
              class="sr-only"
              name={name}
              value={option.value}
              checked={option.value === props.value}
              onChange={() => props.onChange(option.value)}
            />
            <span class="ura-step-choice-dot" aria-hidden="true" />
            <span>{option.label}</span>
            <Show when={option.hint}>
              <span class="ura-step-choice-hint">{option.hint}</span>
            </Show>
          </label>
        )}
      </For>
    </div>
  );
}
