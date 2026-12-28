import type { JSX } from '@solidjs/web';

/** Props for {@link HeadlineField}. */
export interface HeadlineFieldProps {
  readonly label: string;
  readonly children: JSX.Element;
}

/**
 * @primitive HeadlineField
 * @invariants
 * - A small capital label over a 56px row, for `size="lg"` fields and what stands beside them. Labels and controls of
 *   neighbours line up, whatever their own height.
 * - The label is text only: the control inside carries its own accessible name.
 * - Zero `features/*`, `adapters/*` or domain-schema imports.
 * @consumers `AutomationTrigger` (time, date, interval, days)
 */
export function HeadlineField(props: HeadlineFieldProps): JSX.Element {
  return (
    <div class="ura-headline-field">
      <span class="ura-headline-label">{props.label}</span>
      <div class="ura-headline-control">{props.children}</div>
    </div>
  );
}
