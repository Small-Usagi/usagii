import type { JSX } from '@solidjs/web';
import { createUniqueId, For, Show } from 'solid-js';
import { CheckIcon } from '../../components/primitives/shared';
import { cn } from '../../lib/cn';

/** One row in a {@link CheckboxRowList}. */
export interface CheckboxRowOption {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  /** Why the row cannot be picked. Presence of a reason disables the row. */
  readonly disabledReason?: string;
  readonly disabled?: boolean;
}

/** Props for {@link CheckboxRowList}. */
export interface CheckboxRowListProps {
  readonly label: string;
  readonly options: readonly CheckboxRowOption[];
  /** The stored picks, in pick order. The list shows them and never changes them; `onChange` only asks. */
  readonly value: readonly string[];
  /** Asks for a new set of picks: `value` with `id` added (`checked`) or removed, in pick order. */
  readonly onChange: (next: readonly string[], id: string, checked: boolean) => void;
  /** Disables every row, e.g. once the answer is submitted. Reasons stay visible. */
  readonly disabled?: boolean;
  readonly class?: string;
}

function joinIds(...ids: readonly (string | undefined)[]): string | undefined {
  const present = ids.filter((id): id is string => id !== undefined);
  return present.length > 0 ? present.join(' ') : undefined;
}

function isRowDisabled(option: CheckboxRowOption): boolean {
  return option.disabled === true || option.disabledReason !== undefined;
}

/**
 * @primitive CheckboxRowList
 * @invariants
 * - Multi-select sibling of `<RadioRowList />`: a borderless `fieldset` group of full-width rows, each a `label` wrapping a native
 *   `input[type=checkbox]`, so the whole row is the hit target and Space toggles the focused row.
 * - Layout matches `RadioRowList`: a text column (bold label, then description, then reason) and a trailing
 *   `18×18px` / `6px` squircle check (`ura-check-input` + stroke-draw `ura-check-path`, shared with `<Checkbox />`).
 *   Rows are separated by `--ura-space-2` (8px) and use the `8px` row radius.
 * - A picked row fills with `--ura-accent-subtle` and draws a hairline `--ura-accent-solid` border.
 * - Controlled DOM: `value` is the only source of truth. A native checkbox flips itself before the consumer
 *   answers, so after every change the list re-applies `value` to every input; a deferred, rejected or ignored
 *   change leaves the stored picks shown.
 * - `onChange(next, id, checked)` hands back the whole next set in pick order plus the toggled row.
 * - Disabled rows (`disabled` or a `disabledReason`) and a disabled group are native `disabled` inputs that keep
 *   their reason visible; the group sets `aria-disabled`.
 * - Focus-visible is a solid outline on the row. Reduced motion removes transitions; forced colours turn the picked
 *   edge and the focus outline into `Highlight`.
 * - Zero `features/*`, `adapters/*` or domain-schema imports.
 * @consumers GenUiMultiChoice (and `GenUiChoice` with `multiple`), GenUiPagedPrompt `multi-choice` pages; future
 *   multi-select settings lists (harness capabilities, verification gates)
 */
export function CheckboxRowList(props: CheckboxRowListProps): JSX.Element {
  const groupId = createUniqueId();
  const inputs = new Map<string, HTMLInputElement>();

  const isGroupDisabled = (): boolean => props.disabled === true;
  const isInactive = (option: CheckboxRowOption): boolean =>
    isGroupDisabled() || isRowDisabled(option);
  const isPicked = (id: string): boolean => props.value.includes(id);

  // Why: the browser flips a checkbox before the consumer has stored the change. Re-applying the stored picks
  // keeps the DOM on them when the change is deferred, rejected or ignored.
  const syncChecked = (): void => {
    for (const option of props.options) {
      const input = inputs.get(option.id);
      if (input === undefined) continue;
      const checked = isPicked(option.id);
      input.checked = checked;
      input.defaultChecked = checked;
    }
  };

  const toggle = (option: CheckboxRowOption, checked: boolean): void => {
    if (isInactive(option) || checked === isPicked(option.id)) return;
    const next = checked
      ? [...props.value, option.id]
      : props.value.filter((id) => id !== option.id);
    props.onChange(next, option.id, checked);
  };

  return (
    <fieldset
      aria-label={props.label}
      aria-disabled={isGroupDisabled() ? 'true' : undefined}
      class={cn('ura-check-row-list', props.class)}
    >
      <For each={props.options}>
        {(option) => {
          const labelId = `${groupId}-${option.id}-label`;
          const descriptionId = `${groupId}-${option.id}-description`;
          const reasonId = `${groupId}-${option.id}-reason`;

          return (
            <label
              class="ura-check-row"
              data-checked={isPicked(option.id) ? 'true' : undefined}
              data-disabled={isInactive(option) ? 'true' : undefined}
            >
              <span class="ura-check-row-text">
                <span id={labelId} class="ura-check-row-label">
                  {option.label}
                </span>
                <Show when={option.description}>
                  <span id={descriptionId} class="ura-check-row-description">
                    {option.description}
                  </span>
                </Show>
                <Show when={option.disabledReason}>
                  <span id={reasonId} class="ura-check-row-reason">
                    {option.disabledReason}
                  </span>
                </Show>
              </span>
              <span class="ura-check-box inline-grid place-items-center shrink-0">
                <input
                  ref={(el) => {
                    inputs.set(option.id, el);
                  }}
                  type="checkbox"
                  class="ura-check-input col-start-1 row-start-1 m-0 appearance-none"
                  value={option.id}
                  checked={isPicked(option.id)}
                  disabled={isInactive(option)}
                  aria-labelledby={labelId}
                  aria-describedby={joinIds(
                    option.description !== undefined ? descriptionId : undefined,
                    option.disabledReason !== undefined ? reasonId : undefined,
                  )}
                  onChange={(event) => {
                    toggle(option, event.currentTarget.checked);
                    syncChecked();
                  }}
                />
                <span
                  aria-hidden="true"
                  class="ura-check-icon col-start-1 row-start-1 pointer-events-none flex items-center justify-center text-accent-on-solid"
                >
                  <CheckIcon />
                </span>
              </span>
            </label>
          );
        }}
      </For>
    </fieldset>
  );
}
