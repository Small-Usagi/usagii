import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import {
  createPrimitiveId,
  PrimitiveErrorNote,
  PrimitiveStatusNote,
  SpinnerIcon,
} from '../../components/primitives/shared';
import type { SupportedLocale } from '../../i18n/types';
import { cn } from '../../lib/cn';

/**
 * Visual variant of {@link Button}.
 */
export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'destructive';

/**
 * Semantic tone modifier for secondary/ghost {@link Button} triggers.
 */
export type ButtonTone = 'default' | 'info';

/**
 * Standard button size scale shared across button primitives (`sm` 28px, `md` 32px default, `lg` 38px).
 */
export type StandardButtonSize = 'sm' | 'md' | 'lg';

/** Ordered list of standard button sizes for tooling and showcases. */
export const STANDARD_BUTTON_SIZES: readonly StandardButtonSize[] = ['sm', 'md', 'lg'];

/**
 * Desktop height & padding scale of {@link Button} (kit spec: XS 24px dense inline, SM 28px, MD 32px default, LG 38px).
 * Note: `md` (`32px / 16px`) satisfies strict mod-4 / mod-8 DPR parity; `xs` (`24/12`), `sm` (`28/14`), and `lg` (`38/18`)
 * retain existing desktop density heights with even icon sizes (rounding at 125% / 175% DPI).
 */
export type ButtonSize = 'xs' | StandardButtonSize;

/**
 * Semantic radius contract of {@link Button} (`pill` = 9999px standalone control, `row` = 8px stacked list row).
 */
export type ButtonRadius = 'pill' | 'row';

/**
 * What moves with the pointer. On `:active`, surface and content always shrink together to `0.95`.
 * - `surface`: press only (labeled buttons, pills, rounded-rect).
 * - `glyph`: press, and the icon grows on hover (icon-only buttons).
 * - `none`: disables press scale (used automatically when disabled or loading).
 */
export type ButtonPressMode = 'surface' | 'glyph' | 'none';

/**
 * Props for {@link Button}.
 */
export interface ButtonProps {
  readonly variant?: ButtonVariant;
  readonly tone?: ButtonTone;
  readonly size?: ButtonSize;
  readonly radius?: ButtonRadius;
  readonly pressMode?: ButtonPressMode;
  readonly fullWidth?: boolean;
  readonly leadingIcon?: JSX.Element;
  readonly trailingIcon?: JSX.Element;
  /** Click ring burst (`data-ripple="true"`). Enabled by default; pass `false` to opt out. */
  readonly ripple?: boolean;
  readonly shine?: boolean;
  readonly type?: 'button' | 'submit' | 'reset';
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly loadingLabel?: string;
  readonly error?: string;
  readonly locale?: SupportedLocale;
  readonly compact?: boolean;
  readonly iconOnly?: boolean;
  readonly title?: string;
  readonly dataTooltip?: string;
  readonly class?: string;
  readonly onClick?: JSX.EventHandlerUnion<HTMLButtonElement, MouseEvent>;
  readonly onMouseDown?: JSX.EventHandlerUnion<HTMLButtonElement, MouseEvent>;
  readonly onMouseEnter?: JSX.EventHandlerUnion<HTMLButtonElement, MouseEvent>;
  readonly onMouseLeave?: JSX.EventHandlerUnion<HTMLButtonElement, MouseEvent>;
  readonly onFocus?: JSX.EventHandlerUnion<HTMLButtonElement, FocusEvent>;
  readonly onBlur?: JSX.EventHandlerUnion<HTMLButtonElement, FocusEvent>;
  readonly onKeyDown?: JSX.EventHandlerUnion<HTMLButtonElement, KeyboardEvent>;
  readonly ariaLabel?: string;
  readonly ariaDescribedBy?: string;
  readonly 'aria-describedby'?: string;
  readonly ariaHasPopup?: 'menu' | 'listbox' | 'dialog';
  readonly ariaExpanded?: boolean;
  readonly ariaControls?: string;
  readonly ariaPressed?: boolean;
  readonly id?: string;
  readonly ref?: (el: HTMLButtonElement) => void;
  readonly children?: JSX.Element;
}

const SIZE_CLASSES: Readonly<Record<ButtonSize, string>> = {
  xs: 'ura-btn-xs',
  sm: 'ura-btn-sm ura-btn-compact',
  md: 'ura-btn-md',
  lg: 'ura-btn-lg',
};

const ICON_SIZE_BY_BTN_SIZE: Readonly<Record<ButtonSize, string>> = {
  xs: '12',
  sm: '14',
  md: '16',
  lg: '18',
};

const VARIANT_TEXT_CLASSES: Readonly<Record<ButtonVariant, string>> = {
  primary: 'font-heading text-accent-on-solid',
  secondary: 'text-fg-primary aria-pressed:text-accent-fg aria-invalid:text-safety-error-fg',
  ghost: 'text-fg-primary aria-pressed:text-accent-fg aria-invalid:text-safety-error-fg',
  destructive: 'text-safety-error-fg hover:text-safety-error-on-solid',
};

