import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import { Check } from '../../../primitives/icon';

/** The number before a step of a setup guide; a check once the step is done. */
export function GuideStep(props: {
  readonly number: number;
  readonly done?: boolean;
}): JSX.Element {
  return (
    <span class="ura-set-step" data-done={props.done ? 'true' : undefined}>
      <Show when={props.done} fallback={props.number}>
        <Check class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />
      </Show>
    </span>
  );
}
