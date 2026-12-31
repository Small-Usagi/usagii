import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';

/** Props for {@link ChoiceNote}. */
export interface ChoiceNoteProps {
  readonly title: string;
  readonly text: string;
  readonly icon: () => JSX.Element;
}

/**
 * @primitive ChoiceNote
 * @invariants
 * - Says what the choice above it means: a glyph, its full name and a sentence or two. Another choice fades in.
 * - Always as tall as two lines of text, so nothing below it moves as the choice changes.
 * - A polite live region, so screen readers hear it after choosing.
 * - Zero `features/*`, `adapters/*` or domain-schema imports.
 * @consumers `AutomationEvents` (`features/automations`)
 */
export function ChoiceNote(props: ChoiceNoteProps): JSX.Element {
  return (
    <div class="ura-choice-note" aria-live="polite">
      <Show when={props.title} keyed>
        {(title) => (
          <div class="ura-choice-note-body">
            <span class="ura-choice-note-icon" aria-hidden="true">
              {props.icon()}
            </span>
            <div>
              <strong>{title}</strong>
              <p>{props.text}</p>
            </div>
          </div>
        )}
      </Show>
    </div>
  );
}
