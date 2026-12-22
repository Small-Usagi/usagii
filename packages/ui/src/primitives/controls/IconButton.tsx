import type { JSX } from '@solidjs/web';
import { cn } from '../../lib/cn';
import { Button } from './Button';

export type IconButtonVariant = 'primary' | 'secondary' | 'ghost' | 'destructive';
export type IconButtonSize = 'xs' | 'sm' | 'md' | 'lg';
export type IconButtonRadius = 'pill' | 'row';

/** Props for {@link IconButton}. */
export interface IconButtonProps {
  /** Required accessible name announced to screen readers and shown as fallback tooltip. */
  readonly ariaLabel: string;
  readonly icon: JSX.Element;
  readonly variant?: IconButtonVariant;
  readonly size?: IconButtonSize;
  readonly radius?: IconButtonRadius;
  readonly active?: boolean;
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly title?: string;
  readonly dataTooltip?: string;
  readonly id?: string;
  readonly class?: string;
  readonly ariaHasPopup?: 'menu' | 'listbox' | 'dialog';
  readonly ariaExpanded?: boolean;
  readonly ariaControls?: string;
  readonly ref?: (el: HTMLButtonElement) => void;
  readonly onClick?: JSX.EventHandlerUnion<HTMLButtonElement, MouseEvent>;
  readonly onMouseDown?: JSX.EventHandlerUnion<HTMLButtonElement, MouseEvent>;
  readonly onKeyDown?: JSX.EventHandlerUnion<HTMLButtonElement, KeyboardEvent>;
}

/**
 * @primitive IconButton
 * @invariants
 * - Equal-dimension (`w === h`, `p-0`, `24/28/32/38px` container heights with even `12/14/16/18px` icons; `md` `32/16` passes strict mod-4/mod-8 DPR parity, while `xs`/`sm`/`lg` retain desktop density with 125%/175% DPI rounding) icon-only button backed by `<Button iconOnly />`.
 * - Uses the 4-node DOM split with `data-press-mode="glyph"`: outer `<button>` and `.ura-btn-visual` (resting `1px solid transparent` border) stay stationary while only `.ura-icon-glyph` (`<svg>`) scales with pixel-aligned ratios (`12px`: `1.1667 / 0.8333`, `14px`: `1.1428 / 0.857`, `16px`: `1.125 / 0.9375`, `18px`: `1.1111 / 0.8889`, `20px`: `1.10 / 0.90`, `24px`: `1.0833 / 0.9167`) guarded by `@media (hover: hover) and (pointer: fine)`.
 * - Requires `ariaLabel` so icon-only triggers are never unlabeled for assistive technology.
 * - Merges caller layout overrides cleanly via `cn()` without breaking pill (`9999px`) or control (`12px`) geometry.
 * @consumers Titlebar & sidebar actions, composer dock, pane toolbars, inspector & settings headers
 */
export function IconButton(props: IconButtonProps): JSX.Element {
  return (
    <Button
      id={props.id}
      ref={props.ref}
      iconOnly
      variant={props.variant ?? 'ghost'}
      size={props.size ?? 'md'}
      radius={props.radius ?? 'pill'}
      ariaLabel={props.ariaLabel}
      title={props.dataTooltip ? undefined : (props.title ?? props.ariaLabel)}
      dataTooltip={props.dataTooltip}
      ariaPressed={props.active}
      ariaHasPopup={props.ariaHasPopup}
      ariaExpanded={props.ariaExpanded}
      ariaControls={props.ariaControls}
      disabled={props.disabled}
      loading={props.loading}
      onClick={props.onClick}
      onMouseDown={props.onMouseDown}
      onKeyDown={props.onKeyDown}
      class={cn('p-0 shrink-0 ura-icon-pressable', props.class)}
    >
      {props.icon}
    </Button>
  );
}
