import type { JSX } from '@solidjs/web';
import { createUniqueId, Show } from 'solid-js';
import { ChevronRight } from '../../../primitives/icon';
import { Collapse } from '../../../primitives/motion';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { formatWorkTime } from './work-words';

interface ToolCardProps {
  /** What stands in front of the label. */
  readonly lead: JSX.Element;
  readonly label: string;
  /** Quiet content after the label. */
  readonly note?: JSX.Element;
  /** Marks before the time, such as how many steps failed. */
  readonly marks?: JSX.Element;
  /** Still working: the label shimmers. */
  readonly active: boolean;
  /** How long it has taken in milliseconds, once known. */
  readonly time?: number;
  /** Mark after the time: a tick, or a spinner. */
  readonly status?: JSX.Element;
  readonly open: boolean;
  /** Nothing to show yet: no arrow and no body, until there is. The header stays the same button, so nothing jumps. */
  readonly empty?: boolean;
  /** Without it the card has nothing to open: no arrow and no button. */
  readonly onToggle?: () => void;
  readonly children?: JSX.Element;
}

/**
 * @feature ToolCard
 * @invariants
 * - The one container for work done in a turn: a 34px header (lead, label, note, marks, time, status, arrow) and a body
 *   that folds with `<Collapse />`. It fills the chat column, open or closed.
 * - Controlled: the caller decides whether it is open. Goes inside `.ura-thinking-stack`.
 * @consumers `WorkGroup` (thinking and tool calls), `AutoVerifyReceiptBlock` (check results)
 */
export function ToolCard(props: ToolCardProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const id = createUniqueId();
  const open = () => props.open && !props.empty;
  const header = (): JSX.Element => (
    <>
      <span class="ura-tools-hdr-left">
        {props.lead}
        <span
          class="ura-tool-group-label ura-shimmer-text"
          title={props.label}
          data-shimmer={props.active ? 'true' : undefined}
        >
          {props.label}
        </span>
        {props.note}
      </span>
      <span class="ura-tools-hdr-right">
        {props.marks}
        <Show when={props.time !== undefined}>
          <span class="ura-thinking-time">{formatWorkTime(t, props.time ?? 0)}</span>
        </Show>
        <span class="ura-tool-status-slot">{props.status}</span>
        <span class="ura-tool-chevron-slot" aria-hidden="true">
          <Show when={props.onToggle && !props.empty}>
            <ChevronRight class="ura-work-arrow size-4 shrink-0" />
          </Show>
        </span>
      </span>
    </>
  );
  return (
    <div
      class="ura-tools-card"
      data-expanded={open() ? 'true' : 'false'}
      data-live={props.active ? 'true' : 'false'}
    >
      <Show
        when={props.onToggle}
        fallback={
          <div class="ura-tools-hdr" data-static="true">
            {header()}
          </div>
        }
      >
        <button
          type="button"
          class="ura-tools-hdr"
          data-static={props.empty ? 'true' : undefined}
          disabled={props.empty}
          aria-expanded={open() ? 'true' : 'false'}
          aria-controls={id}
          onClick={() => props.onToggle?.()}
        >
          {header()}
        </button>
        <Collapse id={id} open={open()} lazy>
          <div class="ura-tools-body">{props.children}</div>
        </Collapse>
      </Show>
    </div>
  );
}
