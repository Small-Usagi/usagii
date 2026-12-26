import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';

export interface ComposerContextRingProps {
  readonly label: string;
  readonly circumference: number;
  readonly dashOffset: number;
  /** Makes the pill a button that opens the context breakdown. */
  readonly onClick?: () => void;
  readonly expanded?: boolean;
  readonly controls?: string;
  readonly ref?: (el: HTMLElement) => void;
  /** Just the ring, with no pill, tooltip or name: for use beside its own text. */
  readonly bare?: boolean;
}

function Ring(props: { circumference: number; dashOffset: number }): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" class="ura-chat-context-ring" aria-hidden="true">
      <circle
        cx="12"
        cy="12"
        r="8"
        fill="none"
        class="text-element-fill-selected"
        stroke="currentColor"
        stroke-width="2.5"
      />
      <circle
        cx="12"
        cy="12"
        r="8"
        fill="none"
        class="text-accent-fg"
        stroke="currentColor"
        stroke-width="2.5"
        stroke-linecap="round"
        stroke-dasharray={String(props.circumference)}
        stroke-dashoffset={String(props.dashOffset)}
        transform="rotate(-90 12 12)"
      />
    </svg>
  );
}

/** Compact circular SVG meter showing estimated context-window utilization. */
export function ComposerContextRing(props: ComposerContextRingProps): JSX.Element {
  return (
    <Show
      when={!props.bare}
      fallback={<Ring circumference={props.circumference} dashOffset={props.dashOffset} />}
    >
      <Show
        when={props.onClick}
        fallback={
          <span role="img" aria-label={props.label} data-tooltip={props.label} class="ura-cmp-pill">
            <Ring circumference={props.circumference} dashOffset={props.dashOffset} />
          </span>
        }
      >
        <button
          ref={props.ref}
          type="button"
          class="ura-cmp-pill ura-icon-pressable"
          aria-label={props.label}
          data-tooltip={props.label}
          aria-haspopup="dialog"
          aria-expanded={props.expanded ? 'true' : 'false'}
          aria-controls={props.expanded ? props.controls : undefined}
          onClick={() => props.onClick?.()}
        >
          <Ring circumference={props.circumference} dashOffset={props.dashOffset} />
        </button>
      </Show>
    </Show>
  );
}
