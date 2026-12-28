import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, For } from 'solid-js';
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
  const [fill, setFill] = createSignal<HTMLElement | null>(null);
  let isPlaced = false;

  const place = (host: HTMLElement, light: HTMLElement, glide: boolean): void => {
    const pill = host.querySelector<HTMLElement>('.ura-pill-choice-item:has(:checked)');
    const isShown = pill !== null && pill.offsetWidth > 0;
    light.style.opacity = isShown ? '1' : '0';
    if (!isShown) return;
    if (!glide || !isPlaced) light.style.transition = 'none';
    light.style.width = `${pill.offsetWidth}px`;
    light.style.height = `${pill.offsetHeight}px`;
    light.style.transform = `translate3d(${pill.offsetLeft}px, ${pill.offsetTop}px, 0)`;
    // Reading the layout takes the place in before the transition is back on.
    void light.offsetWidth;
    light.style.transition = '';
    isPlaced = true;
  };

  createEffect(
    () => [root(), fill(), props.value] as const,
    ([host, light]) => {
      if (host && light) place(host, light, true);
    },
  );
  createEffect(
    () => [root(), fill()] as const,
    ([host, light]) => {
      if (!host || !light || typeof ResizeObserver === 'undefined') return;
      let width = host.clientWidth;
      const observer = new ResizeObserver(() => {
        if (host.clientWidth === width) return;
        width = host.clientWidth;
        place(host, light, false);
      });
      observer.observe(host);
      return () => observer.disconnect();
    },
  );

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
