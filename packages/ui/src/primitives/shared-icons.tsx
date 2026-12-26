/**
 * @primitive Shared status and control glyphs
 * @invariants
 * - One home for the 20x20 stroke glyphs the base controls draw: `SpinnerIcon`, the status set (`ErrorIcon`,
 *   `WarningIcon`, `InfoIcon`, `SuccessIcon`, `ElevatedIcon`, `NeutralIcon`) and the control set (`CloseIcon`,
 *   `CheckIcon`, `ChevronDownIcon`). Every glyph is `aria-hidden` and paints with `currentColor`.
 * - Imports no other primitive, so `shared.tsx` and `controls/InlineAlert.tsx` can both use it without a cycle.
 * @consumers `Button`, `Checkbox`, `CheckboxRowList`, `Select`, `Badge`, `Sheet`, `InlineAlert`, `ErrorBoundaryCard`,
 *   `PrimitiveStatusNote`, `BackgroundTasksPill`, `BrowserTabStrip`, `PlanHarnessPicker`, `ProviderDetail`
 */
import type { JSX } from '@solidjs/web';

/**
 * Renders the 20x20 animated loading spinner icon with reduced-motion fallback.
 */
export function SpinnerIcon(): JSX.Element {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      class="shrink-0 stroke-icon animate-spin motion-reduce:animate-none ura-motion-shimmer"
    >
      <circle cx="10" cy="10" r="7" stroke-opacity="0.25" />
      <path d="M10 3A7 7 0 0 1 17 10" />
    </svg>
  );
}

/**
 * Renders the 20x20 safety error circle-cross icon.
 */
export function ErrorIcon(): JSX.Element {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      class="shrink-0 stroke-icon"
    >
      <circle cx="10" cy="10" r="8" />
      <path d="M7 7L13 13M13 7L7 13" />
    </svg>
  );
}

/**
 * Renders the 20x20 safety warning triangle icon.
 */
export function WarningIcon(): JSX.Element {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      class="shrink-0 stroke-icon"
    >
      <path d="M10 2.5L18.5 17H1.5L10 2.5Z" />
      <path d="M10 8V12" />
      <circle cx="10" cy="14.5" r="1" fill="currentColor" stroke="none" />
    </svg>
  );
}

/**
 * Renders the 20x20 informational status icon.
 */
export function InfoIcon(): JSX.Element {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      class="shrink-0 stroke-icon"
    >
      <circle cx="10" cy="10" r="8" />
      <path d="M10 9V14" />
      <circle cx="10" cy="6.5" r="1" fill="currentColor" stroke="none" />
    </svg>
  );
}

/**
 * Renders the 20x20 success checkmark-in-circle status icon.
 */
export function SuccessIcon(): JSX.Element {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      class="shrink-0 stroke-icon"
    >
      <circle cx="10" cy="10" r="8" />
      <path d="M6.5 10.2L9 12.7L13.8 7.5" />
    </svg>
  );
}

/**
 * Renders the 20x20 elevated safety shield icon.
 */
export function ElevatedIcon(): JSX.Element {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      class="shrink-0 stroke-icon"
    >
      <path d="M10 2L17 5V10.5C17 14.5 14 17.2 10 18.5C6 17.2 3 14.5 3 10.5V5L10 2Z" />
    </svg>
  );
}

/**
 * Renders the 20x20 neutral status ring-and-dot icon.
 */
export function NeutralIcon(): JSX.Element {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      class="shrink-0 stroke-icon"
    >
      <circle cx="10" cy="10" r="7" />
      <circle cx="10" cy="10" r="2" fill="currentColor" stroke="none" />
    </svg>
  );
}

/**
 * Renders the 20x20 close cross control icon.
 */
export function CloseIcon(): JSX.Element {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      class="shrink-0 stroke-icon"
    >
      <path d="M5.5 5.5L14.5 14.5M14.5 5.5L5.5 14.5" />
    </svg>
  );
}

/**
 * Renders the 20x20 checkmark control icon.
 */
export function CheckIcon(): JSX.Element {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      class="shrink-0 stroke-icon"
    >
      <path class="ura-check-path" d="M5 10L8 13L15 6" />
    </svg>
  );
}

/**
 * Renders the 20x20 downward chevron control icon.
 */
export function ChevronDownIcon(): JSX.Element {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      class="shrink-0 stroke-icon"
    >
      <path d="M5.5 7.5L10 12L14.5 7.5" />
    </svg>
  );
}
