import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import type { createI18n } from '../../i18n/catalog';
import { CollapsePane, ExpandPane } from '../../primitives/icon';

/** Widens the first right pane over the chat, and back. */
export function ExpandSplitButton(props: {
  readonly expanded: boolean;
  readonly shortcut: string | undefined;
  readonly onToggle: () => void;
  readonly i18n: ReturnType<typeof createI18n>;
}): JSX.Element {
  return (
    <button
      type="button"
      aria-label={
        props.expanded ? props.i18n.t('shell.split.collapse') : props.i18n.t('shell.split.expand')
      }
      aria-pressed={props.expanded ? 'true' : 'false'}
      title={
        props.expanded ? props.i18n.t('shell.split.collapse') : props.i18n.t('shell.split.expand')
      }
      data-shortcut={props.shortcut}
      onClick={() => props.onToggle()}
      class="ura-pane-bar-btn inline-flex items-center justify-center rounded-pill border-0 bg-transparent text-fg-secondary hover:text-fg-primary hover:bg-element-fill-hover aria-pressed:bg-element-fill-selected aria-pressed:text-fg-primary transition-colors duration-fast cursor-pointer shrink-0 focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring"
    >
      <Show
        when={props.expanded}
        fallback={<ExpandPane class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
      >
        <CollapsePane class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
      </Show>
    </button>
  );
}
