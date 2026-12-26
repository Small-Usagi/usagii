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
            {(navTurn, index) => (
              <button
                type="button"
                class="ura-prompt-nav-btn"
                aria-label={t('chat.timeline.jumpPrompt', { index: index() + 1 })}
                data-tooltip={withoutSessionContext(promptWithNames(navTurn.prompt)).slice(0, 60)}
                onClick={() => props.onJumpToIndex(index())}
              />
            )}
          </For>
        </div>
      </SmartScrollArea>
    </nav>
  );
}
