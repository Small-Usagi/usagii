import type { JSX } from '@solidjs/web';
import { createMemo, createSignal, createUniqueId, For, Show } from 'solid-js';
import { type HydratedTurn, withoutSessionContext } from '../../../lib/chat-session';
import { promptWithNames } from '../../../lib/sent-references';
import { SmartScrollArea } from '../../../primitives/controls/SmartScrollArea';
import { GlassPopover } from '../../../primitives/overlay/GlassPopover';
import { usePrimitiveTranslate } from '../../../primitives/shared';

export interface PromptNavigatorProps {
  readonly turns: readonly HydratedTurn[];
  readonly onJumpToIndex: (index: number) => void;
  readonly is12HourTime?: boolean;
}

const flatten = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** Plain words for a reply preview: code blocks and Markdown marks dropped. */
const plainReply = (text: string): string =>
  flatten(
    text
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/`([^`]*)`/g, '$1')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/^\s{0,3}(?:#{1,6}|[-*+]|\d+\.)\s+/gm, '')
      .replace(/[*_]/g, ''),
  );

const promptOf = (turn: HydratedTurn): string =>
  flatten(withoutSessionContext(promptWithNames(turn.prompt)));

const clockOf = (turn: HydratedTurn, is12HourTime: boolean): string => {
  if (turn.startedAt === undefined) return '';
  return new Date(turn.startedAt).toLocaleTimeString(document.documentElement.lang || undefined, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: is12HourTime,
  });
};

/**
 * Left-rail prompt jump dots hosted inside a dedicated scroll viewport. Hovering or focusing a dot
 * previews that prompt: what was asked, the start of the reply, which prompt it is and when it was sent.
 */
export function PromptNavigator(props: PromptNavigatorProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const tooltipId = `prompt-nav-${createUniqueId()}`;
  const [hovered, setHovered] = createSignal<{
    readonly index: number;
    readonly el: HTMLButtonElement;
  } | null>(null);
  const shown = createMemo<{ readonly index: number; readonly el: HTMLButtonElement } | null>(
    (prev) => hovered() ?? prev ?? null,
  );

  const replyOf = (turn: HydratedTurn): { readonly text: string; readonly empty: boolean } => {
    const reply = plainReply(turn.assistantText);
    if (reply) return { text: reply.slice(0, 360), empty: false };
    const codeFallback = flatten(turn.assistantText.replace(/```[^\n]*\n?/g, ' '));
    if (codeFallback) return { text: codeFallback.slice(0, 360), empty: false };
    if (turn.status === 'open') return { text: t('chat.timeline.status.open'), empty: true };
    if (turn.errorMessage) return { text: turn.errorMessage, empty: false };
    return { text: t('chat.threads.noReplyYet'), empty: true };
  };
  const clear = (index: number): void => {
    if (hovered()?.index === index) setHovered(null);
  };

  return (
    <nav class="ura-prompt-nav" aria-label={t('chat.timeline.promptNavigator')}>
      <SmartScrollArea viewportClass="overscroll-y-contain" watch={() => props.turns.length}>
        <div class="ura-prompt-nav-dots">
          <For each={props.turns}>
            {(_navTurn, index) => (
              <button
                type="button"
                class="ura-prompt-nav-btn"
                aria-label={t('chat.timeline.jumpPrompt', { index: index() + 1 })}
                aria-describedby={hovered()?.index === index() ? tooltipId : undefined}
                onPointerEnter={(event) => setHovered({ index: index(), el: event.currentTarget })}
                onPointerLeave={() => clear(index())}
                onFocus={(event) => setHovered({ index: index(), el: event.currentTarget })}
                onBlur={() => clear(index())}
                onClick={() => {
                  setHovered(null);
                  props.onJumpToIndex(index());
                }}
              />
            )}
          </For>
        </div>
      </SmartScrollArea>
      <GlassPopover
        open={hovered() !== null}
        onClose={() => setHovered(null)}
        id={tooltipId}
        role="tooltip"
        placement="right"
        padding="compact"
        glide
        anchorEl={() => shown()?.el}
      >
        <Show when={shown()}>
          {(current) => (
            <Show when={props.turns[current().index]}>
              {(turn) => {
                const reply = () => replyOf(turn());
                return (
                  <div class="ura-prompt-nav-card">
                    <p class="ura-prompt-nav-card-prompt">{promptOf(turn())}</p>
                    <p
                      class="ura-prompt-nav-card-reply"
                      data-empty={reply().empty ? 'true' : undefined}
                    >
                      {reply().text}
                    </p>
                    <div class="ura-prompt-nav-card-foot">
                      <span>
                        {t('chat.timeline.promptOf', {
                          index: current().index + 1,
                          total: props.turns.length,
                        })}
                      </span>
                      <Show when={clockOf(turn(), props.is12HourTime === true)}>
                        {(time) => <span class="ura-prompt-nav-card-time">{time()}</span>}
                      </Show>
                    </div>
                  </div>
                );
              }}
            </Show>
          )}
        </Show>
      </GlassPopover>
    </nav>
  );
}
