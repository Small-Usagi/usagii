import type { JSX } from '@solidjs/web';
import { createSignal, Show } from 'solid-js';
import type { SupportedLocale } from '../../i18n/types';
import { cn } from '../../lib/cn';
import { Eye, EyeOff, X } from '../../primitives/icon';
import {
  createPrimitiveId,
  PrimitiveErrorNote,
  PrimitiveStatusNote,
  usePrimitiveTranslate,
} from './shared';

/**
 * Props for {@link Input}.
 */
export interface InputProps {
  readonly id?: string;
  readonly label: JSX.Element;
  /** Keep the label for assistive tech only (e.g. inside a `<PropertyRow />` that already shows it). */
  readonly hideLabel?: boolean;
  readonly value: string;
  readonly placeholder?: string;
  readonly type?: 'text' | 'search' | 'url' | 'email' | 'password';
  readonly autocomplete?: 'off';
  /** With `type: 'password'`, adds an eye button that shows or hides the typed value. */
  readonly revealable?: boolean;
  readonly spellcheck?: boolean;
  readonly disabled?: boolean;
  /** Selectable, readable value that cannot be edited; unlike disabled it keeps normal contrast. */
  readonly readOnly?: boolean;
  readonly loading?: boolean;
  readonly loadingText?: string;
  readonly required?: boolean;
  readonly clearable?: boolean;
  readonly helperText?: string;
  /** Hard cap; shows a `used / max` counter under the field. */
  readonly maxLength?: number;
  /** With `maxLength`, show the counter only once the text is at least this long (default `0`: always). */
  readonly showCountFrom?: number;
  readonly error?: string;
  readonly locale?: SupportedLocale;
  /** Renders the field in monospace (`font-code`) for commands, paths, and identifiers. */
  readonly monospace?: boolean;
  readonly onInput: (value: string) => void;
  readonly onKeyDown?: (event: KeyboardEvent) => void;
  readonly inputRef?: (el: HTMLInputElement) => void;
}

/**
 * @primitive Input
 * @invariants
 * - Recessed `36px` tall field (`rounded-control`, `12px` radius) with subtle border (`--ura-border-subtle`), linked label, optional clear pill, helper text, and error-shake validation alert.
 * - `maxLength` is enforced by the element and mirrored by a live `used / max` counter (as on
 *   `Textarea`); `showCountFrom` hides that counter until the text reaches the given length.
 * - `readOnly` preserves normal contrast, focus and text selection; `disabled` blocks interaction. Neither changes the stored value.
 * - Merges state classes exclusively through `cn()` with zero `classList` usage.
 * @consumers `BrowserPreviewPanel`, settings forms, custom provider & auth modals
 */