function opticalPaddingClass(
  size: ButtonSize,
  iconOnly: boolean,
  hasLeading: boolean,
  hasTrailing: boolean,
): string {
  if (iconOnly) return 'p-0';
  const compact = size === 'xs' || size === 'sm';
  if (hasLeading && hasTrailing) return compact ? 'px-2.5' : 'px-3';
  if (hasLeading) return compact ? 'ps-2.5 pe-3.5' : 'ps-3 pe-4';
  if (hasTrailing) return compact ? 'ps-3.5 pe-2.5' : 'ps-4 pe-3';
  return compact ? 'px-3.5' : 'px-4';
}

/**
 * @primitive Button
 * @invariants
 * - Canonical home in `packages/ui/src/primitives/controls/Button.tsx` (`components/primitives/Button.tsx` re-exports it).
 * - Implements the 4-node optical centering DOM split:
 *   1. Stationary outer `<button>` (`position: relative; flex-shrink: 0`) with unclipped `:focus-visible` outline and badge anchor.
 *   2. `.ura-btn-visual` carrying background, resting `1px solid transparent` border (transitioning `border-color` only), border-radius, optional shine, and the press shrink it shares with `.ura-btn-content`.
 *   3. `.ura-icon-frame` (`data-ura-icon="true"`) inside `<Icon />` carrying static optical offset and atomic RTL mirroring.
 *   4. `.ura-icon-glyph` (`<svg>`) carrying pixel-aligned hover scale exclusively when `data-press-mode="glyph"`.
 * - Presses as a whole: `.ura-btn-visual` and `.ura-btn-content` shrink together to `0.95`, whatever the button holds.
 * - Enforces mutually exclusive `data-press-mode="surface" | "glyph" | "none"` (`none` when `:disabled`, `aria-disabled="true"`, or `data-loading="true"`).
 * - `loading` puts a spinner in the leading slot beside the label; with `iconOnly` it replaces the icon, so the button keeps its size.
 * - Pill-shaped action trigger (`rounded-pill` default, `rounded-control` when `radius="row"`) with `xs` (24px / 12px icon), `sm` (28px / 14px icon), `md` (32px / 16px icon, strict mod-4/mod-8), and `lg` (38px / 18px icon) scale.
 * - Logical RTL-safe optical padding (`ps-2.5 pe-3.5` / `ps-3 pe-4` leading icon, `ps-3.5 pe-2.5` / `ps-4 pe-3` trailing icon, `px-2.5` / `px-3` dual icon, `px-3.5` / `px-4` text-only, `p-0` icon-only) with `gap-1.5` and `leading-none`, merged via `cn()`.
 * @consumers `<PillButton />`, `<IconButton />`, dialogs, onboarding/setup actions, inspector actions, confirmation prompts
 */
