import type { JSX } from '@solidjs/web';
import { For } from 'solid-js';
import { type HydratedTurn, withoutSessionContext } from '../../../lib/chat-session';
import { promptWithNames } from '../../../lib/sent-references';
import { SmartScrollArea } from '../../../primitives/controls/SmartScrollArea';
import { usePrimitiveTranslate } from '../../../primitives/shared';

export interface PromptNavigatorProps {
  readonly turns: readonly HydratedTurn[];
  readonly onJumpToIndex: (index: number) => void;
}

/** Left-rail prompt jump dots hosted inside a dedicated scroll viewport. */
export function PromptNavigator(props: PromptNavigatorProps): JSX.Element {
  const t = usePrimitiveTranslate();

  return (
    <nav class="ura-prompt-nav" aria-label={t('chat.timeline.promptNavigator')}>
      <SmartScrollArea viewportClass="overscroll-y-contain" watch={() => props.turns.length}>
        <div class="ura-prompt-nav-dots">
          <For each={props.turns}>
            {(navTurn, index) => {
              const label = () => t('chat.timeline.jumpPrompt', { index: index() + 1 });
              const preview = () =>
                withoutSessionContext(promptWithNames(navTurn.prompt)).slice(0, 60);
              return (
                <button
                  type="button"
                  class="ura-prompt-nav-btn"
                  aria-label={label()}
                  data-tooltip={preview() ? `${label()} · ${preview()}` : label()}
                  onClick={() => props.onJumpToIndex(index())}
                />
              );
            }}
          </For>
        </div>
      </SmartScrollArea>
    </nav>
  );
}
