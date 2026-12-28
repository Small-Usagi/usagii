import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import { Plus } from '../icon';

/** Props for {@link TokenPicker}. */
export interface TokenPickerProps {
  readonly label: string;
  /** What the choice amounts to, such as "2 chosen". */
  readonly summary: string;
  /** Always offered, in this order. */
  readonly common: readonly string[];
  readonly value: readonly string[];
  readonly addLabel: string;
  readonly inputLabel: string;
  /** The most characters one typed entry may have. */
  readonly maxLength?: number;
  readonly onChange: (value: string[]) => void;
}

/**
 * @primitive TokenPicker
 * @invariants
 * - Any number of names, code style: the common ones are toggles, and the last button turns into a field for others.
 * - Enter adds what was typed and keeps the field open, leaving the field adds it too, Escape drops it. Spaces,
 *   commas and `|` separate names.
 * - A typed name stays as a toggle after it is switched off, so a wrong click loses nothing.
 * - Controlled: it shows `value` and only reports a change.
 * - Zero `features/*`, `adapters/*` or domain-schema imports.
 * @consumers `AutomationHooks` (`features/automations`: tools)
 */
export function TokenPicker(props: TokenPickerProps): JSX.Element {
  const [isAdding, setIsAdding] = createSignal(false);
  const [draft, setDraft] = createSignal('');
  const [field, setField] = createSignal<HTMLInputElement | null>(null);
  const [addButton, setAddButton] = createSignal<HTMLButtonElement | null>(null);
  let returnsFocus = false;
  const shown = createMemo<string[]>((last) => [
    ...new Set([...props.common, ...(last ?? []), ...props.value]),
  ]);

  createEffect(field, (element) => element?.focus());
  createEffect(addButton, (element) => {
    if (returnsFocus) element?.focus();
    returnsFocus = false;
  });

  const add = (): void => {
    const names = draft()
      .split(/[\s,|]+/)
      .filter(Boolean);
    setDraft('');
    if (names.length > 0) props.onChange([...new Set([...props.value, ...names])]);
  };
  const close = (): void => {
    returnsFocus = true;
    setDraft('');
    setIsAdding(false);
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.isComposing) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      if (draft().trim() === '') close();
      else add();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  };

  return (
    <fieldset class="ura-token-picker" aria-label={props.label}>
      <div class="ura-token-picker-head">
        <span class="ura-headline-label" aria-hidden="true">
          {props.label}
        </span>
        <span aria-live="polite">{props.summary}</span>
      </div>
      <div class="ura-token-picker-row">
        <For each={shown()}>
          {(name) => (
            <button
              type="button"
              class="ura-token"
              aria-pressed={props.value.includes(name) ? 'true' : 'false'}
              onClick={() =>
                props.onChange(
                  props.value.includes(name)
                    ? props.value.filter((entry) => entry !== name)
                    : [...props.value, name],
                )
              }
            >
              {name}
            </button>
          )}
        </For>
        <Show
          when={isAdding()}
          fallback={
            <button
              type="button"
              class="ura-token is-add"
              ref={setAddButton}
              onClick={() => setIsAdding(true)}
            >
              <Plus class="stroke-icon" aria-hidden="true" />
              {props.addLabel}
            </button>
          }
        >
          <input
            type="text"
            class="ura-token is-field"
            aria-label={props.inputLabel}
            placeholder={props.inputLabel}
            spellcheck={false}
            autocomplete="off"
            maxlength={props.maxLength}
            value={draft()}
            ref={setField}
            onInput={(event) => setDraft(event.currentTarget.value)}
            onKeyDown={onKeyDown}
            onBlur={() => {
              add();
              setIsAdding(false);
            }}
          />
        </Show>
      </div>
    </fieldset>
  );
}
