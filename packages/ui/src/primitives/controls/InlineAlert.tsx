import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import { ErrorIcon, InfoIcon, WarningIcon } from '../shared-icons';
import type { SemanticTone } from '../types';

/**
 * Tone of {@link InlineAlert}. `error` and `warning` map to locked WCAG AA safety token families in
 * `styles/tokens.css` (`--ura-safety-error-*` / `--ura-safety-warning-*`); `info` to the blue `--ura-status-info-*` tokens.
 */
export type InlineAlertTone = Extract<SemanticTone, 'error' | 'warning' | 'info'>;

/** Props for {@link InlineAlert}. */
export interface InlineAlertProps {
  /** Alert body; a plain string or arbitrary JSX (both wrap, never truncate). */
  readonly message: JSX.Element | string;
  /** Safety token family to paint; defaults to `error`. */
  readonly tone?: InlineAlertTone;
  /** Trailing slot (e.g. a small Retry pill) rendered at the end of the row. */
  readonly action?: JSX.Element;
  /** Extra classes merged onto the container row. */
  readonly class?: string;
  /** Optional explicit id forwarded verbatim. */
  readonly id?: string;
  /**
   * `boxed` (default): a self-contained tinted row. `docked`: a quiet tab attached to the top edge
   * of the surface that follows it (top corners rounded, no bottom border, neutral text); only the
   * icon carries the tone colour.
   */
  readonly variant?: InlineAlertVariant;
}

/** Surface style of {@link InlineAlert}. */
export type InlineAlertVariant = 'boxed' | 'docked';

const TONE_CONTAINER_CLASSES: Record<InlineAlertTone, string> = {
  error: 'bg-safety-error-bg text-safety-error-fg',
  warning: 'bg-safety-warning-bg text-safety-warning-fg',
  info: 'bg-status-info-bg text-status-info-fg',
};

/**
 * @primitive InlineAlert
 * @invariants
 * - Single flex row (`role="alert"`) pairing the 20x20 safety icon with a wrapping message and an
 *   optional trailing `action` slot; no layout chrome, backdrop, or fixed widths.
 * - Styling uses WCAG AA safety tokens (`--ura-safety-error-*` for the default `error` tone,
 *   `--ura-safety-warning-*` for `warning`) on a borderless `rounded-control` tonal surface, and
 *   tints trailing action buttons (`.ura-inline-alert-action`) to match the active tone.
 * - `tone="info"` says something that is no problem, so it is blue and `role="note"`: never announced.
 * - `variant="docked"` (`.ura-inline-alert-docked`) is a tab attached to the top edge of the surface
 *   below it: `--ura-bg-elevated`, `--ura-border-subtle` hairline without a bottom edge, top corners
 *   `--ura-radius-control`, neutral `--ura-fg-secondary` text; only the icon takes the safety tone.
 *   It rises in with `--ura-ease-expo-out` (none under reduced motion).
 * - The safety icons come from `primitives/shared-icons.tsx`, and nothing here imports `primitives/shared.tsx`, so
 *   `<PrimitiveErrorNote />` can render `<InlineAlert />` without a shared <-> InlineAlert import cycle; zero
 *   `features/*`, `adapters/*`, or domain-schema imports.
 * @consumers `<PrimitiveErrorNote />` (`primitives/shared.tsx`, including `<Button />` error notes), `AppearancePanel` load-error retry row, the page and section errors of `pages/settings/*`, `ChatErrorAlert` (the main and side chat's last error), `AssignedHarnessesGrid` / `ModelPicker` no-harness warnings, `Composer` no-harness notice (`docked`, above the composer shell), `TurnNotice` (how a turn ended, in the main and side chat)
 */
export function InlineAlert(props: InlineAlertProps): JSX.Element {
  const tone = (): InlineAlertTone => props.tone ?? 'error';
  const surface = (): string =>
    props.variant === 'docked'
      ? 'ura-inline-alert-docked'
      : `rounded-control px-3 py-2 ${TONE_CONTAINER_CLASSES[tone()]}`;
  return (
    <div
      id={props.id}
      role={tone() === 'info' ? 'note' : 'alert'}
      data-variant={props.variant ?? 'boxed'}
      data-tone={tone()}
      class={`ura-inline-alert flex items-center gap-2 text-caption font-ui ${surface()} ${props.class ?? ''}`}
    >
      <Show when={tone() === 'error'}>
        <ErrorIcon />
      </Show>
      <Show when={tone() === 'warning'}>
        <WarningIcon />
      </Show>
      <Show when={tone() === 'info'}>
        <InfoIcon />
      </Show>
      <span class="min-w-0 flex-1 break-words">{props.message}</span>
      <Show when={props.action !== undefined}>
        <span class="ura-inline-alert-action ml-auto shrink-0">{props.action}</span>
      </Show>
    </div>
  );
}
