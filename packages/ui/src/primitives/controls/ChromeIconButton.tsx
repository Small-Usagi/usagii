import type { JSX } from '@solidjs/web';
import { cn } from '../../lib/cn';
import type { StandardButtonSize } from './Button';

/** Closed visual recipes for shell chrome icon buttons. */
export type ChromeIconButtonVariant = 'rail' | 'nav' | 'toolbar';

/** Props for {@link ChromeIconButton}. */
export interface ChromeIconButtonProps {
  /** Required accessible name; also used as the fallback tooltip. */
  readonly ariaLabel: string;
  readonly icon: () => JSX.Element;
  readonly variant: ChromeIconButtonVariant;
  /** Standardized square size (`sm` 28px, `md` 40px `--ura-control-height`, `lg` 38px). Defaults per variant (`toolbar` → `sm`, `rail`/`nav` → `md`). */
  readonly size?: StandardButtonSize;
  readonly pressed?: boolean;
  /** Keep `aria-pressed` semantics without painting a persistent active background fill. */
  readonly quietPressed?: boolean;
  readonly title?: string;
  readonly disabled?: boolean;
  readonly class?: string;
  readonly ariaHasPopup?: 'menu' | 'listbox' | 'dialog';
  readonly ariaExpanded?: boolean;
  readonly ariaControls?: string;
  readonly railItemId?: string;
  readonly shortcut?: string;
  readonly ref?: (el: HTMLButtonElement) => void;
  readonly onClick?: JSX.EventHandlerUnion<HTMLButtonElement, MouseEvent>;
  readonly onPointerEnter?: JSX.EventHandlerUnion<HTMLButtonElement, PointerEvent>;
}

const BASE_CLASS =
  'ura-chrome-icon-btn ura-icon-btn relative shrink-0 inline-flex items-center justify-center border-0 bg-transparent text-fg-secondary cursor-pointer focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring disabled:text-fg-disabled disabled:cursor-not-allowed';

const PRESSED_TEXT_CLASS = 'aria-pressed:text-fg-primary';

const DEFAULT_SIZE_BY_VARIANT: Readonly<Record<ChromeIconButtonVariant, StandardButtonSize>> = {
  rail: 'md',
  nav: 'md',
  toolbar: 'sm',
};

const SIZE_CLASS: Readonly<Record<StandardButtonSize, string>> = {
  sm: 'w-7 h-7 rounded-row',
  md: 'w-control-height h-control-height rounded-control',
  lg: 'ura-chrome-btn-lg rounded-control',
};

const ICON_SIZE_BY_CHROME_SIZE: Readonly<Record<StandardButtonSize, string>> = {
  sm: '14',
  md: '16',
  lg: '18',
};

const VARIANT_CLASS: Readonly<Record<ChromeIconButtonVariant, string>> = {
  rail: 'p-0 shrink-0 leading-none font-label ura-icon-pressable',
  nav: 'font-label',
  toolbar: 'p-0 shrink-0 hover:text-fg-primary ura-icon-pressable',
};

/**
 * @primitive ChromeIconButton
 * @invariants
 * - Shared icon-only chrome button with three closed visual recipes (`rail`, `nav`, `toolbar`) and `sm` (28px), `md` (40px via `--ura-control-height`), and `lg` (38px) sizes (`data-size`; pre-existing `md = 40px` vs `lg = 38px` heights are preserved to keep rail/shell density intact).
 * - Implements the 4-node DOM split: stationary outer `<button>`, `.ura-btn-visual` surface layer (resting `1px solid transparent` border, hover/pressed fills), and inner `<Icon />` (`.ura-icon-frame` + `.ura-icon-glyph`) driven by `data-press-mode="glyph"` (surface and icon shrink together on press, the icon grows on hover; `nav` uses `"surface"`, press only; `"none"` when disabled).
 * - `pressed` sets `aria-pressed`; it paints `--ura-element-fill-selected` + `fg-primary` unless `quietPressed`, which keeps `aria-pressed` semantics without a persistent active fill.
 * - Requires `ariaLabel`; renders one native button with no outer wrapper so layout and drag regions stay unchanged.
 * @consumers `<ActivityRailItem />`, `AppShell.tsx`, `<ThreadSidebar />`, `<InspectorTitlebarButton />`, `<WindowControls />`
 */
export function ChromeIconButton(props: ChromeIconButtonProps): JSX.Element {
  const resolvedSize = (): StandardButtonSize =>
    props.size ?? DEFAULT_SIZE_BY_VARIANT[props.variant];
  const pressMode = (): 'surface' | 'glyph' | 'none' =>
    props.disabled ? 'none' : props.variant === 'nav' ? 'surface' : 'glyph';

  return (
    <button
      ref={props.ref}
      type="button"
      data-size={resolvedSize()}
      data-chrome-variant={props.variant}
      data-quiet-pressed={props.quietPressed ? 'true' : undefined}
      data-press-mode={pressMode()}
      data-icon-size={ICON_SIZE_BY_CHROME_SIZE[resolvedSize()]}
      data-ripple={!props.disabled ? 'true' : undefined}
      data-rail-item={props.railItemId}
      data-shortcut={props.shortcut}
      aria-label={props.ariaLabel}
      aria-pressed={props.pressed === undefined ? undefined : props.pressed ? 'true' : 'false'}
      aria-disabled={props.disabled ? 'true' : undefined}
      aria-haspopup={props.ariaHasPopup}
      aria-expanded={props.ariaExpanded ? 'true' : 'false'}
      aria-controls={props.ariaControls}
      title={props.title ?? props.ariaLabel}
      disabled={props.disabled}
      onClick={props.onClick}
      onPointerEnter={props.onPointerEnter}
      class={cn(
        BASE_CLASS,
        !props.quietPressed && PRESSED_TEXT_CLASS,
        SIZE_CLASS[resolvedSize()],
        VARIANT_CLASS[props.variant],
        props.class,
      )}
    >
      <span aria-hidden="true" class="ura-btn-visual" />
      <span class="ura-btn-content inline-flex items-center justify-center">{props.icon()}</span>
    </button>
  );
}
