import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import { cn } from '../../../lib/cn';
import { Pencil } from '../../../primitives/icon';
import { usePrimitiveTranslate } from '../../../primitives/shared';

export interface DraftRowProps {
  /** The draft's first words, or its attachments' names. */
  readonly title: string;
  /** True while the composer shows this draft. */
  readonly selected: boolean;
  /** The draft's project, shown above its title in the By date view. */
  readonly project?: string;
  readonly onSelect: () => void;
}

/**
 * An unsent new session in the sessions list: a session row with an italic title and a quiet pencil
 * mark ("Draft session" on hover) where a session shows its status. It has no
 * menu and can't be dragged, because no session exists yet; erasing the message removes the row.
 */
export function DraftRow(props: DraftRowProps): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <li
      data-flip-item
      data-draft="true"
      data-two-line="true"
      data-three-line={props.project ? 'true' : undefined}
      class={cn('ura-thread-row ura-thread-draft-row', { 'is-selected': props.selected })}
    >
      <button
        type="button"
        aria-current={props.selected ? 'true' : undefined}
        onClick={() => props.onSelect()}
        class="ura-thread-row-main"
      >
        <span
          class="ura-thread-row-lead ura-thread-draft-mark"
          role="img"
          aria-label={t('chat.threads.draftSession')}
          title={t('chat.threads.draftSession')}
        >
          <Pencil class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />
        </span>
        <span class="ura-thread-row-text">
          <Show when={props.project}>
            {(project) => <span class="ura-thread-row-project truncate">{project()}</span>}
          </Show>
          <span
            class={cn('ura-thread-row-title font-label italic', {
              'text-fg-primary': props.selected,
              'text-fg-secondary': !props.selected,
            })}
          >
            <span class="truncate">{props.title}</span>
          </span>
          {/* Every row has a line under its name: a draft says it isn't sent yet (the pencil names it). */}
          <span
            class="ura-thread-row-meta ura-thread-row-preview"
            data-empty="true"
            aria-hidden="true"
          >
            <span class="ura-thread-row-preview-text">{t('chat.threads.draftNotSent')}</span>
          </span>
        </span>
      </button>
    </li>
  );
}
