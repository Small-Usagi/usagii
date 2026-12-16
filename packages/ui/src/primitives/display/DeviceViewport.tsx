import type { JSX } from '@solidjs/web';
import { cn } from '../../lib/cn';

/** The device widths a {@link DeviceViewport} can frame its content at. */
export type DeviceViewportMode = 'desktop' | 'mobile';

/** Props for {@link DeviceViewport}. */
export interface DeviceViewportProps {
  /** `desktop` fills the available width; `mobile` caps it at `--ura-device-viewport-mobile-width`. */
  readonly mode: DeviceViewportMode;
  readonly class?: string;
  readonly children: JSX.Element;
}

/**
 * @primitive DeviceViewport
 * @invariants
 * - Owns the device-width policy for previews: `desktop` fills its host, `mobile` caps the width at
 *   `--ura-device-viewport-mobile-width` (390px), and switching animates `max-width` on
 *   `--ura-motion-base` / `--ura-ease-expo-out` (instant under reduced motion).
 * - Only frames width and clipping (`--ura-radius-control`, `overflow: hidden`); the content inside
 *   keeps its own styling. Domain-free: no feature, adapter or schema imports.
 * - Features never define preview viewport widths themselves; they pass a `mode` here.
 * @consumers `MockCanvas` (GenUI app previews), future device-emulated preview surfaces
 */
export function DeviceViewport(props: DeviceViewportProps): JSX.Element {
  return (
    <div class={cn('ura-device-viewport', props.class)} data-viewport={props.mode}>
      {props.children}
    </div>
  );
}