export function Input(props: InputProps): JSX.Element {
  const t = usePrimitiveTranslate(() => props.locale);
  const inputId = createPrimitiveId('input', props.id);
  const helperId = `${inputId}-helper`;
  const errorId = `${inputId}-error`;
  const statusId = `${inputId}-status`;
  const counterId = `${inputId}-count`;
  let inputEl: HTMLInputElement | undefined;

  const hasHelper = (): boolean => props.helperText !== undefined && props.helperText.length > 0;
  const hasError = (): boolean => props.error !== undefined && props.error.length > 0;
  const showCounter = (): boolean =>
    props.maxLength !== undefined && props.value.length >= (props.showCountFrom ?? 0);
  const [revealed, setRevealed] = createSignal(false);
  const canReveal = (): boolean => Boolean(props.revealable) && props.type === 'password';
  const inputType = (): string => (canReveal() && revealed() ? 'text' : (props.type ?? 'text'));

  const showClear = (): boolean =>
    Boolean(
      props.clearable &&
        props.value.length > 0 &&
        !props.disabled &&
        !props.readOnly &&
        !props.loading,
    );

  const describedBy = (): string | undefined => {
    const ids: string[] = [];
    if (hasHelper()) {
      ids.push(helperId);
    }
    if (showCounter()) {
      ids.push(counterId);
    }
    if (hasError()) {
      ids.push(errorId);
    }
    return ids.length > 0 ? ids.join(' ') : undefined;
  };

  const handleClear = (): void => {
    props.onInput('');
    inputEl?.focus();
  };

  return (
    <div class={cn('flex flex-col font-ui', !props.hideLabel && 'gap-2')}>
      <div class={props.hideLabel ? 'sr-only' : 'flex items-center justify-between gap-2'}>
        <label for={inputId} class="text-body font-label text-fg-primary">
          {props.label}
        </label>
        <Show when={props.required}>
          <span class="text-caption text-fg-muted">{t('primitive.required')}</span>
        </Show>
      </div>
      <div class="relative flex items-center">
        <input
          ref={(el) => {
            inputEl = el;
            props.inputRef?.(el);
          }}
          id={inputId}
          type={inputType()}
          autocomplete={props.autocomplete}
          spellcheck={
            props.spellcheck === undefined ? undefined : props.spellcheck ? 'true' : 'false'
          }
          value={props.value}
          placeholder={props.placeholder}
          disabled={props.disabled}
          readonly={props.readOnly}
          required={props.required}
          maxlength={props.maxLength}
          aria-required={props.required ? 'true' : undefined}
          aria-busy={props.loading ? 'true' : undefined}
          aria-invalid={hasError() ? 'true' : undefined}
          aria-describedby={describedBy()}
          class={cn(
            'ura-input-field w-full min-h-control-height px-control-padding-inline py-control-padding-block rounded-control bg-bg-canvas border border-solid text-body text-fg-primary placeholder:text-fg-muted hover:border-border-strong focus-visible:outline-none focus-visible:border-border-strong disabled:bg-element-fill-rest disabled:text-fg-disabled disabled:cursor-not-allowed transition-colors duration-fast ease-motion',
            // Form fields don't inherit the page font, so name it either way.
            props.monospace ? 'font-code' : 'font-ui',
            hasError() ? 'border-safety-error-border' : 'border-border-subtle',
            showClear() && canReveal() ? 'pr-14' : (showClear() || canReveal()) && 'pr-8',
          )}
          onInput={(event) => props.onInput(event.currentTarget.value)}
          onKeyDown={(event) => props.onKeyDown?.(event)}
        />
        <Show when={canReveal()}>
          <button
            type="button"
            aria-label={revealed() ? t('primitive.hidePassword') : t('primitive.showPassword')}
            aria-pressed={revealed() ? 'true' : 'false'}
            aria-controls={inputId}
            disabled={props.disabled}
            class="absolute right-1.5 w-6 h-6 inline-flex items-center justify-center rounded-pill border-0 bg-transparent hover:bg-element-fill-hover text-fg-muted hover:text-fg-primary p-0 cursor-pointer disabled:cursor-not-allowed focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring active:scale-press active:duration-press active:ease-press transition-colors duration-fast ease-motion"
            onClick={() => setRevealed((prev) => !prev)}
          >
            <Show
              when={revealed()}
              fallback={<Eye class="w-3.5 h-3.5 stroke-icon shrink-0" aria-hidden="true" />}
            >
              <EyeOff class="w-3.5 h-3.5 stroke-icon shrink-0" aria-hidden="true" />
            </Show>
          </button>
        </Show>
        <Show when={showClear()}>
          <button
            type="button"
            aria-label={t('primitive.clear')}
            // With Reveal also shown, Clear takes its own slot to the left so the two never overlap.
            class={cn(
              'absolute w-5 h-5 inline-flex items-center justify-center rounded-pill border-0 bg-transparent hover:bg-element-fill-hover text-fg-muted hover:text-fg-primary p-0 cursor-pointer focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring active:scale-press active:duration-press active:ease-press transition-colors duration-fast ease-motion',
              canReveal() ? 'right-8' : 'right-2',
            )}
            data-input-clear="true"
            onClick={handleClear}
          >
            <X class="w-3 h-3 stroke-icon shrink-0" aria-hidden="true" />
          </button>
        </Show>
      </div>
      <Show when={hasHelper() || showCounter()}>
        <div class="flex items-start justify-between gap-2">
          <span id={helperId} class="text-caption font-ui text-fg-secondary">
            {props.helperText}
          </span>
          <Show when={showCounter() ? props.maxLength : undefined}>
            {(max) => (
              <span id={counterId} class="text-caption font-ui text-fg-muted tabular-nums">
                {`${String(props.value.length)} / ${String(max())}`}
              </span>
            )}
          </Show>
        </div>
      </Show>
      <Show when={props.loading}>
        <PrimitiveStatusNote id={statusId} loading text={props.loadingText} locale={props.locale} />
      </Show>
      <Show when={props.error}>
        {(message) => <PrimitiveErrorNote id={errorId} message={message()} />}
      </Show>
    </div>
  );
}
