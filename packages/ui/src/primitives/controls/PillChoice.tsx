import type { JSX } from '@solidjs/web';
import { createSignal, For } from 'solid-js';
import { createMovingFill } from '../motion/moving-fill';
import { createPrimitiveId } from '../shared';

export interface PillChoiceOption<T extends string> {
  readonly value: T;
  readonly label: string;
  /** The full name, when `label` only makes sense beside its group. */
  readonly ariaLabel?: string;
}

export interface PillChoiceGroup<T extends string> {
  readonly label: string;
  readonly options: readonly PillChoiceOption<T>[];
}

/** Props for {@link PillChoice}. */
export interface PillChoiceProps<T extends string> {
  readonly ariaLabel: string;
  readonly groups: readonly PillChoiceGroup<T>[];
  readonly value: T;
  readonly onChange: (value: T) => void;
}

/**
 * @primitive PillChoice
 * @invariants
 * - One choice out of several labelled rows of pills, all in view. Rows wrap; in a narrow container the label goes
 *   above its row.
 * - Native radio buttons with one name, so arrow keys move through every row.
 * - One lit fill springs from pill to pill, also between rows. A new size of the container places it at once.
 * - Controlled: it shows `value` and only reports a change.
 * - Zero `features/*`, `adapters/*` or domain-schema imports.
 * @consumers `AutomationEvents` (`features/automations`)
 */
export function PillChoice<T extends string>(props: PillChoiceProps<T>): JSX.Element {
  const name = createPrimitiveId('pill-choice');
  const [root, setRoot] = createSignal<HTMLElement | null>(null);
  const setFill = createMovingFill(root, '.ura-pill-choice-item:has(:checked)', () => props.value);

  return (
    <div class="ura-pill-choice" role="radiogroup" aria-label={props.ariaLabel} ref={setRoot}>
      <span class="ura-pill-choice-fill" aria-hidden="true" ref={setFill} />
      <For each={props.groups}>
        {(group) => (
          <fieldset class="ura-pill-choice-group" aria-label={group.label}>
            <span class="ura-headline-label" aria-hidden="true">
              {group.label}
            </span>
            <div class="ura-pill-choice-row">
              <For each={group.options}>
                {(option) => (
                  <label class="ura-pill-choice-item">
                    <input
                      type="radio"
                      class="sr-only"
                      name={name}
                      value={option.value}
                      aria-label={option.ariaLabel}
                      checked={option.value === props.value}
                      onChange={() => props.onChange(option.value)}
                    />
                    {option.label}
                  </label>
                )}
              </For>
            </div>
          </fieldset>
        )}
      </For>
    </div>
  );
}
