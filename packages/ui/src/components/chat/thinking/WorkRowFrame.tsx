import type { JSX } from '@solidjs/web';
import { createUniqueId, Show } from 'solid-js';
import { AlertTriangle, Check, ChevronRight } from '../../../primitives/icon';
import { Collapse } from '../../../primitives/motion';
import { usePrimitiveTranslate } from '../../../primitives/shared';

/** The yellow triangle for something that failed, with what failed as its name and tooltip. */
export function FailureMark(props: {
  readonly label: string;
  readonly count?: number;
}): JSX.Element {
  return (
    <span
      class="ura-work-warn font-ui tabular-nums"
      role="img"
      aria-label={props.label}
      title={props.label}
    >
      <AlertTriangle class="size-3.5 shrink-0" aria-hidden="true" />
      {props.count}
    </span>
  );
}

/**
 * One row of a work group: icon, title, time, a mark for how it went and an arrow. Rows that hold something open below
 * themselves; what is inside is only built once it is opened.
 */
export function WorkRowFrame(props: {
  readonly icon: JSX.Element;
  readonly title: JSX.Element;
  readonly time?: string;
  readonly running: boolean;
  /** What went wrong, if it failed. */
  readonly failed?: string;
  /** When false, keeps the status slot neutral instead of showing a completion check. */
  readonly complete?: boolean;
  readonly expandable: boolean;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly children?: JSX.Element;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const id = createUniqueId();
  return (
    <li
      class="ura-tool-row"
      data-state={props.running ? 'current' : props.failed ? 'failed' : 'past'}
    >
      <button
        type="button"
        class="ura-tool-row-btn"
        data-expandable={props.expandable ? 'true' : 'false'}
        aria-expanded={props.expandable ? (props.open ? 'true' : 'false') : undefined}
        aria-controls={props.expandable ? id : undefined}
        onClick={() => {
          if (props.expandable) props.onToggle();
        }}
      >
        <span class="ura-tool-row-left">
          <span class="ura-tool-row-icon">{props.icon}</span>
          {props.title}
        </span>
        <span class="ura-tool-row-right">
          <Show when={props.time}>
            {(time) => <span class="ura-tool-dur-label font-ui tabular-nums">{time()}</span>}
          </Show>
          <span class="ura-tool-status-slot">
            <Show
              when={props.running}
              fallback={
                <Show
                  when={props.failed}
                  fallback={
                    <Show when={props.complete !== false}>
                      <Check class="size-3 text-status-success-fg shrink-0" aria-hidden="true" />
                      <span class="sr-only">{t('chat.thinking.planCompleted')}</span>
                    </Show>
                  }
                >
                  {(label) => <FailureMark label={label()} />}
                </Show>
              }
            >
              <span class="ura-tool-spinner" aria-hidden="true" />
            </Show>
          </span>
          {/* Kept when the row cannot open, so times and ticks line up. */}
          <span class="ura-tool-chevron-slot">
            <Show when={props.expandable}>
              <ChevronRight
                class="ura-tool-row-chevron size-3 shrink-0 text-fg-muted"
                aria-hidden="true"
              />
            </Show>
          </span>
        </span>
      </button>
      <Show when={props.expandable}>
        <Collapse id={id} open={props.open} spring="expand" lazy>
          <div class="ura-tool-row-detail">{props.children}</div>
        </Collapse>
      </Show>
    </li>
  );
}