export function Button(props: ButtonProps): JSX.Element {
  const errorId = createPrimitiveId('button-error');

  const variant = (): ButtonVariant => props.variant ?? 'secondary';
  const resolvedSize = (): ButtonSize => props.size ?? (props.compact ? 'sm' : 'md');
  const radius = (): ButtonRadius => props.radius ?? 'pill';
  const isBlocked = (): boolean => Boolean(props.disabled || props.loading);
  const hasError = (): boolean => props.error !== undefined && props.error.length > 0;
  const hasLeading = (): boolean => Boolean(props.leadingIcon || props.loading);
  const hasTrailing = (): boolean => Boolean(props.trailingIcon);
  const resolvedPressMode = (): ButtonPressMode => {
    if (isBlocked()) return 'none';
    if (props.pressMode !== undefined) return props.pressMode;
    return props.iconOnly ? 'glyph' : 'surface';
  };

  const describedBy = (): string | undefined => {
    const ids: string[] = [];
    const customDescribedBy = props.ariaDescribedBy ?? props['aria-describedby'];
    if (customDescribedBy !== undefined && customDescribedBy.length > 0) {
      ids.push(customDescribedBy);
    }
    if (hasError()) {
      ids.push(errorId);
    }
    return ids.length > 0 ? ids.join(' ') : undefined;
  };

  // Focus, blur and mouse enter/leave are not delegated, so an undefined prop would be attached as
  // a native listener. Always attach a function and forward to the caller's handler when given.
  const forward =
    <E extends Event>(pick: () => JSX.EventHandlerUnion<HTMLButtonElement, E> | undefined) =>
    (event: E & { currentTarget: HTMLButtonElement; target: Element }): void => {
      const handler = pick();
      if (typeof handler === 'function') {
        handler(event);
      } else if (Array.isArray(handler)) {
        handler[0](handler[1], event);
      }
    };
  const handleFocus = forward<FocusEvent>(() => props.onFocus);
  const handleBlur = forward<FocusEvent>(() => props.onBlur);
  const handleMouseEnter = forward<MouseEvent>(() => props.onMouseEnter);
  const handleMouseLeave = forward<MouseEvent>(() => props.onMouseLeave);

  const handleClick: JSX.EventHandler<HTMLButtonElement, MouseEvent> = (event) => {
    if (isBlocked()) {
      event.preventDefault();
      return;
    }
    const handler = props.onClick;
    if (typeof handler === 'function') {
      handler(event);
    } else if (Array.isArray(handler)) {
      handler[0](handler[1], event);
    }
  };

  const handleKeyDown: JSX.EventHandler<HTMLButtonElement, KeyboardEvent> = (event) => {
    if (isBlocked() && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      return;
    }
    const handler = props.onKeyDown;
    if (typeof handler === 'function') {
      handler(event);
    } else if (Array.isArray(handler)) {
      handler[0](handler[1], event);
    }
  };

  return (
    <div
      class={cn(
        'inline-flex flex-col items-start gap-2',
        props.compact && 'min-w-0 max-w-full',
        props.fullWidth && 'w-full min-w-0',
      )}
    >
      <button
        id={props.id}
        ref={props.ref}
        type={props.type ?? 'button'}
        title={props.title}
        data-tooltip={props.dataTooltip}
        data-variant={variant()}
        data-tone={props.tone && props.tone !== 'default' ? props.tone : undefined}
        data-size={resolvedSize()}
        data-radius={radius()}
        data-press-mode={resolvedPressMode()}
        data-loading={props.loading ? 'true' : undefined}
        data-icon-size={props.iconOnly ? ICON_SIZE_BY_BTN_SIZE[resolvedSize()] : undefined}
        data-ripple={props.ripple !== false && !isBlocked() ? 'true' : undefined}
        disabled={Boolean(props.disabled)}
        aria-disabled={props.disabled ? 'true' : undefined}
        aria-busy={props.loading ? 'true' : undefined}
        aria-invalid={hasError() ? 'true' : undefined}
        aria-label={props.ariaLabel}
        aria-describedby={describedBy()}
        aria-haspopup={props.ariaHasPopup}
        aria-expanded={
          props.ariaExpanded === undefined ? undefined : props.ariaExpanded ? 'true' : 'false'
        }
        aria-controls={props.ariaControls}
        aria-pressed={
          props.ariaPressed === undefined ? undefined : props.ariaPressed ? 'true' : 'false'
        }
        onClick={handleClick}
        onMouseDown={props.onMouseDown}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        onFocus={handleFocus}
        onBlur={handleBlur}
        onKeyDown={handleKeyDown}
        class={cn(
          'ura-btn relative shrink-0 inline-flex items-center justify-center gap-1.5 h-control-height border-0 bg-transparent font-ui font-label text-body leading-none cursor-pointer focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring disabled:text-fg-muted disabled:cursor-not-allowed aria-busy:cursor-progress',
          radius() === 'row' ? 'rounded-control' : 'rounded-pill',
          props.fullWidth && 'w-full',
          SIZE_CLASSES[resolvedSize()],
          opticalPaddingClass(resolvedSize(), Boolean(props.iconOnly), hasLeading(), hasTrailing()),
          props.iconOnly && 'ura-btn-icon-only ura-icon-btn',
          VARIANT_TEXT_CLASSES[variant()],
          props.tone === 'info' && variant() === 'secondary' && 'ura-btn-tone-info',
          !isBlocked() && (props.iconOnly ? 'ura-icon-pressable' : 'ura-btn-kinetic ura-pressable'),
          props.class,
        )}
      >
        <span aria-hidden="true" class={cn('ura-btn-visual', props.shine && 'ura-btn-shine')} />
        {/*
          Everything inside presses as one group, so the icon and the label shrink toward the
          button's middle together instead of each around its own centre.
        */}
        <span class="ura-btn-content inline-flex min-w-0 items-center justify-center gap-1.5 leading-none">
          <Show when={props.loading}>
            <span class="inline-flex items-center justify-center shrink-0">
              <SpinnerIcon />
            </span>
          </Show>
          <Show when={!props.loading && props.leadingIcon}>
            <span class="inline-flex items-center justify-center shrink-0" aria-hidden="true">
              {props.leadingIcon}
            </span>
          </Show>
          {/* An icon-only button has room for one glyph: the spinner takes the icon's place. */}
          <Show when={props.children !== undefined && !(props.iconOnly && props.loading)}>
            <span class="inline-flex min-w-0 items-center justify-center gap-1.5 leading-none">
              {props.children}
            </span>
          </Show>
          <Show when={props.trailingIcon}>
            <span class="inline-flex items-center justify-center shrink-0" aria-hidden="true">
              {props.trailingIcon}
            </span>
          </Show>
        </span>
      </button>
      {/* The spinner inside the button is the visible cue; the note only announces the wait. */}
      <Show when={props.loading}>
        <span class="sr-only">
          <PrimitiveStatusNote loading text={props.loadingLabel} locale={props.locale} />
        </span>
      </Show>
      <Show when={hasError()}>
        <PrimitiveErrorNote id={errorId} message={props.error ?? ''} />
      </Show>
    </div>
  );
}
