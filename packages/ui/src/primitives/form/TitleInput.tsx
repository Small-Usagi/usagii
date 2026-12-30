import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, Show } from 'solid-js';
import { createPrimitiveId, PrimitiveErrorNote } from '../shared';

/** Props for {@link TitleInput}. */
export interface TitleInputProps {
  readonly id?: string;
  /** Accessible name; the visible label belongs to the row around it. */
  readonly label: string;
  readonly value: string;
  /** `sm` is body text, as wide as what it says, for the heading of a pane. */
  readonly size?: 'sm' | undefined;
  /** Fixed sign before the text, such as `/` or `$`. Not part of the value. */
  readonly prefix?: string;
  readonly placeholder?: string;
  readonly disabled?: boolean;
  /** Puts the caret here when it appears, for pages that make something new. */
  readonly autofocus?: boolean;
  readonly error?: string;
  readonly onInput: (value: string) => void;
  readonly onKeyDown?: (event: KeyboardEvent) => void;
  readonly onBlur?: () => void;
  /** The field itself, for a menu item that puts the caret in it. */
  readonly fieldRef?: (field: HTMLInputElement) => void;
}

/**
 * @primitive TitleInput
 * @invariants
 * - A one-line field that reads as the title of the thing being edited: no box at rest, a soft fill on hover, and the
 *   normal field border and focus color while typing. Its text lines up with the edge of the row around it.
 * - The `prefix` is decoration: hidden from assistive tech, never in the value; clicking it focuses the field.
 * - An error shows under the field and turns the border red, so the field is also recognizable without hover.
 * - `size="sm"` grows with its text and cuts a long one off with an ellipsis; the caller saves on blur.
 * - Zero `features/*`, `adapters/*`, or domain-schema imports.
 * @consumers Settings → Skills and Commands, `AutomationBuilder`, `SessionHeading` (`sm`)
 */
export function TitleInput(props: TitleInputProps): JSX.Element {
  const fieldId = createPrimitiveId('title-input', props.id);
  const [field, setField] = createSignal<HTMLInputElement>();
  const fieldRef = createMemo(() => props.fieldRef);
  createEffect(
    () => (props.autofocus ? field() : undefined),
    (el) => {
      el?.focus({ preventScroll: true });
    },
  );
  return (
    <div class="ura-title-input-wrap">
      <label
        class="ura-title-input"
        data-size={props.size}
        data-invalid={props.error ? 'true' : undefined}
        data-disabled={props.disabled ? 'true' : undefined}
      >
        <Show when={props.prefix}>
          <span class="ura-title-input-prefix" aria-hidden="true">
            {props.prefix}
          </span>
        </Show>
        <input
          ref={(el) => {
            setField(el);
            fieldRef()?.(el);
          }}
          id={fieldId}
          type="text"
          value={props.value}
          placeholder={props.placeholder}
          disabled={props.disabled}
          spellcheck="false"
          autocomplete="off"
          aria-label={props.label}
          aria-invalid={props.error ? 'true' : undefined}
          aria-describedby={props.error ? `${fieldId}-error` : undefined}
          onInput={(event) => props.onInput(event.currentTarget.value)}
          onKeyDown={(event) => props.onKeyDown?.(event)}
          onBlur={() => props.onBlur?.()}
        />
      </label>
      <Show when={props.error}>
        {(message) => <PrimitiveErrorNote id={`${fieldId}-error`} message={message()} />}
      </Show>
    </div>
  );
}
