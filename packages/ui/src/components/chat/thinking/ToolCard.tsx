import type { JSX } from '@solidjs/web';
import { createUniqueId, Show } from 'solid-js';
import { ChevronRight } from '../../../primitives/icon';
import { Collapse } from '../../../primitives/motion';
import { usePrimitiveTranslate } from '../../primitives/shared';

interface ToolCardProps {
  /** Glyph in the round badge at the start. */
  readonly icon: JSX.Element;
  readonly label: string;
  /** Quiet content after the label. */
  readonly note?: JSX.Element;
  /** Still working: the label shimmers, a spinner turns and the card stays filled. */
  readonly active: boolean;
  /** Whole seconds it has taken, once known. */
  readonly seconds?: number;
  /** Mark shown at the end once it is no longer active. */
  readonly status?: JSX.Element;
  readonly open: boolean;
  /** Without it the card has nothing to open: no chevron and no button. */
  readonly onToggle?: () => void;
  readonly children?: JSX.Element;
}

/**
 * @primitive ToolCard
 * @invariants
 * - The one card for work done in a turn: a 36px header (badge, label, note, time, mark, chevron) and a body that
 *   folds with `<Collapse />`. The label, not the badge, always starts in the same column as the thinking header's.
 * - Controlled: the caller decides whether it is open. Goes inside `.ura-thinking-stack`.
 * @consumers `ThinkingBlock` (tool calls), `AutoVerifyReceiptBlock` (check results)
 */
export function ToolCard(props: ToolCardProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const id = createUniqueId();
  const header = (): JSX.Element => (
    <>
      <span class="ura-tools-hdr-left">
        <span class="ura-tool-icon-badge" aria-hidden="true">
          {props.icon}
        </span>
        <span
          class="ura-tool-group-label ura-shimmer-text"
          data-shimmer={props.active ? 'true' : undefined}
        >
          {props.label}
        </span>
        {props.note}
      </span>
      <span class="ura-tools-hdr-right">
        <Show when={props.seconds !== undefined}>
          <span class="ura-thinking-time">
            {t('chat.thinking.seconds', { seconds: props.seconds ?? 0 })}
          </span>
        </Show>
        <span class="ura-tool-status-slot">
          <Show when={props.active} fallback={props.status}>
            <span class="ura-tool-spinner" aria-hidden="true" />
          </Show>
        </span>
        <Show when={props.onToggle} fallback={<span class="ura-tool-chevron-slot" />}>
          <ChevronRight class="ura-thinking-chevron size-4 shrink-0" aria-hidden="true" />
        </Show>
      </span>
    </>
  );
  return (
    <div
      class="ura-tools-card"
      data-expanded={props.open ? 'true' : 'false'}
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
          aria-expanded={props.open ? 'true' : 'false'}
          aria-controls={id}
          onClick={() => props.onToggle?.()}
        >
          {header()}
        </button>
        <Collapse id={id} open={props.open}>
          <div class="ura-tools-body">{props.children}</div>
        </Collapse>
      </Show>
    </div>
  );
}

interface CommandDetailProps {
  readonly command?: string;
  readonly output?: string;
  readonly exitCode?: number;
  /** More output, between the first box and the exit code. */
  readonly children?: JSX.Element;
}

/**
 * @primitive CommandDetail
 * @invariants What a command did, as shown in an opened tool row: the command, its output and the exit code.
 * @consumers `ThinkingBlock` (command rows), `AutoVerifyReceiptBlock`
 */
export function CommandDetail(props: CommandDetailProps): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <div class="ura-tool-cmd-detail">
      <Show when={props.command}>
        {(command) => (
          <div class="ura-tool-cmd-box">
            <code class="ura-tool-cmd-code font-code">{`$ ${command()}`}</code>
          </div>
        )}
      </Show>
      <Show when={props.output}>
        {(output) => (
          <pre class="ura-tool-output-pre m-0 max-w-full whitespace-pre-wrap break-words font-code text-caption text-fg-secondary">
            {output()}
          </pre>
        )}
      </Show>
      {props.children}
      <Show when={props.exitCode !== undefined}>
        <span
          class="ura-tool-exit-detail font-ui tabular-nums"
          data-ok={props.exitCode === 0 ? 'true' : 'false'}
        >
          {t('chat.thinking.exitCode', { code: props.exitCode ?? 0 })}
        </span>
      </Show>
    </div>
  );
}
