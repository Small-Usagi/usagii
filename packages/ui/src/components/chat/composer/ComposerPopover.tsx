import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, Show, untrack } from 'solid-js';
import { cn } from '../../../lib/cn';
import {
  createPopoverBloom,
  type PopoverBloom,
  PopoverPortal,
} from '../../../primitives/overlay/PopoverPortal';

const ANCHOR_GAP_PX = 8;
const SUBPANEL_SELECTOR = '[data-cmp-subpanel="true"]';

interface ComposerPopoverProps {
  open: boolean;
  onClose: () => void;
  anchor?: () => HTMLElement | undefined;
  focusFirst?: (surface: HTMLDivElement) => void;
  align?: 'start' | 'end';
  placement?: 'up' | 'down' | 'right';
  /** Gap between the anchor and the surface; defaults to 8px. */
  offsetPx?: number;
  /**
   * A side panel that belongs to another open composer popover (the model picker's reasoning levels).
   * Presses inside it don't count as outside presses for the popover that owns it.
   */
  subpanel?: boolean;
  onPointerEnter?: () => void;
  onPointerLeave?: () => void;
  class: string;
  id?: string;
  role: 'dialog' | 'menu' | 'listbox';
  label: string;
  /** A bloom the caller already holds, so content it mounts on `present()` stays for the exit animation. */
  bloom?: PopoverBloom;
  children: JSX.Element;
}

/**
 * @primitive ComposerPopover
 * @invariants Retains the portaled surface for exit motion and native WebView2 cutouts, but only
 * handles focus and dismissal while logically open.
 * @consumers `ModelPicker`, `EffortPopover`, `IconPillMenu`
 */
export function ComposerPopover(props: ComposerPopoverProps): JSX.Element {
  const bloom = untrack(() => props.bloom) ?? createPopoverBloom(() => props.open);
  return (
    <Show when={bloom.present()}>
      <PopoverSurface {...props} bloom={bloom} />
    </Show>
  );
}

function PopoverSurface(props: ComposerPopoverProps & { bloom: PopoverBloom }): JSX.Element {
  const [panel, setPanel] = createSignal<HTMLDivElement>();
  createEffect(
    () => (props.open ? panel() : undefined),
    (surface) => {
      if (!surface) return;
      const doc = surface.ownerDocument;
      const dismissOutside = (event: PointerEvent) => {
        const target = event.target;
        if (
          target instanceof Node &&
          !surface.contains(target) &&
          !props.anchor?.()?.contains(target) &&
          !(target instanceof Element && target.closest(SUBPANEL_SELECTOR))
        ) {
          const restoreFocus = surface.contains(doc.activeElement);
          props.onClose();
          if (restoreFocus) props.anchor?.()?.focus({ preventScroll: true });
        }
      };
      const dismissOnEscape = (event: KeyboardEvent) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        event.preventDefault();
        props.onClose();
        props.anchor?.()?.focus();
      };
      doc.addEventListener('pointerdown', dismissOutside);
      doc.addEventListener('keydown', dismissOnEscape);
      untrack(() => props.focusFirst?.(surface));
      return () => {
        doc.removeEventListener('pointerdown', dismissOutside);
        doc.removeEventListener('keydown', dismissOnEscape);
      };
    },
  );

  const attributes = {
    ref: (element: HTMLDivElement) => {
      setPanel(element);
    },
    get id() {
      return props.id;
    },
    get class() {
      return cn(
        'ura-cmp-glass ura-popover-portal-surface rounded-floating bg-glass-floating-bg shadow-floating backdrop-blur-glass-floating backdrop-saturate-glass-floating',
        props.class,
      );
    },
    'data-popover-surface': 'true',
    get 'data-cmp-subpanel'() {
      return props.subpanel ? 'true' : undefined;
    },
    onPointerEnter: () => props.onPointerEnter?.(),
    onPointerLeave: () => props.onPointerLeave?.(),
  };
  const body = (): JSX.Element =>
    props.role === 'menu' ? (
      <div
        {...attributes}
        role="menu"
        aria-label={props.label}
        onFocusOut={(event) => {
          if (!props.open) return;
          const next = event.relatedTarget;
          if (
            next instanceof Node &&
            !event.currentTarget.contains(next) &&
            !props.anchor?.()?.contains(next)
          ) {
            props.onClose();
          }
        }}
      >
        {props.children}
      </div>
    ) : props.role === 'listbox' ? (
      <div {...attributes} role="listbox" aria-label={props.label}>
        {props.children}
      </div>
    ) : (
      <div {...attributes} role="dialog" aria-label={props.label}>
        {props.children}
      </div>
    );
  return (
    <PopoverPortal
      open={props.open}
      bloom={props.bloom}
      anchorEl={props.anchor}
      panelEl={() => (props.bloom.present() ? panel() : undefined)}
      placement={props.placement ?? 'up'}
      align={props.align ?? 'end'}
      offsetPx={props.offsetPx ?? ANCHOR_GAP_PX}
    >
      {body()}
    </PopoverPortal>
  );
}
