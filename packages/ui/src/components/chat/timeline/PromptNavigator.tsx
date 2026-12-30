import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, createUniqueId, For, Show } from 'solid-js';
import { type HydratedTurn, withoutSessionContext } from '../../../lib/chat-session';
import { promptWithNames } from '../../../lib/sent-references';
import { SmartScrollArea } from '../../../primitives/controls/SmartScrollArea';
import { AlertCircle } from '../../../primitives/icon';
import { GlassPopover } from '../../../primitives/overlay/GlassPopover';
import { usePrimitiveTranslate } from '../../../primitives/shared';

export interface PromptNavigatorProps {
  readonly turns: readonly HydratedTurn[];
  /** The turn on screen, whose tick is long and bright. */
  readonly currentIndex?: number;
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
 * Ticks at the left edge of the chat, one per prompt, in a scroll viewport of their own that keeps the tick of the
 * turn on screen in view. Hovering or focusing a tick previews that prompt: what was asked, the start of the reply,
 * which prompt it is and when it was sent.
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

  const replyOf = (
    turn: HydratedTurn,
  ): { readonly text: string; readonly empty: boolean; readonly error: boolean } => {
    const reply = plainReply(turn.assistantText);
    if (reply) return { text: reply.slice(0, 360), empty: false, error: false };
    const codeFallback = flatten(turn.assistantText.replace(/```[^\n]*\n?/g, ' '));
    if (codeFallback) return { text: codeFallback.slice(0, 360), empty: false, error: false };
    if (turn.status === 'open') {
      return { text: t('chat.timeline.status.open'), empty: true, error: false };
    }
    if (turn.errorMessage) {
      return { text: flatten(turn.errorMessage).slice(0, 360), empty: false, error: true };
    }
    return { text: t('chat.threads.noReplyYet'), empty: true, error: false };
  };
  const clear = (index: number): void => {
    if (hovered()?.index === index) setHovered(null);
  };

  let viewport: HTMLElement | undefined;
  const [pointed, setPointed] = createSignal(false);
  // Only focus from the keyboard: a clicked tick keeps its focus after the pointer has left.
  const [focused, setFocused] = createSignal(false);
  // The chat's column gets shorter as the message box grows.
  const [height, setHeight] = createSignal(0);
  createEffect(
    () => undefined,
    () => {
      const el = viewport;
      if (!el || typeof ResizeObserver !== 'function') return;
      const observer = new ResizeObserver(() => setHeight(el.clientHeight));
      observer.observe(el);
      return () => observer.disconnect();
    },
  );
  createEffect(
    () => ({
      index: props.currentIndex ?? -1,
      held: pointed() || focused(),
      height: height(),
    }),
    ({ index, held }) => {
      const tick = viewport?.querySelectorAll<HTMLElement>('.ura-prompt-nav-btn')[index];
      // Not while the ticks are in use: the one about to be clicked stays where it is.
      if (!viewport || !tick || held) return;
      const box = viewport.getBoundingClientRect();
      const at = tick.getBoundingClientRect();
      if (at.top < box.top || at.bottom > box.bottom) {
        viewport.scrollTop += (at.top + at.bottom - box.top - box.bottom) / 2;
      }
    },
  );

  return (
    <nav
      class="ura-prompt-nav"
      aria-label={t('chat.timeline.promptNavigator')}
      onPointerEnter={() => setPointed(true)}
      onPointerLeave={() => setPointed(false)}
      onFocusIn={(event) => setFocused(event.target.matches(':focus-visible'))}
      onFocusOut={() => setFocused(false)}
    >
      <SmartScrollArea
        viewportClass="overscroll-y-contain"
        viewportRef={(el) => {
          viewport = el;
        }}
        watch={() => props.turns.length}
      >
        <div class="ura-prompt-nav-ticks">
          <For each={props.turns}>
            {(navTurn, index) => (
              <button
                type="button"
                class="ura-prompt-nav-btn"
                data-error={navTurn.status !== 'open' && navTurn.errorMessage ? 'true' : undefined}
                aria-label={t('chat.timeline.jumpPrompt', { index: index() + 1 })}
                aria-current={props.currentIndex === index() ? 'true' : undefined}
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
                    <div class="ura-prompt-nav-card-foot">
                      <span class="ura-prompt-nav-card-index">
                        {t('chat.timeline.promptOf', {
                          index: current().index + 1,
                          total: props.turns.length,
                        })}
                      </span>
                      <Show when={clockOf(turn(), props.is12HourTime === true)}>
                        {(time) => <span class="ura-prompt-nav-card-time">{time()}</span>}
                      </Show>
                    </div>
                    <p class="ura-prompt-nav-card-prompt">{promptOf(turn())}</p>
                    <div
                      class="ura-prompt-nav-card-reply-wrap"
                      data-error={reply().error ? 'true' : undefined}
                    >
                      <Show when={reply().error}>
                        <AlertCircle
                          class="ura-prompt-nav-card-error-icon stroke-icon w-3.5 h-3.5 shrink-0"
                          aria-hidden="true"
                        />
                      </Show>
                      <p
                        class="ura-prompt-nav-card-reply"
                        data-empty={reply().empty ? 'true' : undefined}
                        data-error={reply().error ? 'true' : undefined}
                      >
                        {reply().text}
                      </p>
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
