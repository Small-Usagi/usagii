import type { JSX } from '@solidjs/web';
import { cn } from '../../../lib/cn';
import { Pencil } from '../../../primitives/icon';
import { usePrimitiveTranslate } from '../../../primitives/shared';

export interface DraftRowProps {
  /** The draft's first words, or its attachments' names. */
  readonly title: string;
  /** True while the composer shows this draft. */
  readonly selected: boolean;
  readonly onSelect: () => void;
}

/**
 * An unsent new session in the sessions list: a session row with an italic title and a quiet pencil
 * mark ("Draft session" on hover) at its right. It has no
 * menu and can't be dragged, because no session exists yet; erasing the message removes the row.
 */
export function DraftRow(props: DraftRowProps): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <li
      data-flip-item
      data-draft="true"
      class={cn('ura-thread-row ura-thread-draft-row', { 'is-selected': props.selected })}
    >
      <button
        type="button"
        aria-current={props.selected ? 'true' : undefined}
        onClick={() => props.onSelect()}
        class="ura-thread-row-main"
      >
        <span class="ura-thread-row-text">
          <span
            class={cn('ura-thread-row-title font-label italic', {
              'text-fg-primary': props.selected,
              'text-fg-secondary': !props.selected,
            })}
          >
            <span class="truncate">{props.title}</span>
          </span>
        </span>{' '}
        <span
          class="ura-thread-draft-mark"
          role="img"
          aria-label={t('chat.threads.draftSession')}
          title={t('chat.threads.draftSession')}
        >
          <Pencil class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />
        </span>
      </button>
    </li>
  );
}
