import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, Show } from 'solid-js';
import type { SupportedLocale } from '../../i18n/types';
import { cn } from '../../lib/cn';
import { ownerDocumentOf } from '../../lib/own-window';
import { createPrimitiveId, PrimitiveErrorNote, PrimitiveStatusNote } from '../shared';
import { createPopoverBloom, PopoverPortal } from './PopoverPortal';

const DEFAULT_TOOLTIP_MAX_WIDTH_PX = 280;
const DEFAULT_TOOLTIP_OFFSET_PX = 8;

/**
 * Trigger event handlers and ARIA attributes injected by {@link Tooltip} into its child render prop.
 */
export interface TooltipTriggerProps {
  readonly 'aria-describedby': string | undefined;
  readonly onMouseEnter: () => void;
  readonly onMouseLeave: () => void;
  readonly onFocus: () => void;
  readonly onBlur: () => void;
}

/**
 * Props for {@link Tooltip}.
 */
export interface TooltipProps {
  readonly id?: string;
  readonly content: JSX.Element;
  /** Preferred side relative to the trigger (`'up'` default, auto-flips to avoid clipping). */
  readonly placement?: 'up' | 'down' | 'left';
  /** Cross-axis alignment relative to the trigger (`'center'` default). */
  readonly align?: 'start' | 'center' | 'end';
  /** Maximum tooltip width in pixels before text wraps (`280` default; always clamped to viewport). */
  readonly maxWidth?: number;
  /** Gap in pixels between the trigger and the tooltip (`8` default). */
  readonly offsetPx?: number;
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly loadingText?: string;
  readonly error?: string;
  readonly defaultOpen?: boolean;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly locale?: SupportedLocale;
  /** The element it points at when it wraps none, such as the highlighted row of a list. Drive `open` with it. */
  readonly anchorEl?: () => HTMLElement | undefined;
  readonly children?: (triggerProps: TooltipTriggerProps) => JSX.Element;
}

/**
 * @primitive Tooltip
 * @invariants
 * - Mounts its `role="tooltip"` surface through {@link PopoverPortal} + {@link createPopoverBloom} so opening
 *   never shifts layout, flips cleanly within viewport bounds, and plays an interruptible `snappy`-spring origin
 *   bloom (scale `0.9 → 1` anchored to the trigger, retained inert exit on close, reduced-motion aware).
 * - Enforces `rounded-row` (`8px`) frosted glass styling, `pointer-events: none`, a viewport-clamped `maxWidth`
 *   (default `280px`), and `whitespace-normal` + `overflow-wrap: anywhere` so long text or unbroken tokens wrap
 *   and never overflow the surface.
 * - With `anchorEl` it wraps nothing and takes no space; the owner opens it and says what it points at.
 * - Links to its trigger, or to `anchorEl`, via `aria-describedby` while open and dismisses on `Escape`. Other ids on
 *   the `anchorEl` stay.
 * - Zero imports from `features/*`, `adapters/*`, or domain schemas.
 * @consumers Any trigger needing rich JSX tooltip content, `<ComposerTriggerPopover />` (a row's path, through `anchorEl`), `packages/ui/src/dev/kit/docs/overlays.tsx`
 */
export function Tooltip(props: TooltipProps): JSX.Element {
  const tooltipId = createPrimitiveId('tooltip', props.id);
  const [uncontrolledOpen, setUncontrolledOpen] = createSignal(Boolean(props.defaultOpen));
  const [wrapEl, setWrapEl] = createSignal<HTMLElement | undefined>();
  const anchorEl = (): HTMLElement | undefined => props.anchorEl?.() ?? wrapEl();
  const [panelEl, setPanelEl] = createSignal<HTMLElement | undefined>();

  const isControlled = (): boolean => props.open !== undefined;
  const isOpen = (): boolean => {
    if (props.disabled) {
      return false;
    }
    return isControlled() ? Boolean(props.open) : uncontrolledOpen();
  };
  const hasError = (): boolean => props.error !== undefined && props.error.length > 0;
  const bloom = createPopoverBloom(isOpen);

  createEffect(bloom.present, (present) => {
    if (!present) {
      setPanelEl(undefined);
    }
  });

  const setOpen = (next: boolean): void => {
    if (props.disabled || next === isOpen()) {
      return;
    }
    if (!isControlled()) {
      setUncontrolledOpen(next);
    }
    props.onOpenChange?.(next);
  };

  createEffect(isOpen, (open) => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    const doc = ownerDocumentOf(anchorEl());
    doc.addEventListener('keydown', handleKeyDown);
    return () => {
      doc.removeEventListener('keydown', handleKeyDown);
    };
  });

  // A wrapped trigger gets the id through `triggerProps`; an element it only points at gets it here.
  createEffect(
    () => (isOpen() && !props.children ? props.anchorEl?.() : undefined),
    (anchor) => {
      if (!anchor) {
        return;
      }
      const others = (): string[] =>
        (anchor.getAttribute('aria-describedby') ?? '')
          .split(/\s+/)
          .filter((id) => id !== '' && id !== tooltipId);
      anchor.setAttribute('aria-describedby', [...others(), tooltipId].join(' '));
      return () => {
        const left = others();
        if (left.length > 0) {
          anchor.setAttribute('aria-describedby', left.join(' '));
        } else {
          anchor.removeAttribute('aria-describedby');
        }
      };
    },
  );

  // Getter keeps Solid JSX spread `{...triggerProps}` reactive to `isOpen()`.
  const triggerProps: TooltipTriggerProps = {
    get 'aria-describedby'(): string | undefined {
      return isOpen() ? tooltipId : undefined;
    },
    onMouseEnter: () => setOpen(true),
    onMouseLeave: () => setOpen(false),
    onFocus: () => setOpen(true),
    onBlur: () => setOpen(false),
  };

  return (
    <div class={props.children ? 'inline-flex flex-col items-start gap-2 font-ui' : 'contents'}>
      <Show when={props.children}>
        {(children) => (
          <span ref={(el) => setWrapEl(el)} class="inline-flex items-center">
            {children()(triggerProps)}
          </span>
        )}
      </Show>
      <PopoverPortal
        open={isOpen()}
        anchorEl={anchorEl}
        panelEl={panelEl}
        placement={props.placement ?? 'up'}
        align={props.align ?? 'center'}
        offsetPx={props.offsetPx ?? DEFAULT_TOOLTIP_OFFSET_PX}
        maxWidthPx={props.maxWidth ?? DEFAULT_TOOLTIP_MAX_WIDTH_PX}
        bloom={bloom}
        bloomSpring="snappy"
      >
        <div
          ref={(el) => setPanelEl(el)}
          id={tooltipId}
          role="tooltip"
          class={cn(
            'ura-popover-portal-surface pointer-events-none select-none rounded-row border-glass-hairline border-solid backdrop-saturate-glass-floating shadow-floating px-3 py-1.5 text-caption font-ui whitespace-normal',
            hasError()
              ? 'ura-glass-tooltip bg-safety-error-bg backdrop-blur-safety border-safety-error-border text-safety-error-fg'
              : 'ura-glass-tooltip bg-glass-floating-bg backdrop-blur-glass-floating border-border-subtle text-fg-primary',
          )}
        >
          {props.content}
        </div>
      </PopoverPortal>
      <Show when={props.loading}>
        <PrimitiveStatusNote loading text={props.loadingText} locale={props.locale} />
      </Show>
      <Show when={props.error}>{(message) => <PrimitiveErrorNote message={message()} />}</Show>
    </div>
  );
}
