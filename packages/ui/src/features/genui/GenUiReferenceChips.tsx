import type { JSX } from '@solidjs/web';
import { createMemo, createSignal, createUniqueId, For, onCleanup, Show } from 'solid-js';
import { Badge } from '../../components/primitives';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import { UnstyledButton } from '../../primitives/controls/UnstyledButton';
import { MessageSquareQuote, X } from '../../primitives/icon';
import { GlassPopover } from '../../primitives/overlay/GlassPopover';
import type { GenUiQuotedReference } from './GenUiQuotePopover';

/** Props for {@link GenUiReferenceChips}. */
export interface GenUiReferenceChipsProps {
  readonly references: readonly GenUiQuotedReference[];
  readonly onRemove: (id: string) => void;
}

interface HoverTarget {
  readonly id: string;
  readonly anchor: HTMLElement;
}

const CLOSE_DELAY_MS = 110;

/**
 * @feature GenUiReferenceChips
 * @invariants
 * - Quoted GenUI blocks render as inline chips at the start of the composer's draft area, never as a
 *   tray above the shell, so the shell's height grows only by one wrapping row.
 * - Hovering, focusing or pressing a chip's label blooms one shared `<GlassPopover role="tooltip" placement="up" />`
 *   with the block's kind, title and the user's comment, linked through `aria-describedby`.
 *   The surface holds no controls; the remove button lives on the chip.
 * - Hover intent bridges the chip-to-surface gap with a short close timer that every open cancels.
 * - The popover stores the reference id (never the object) and re-reads it from `props.references`,
 *   so removing the hovered chip closes it. There is no Clear all: each chip removes itself.
 * @consumers `<Composer />`
 */
export function GenUiReferenceChips(props: GenUiReferenceChipsProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const tooltipId = `ura-ref-tooltip-${createUniqueId()}`;
  const [target, setTarget] = createSignal<HoverTarget | null>(null);
  let closeTimer: ReturnType<typeof setTimeout> | undefined;

  const cancelClose = (): void => {
    if (closeTimer !== undefined) {
      clearTimeout(closeTimer);
      closeTimer = undefined;
    }
  };
  const scheduleClose = (): void => {
    cancelClose();
    closeTimer = setTimeout(() => {
      setTarget(null);
      closeTimer = undefined;
    }, CLOSE_DELAY_MS);
  };
  const closeNow = (): void => {
    cancelClose();
    setTarget(null);
  };
  const open = (id: string, anchor: HTMLElement): void => {
    cancelClose();
    setTarget({ id, anchor });
  };
  onCleanup(cancelClose);
  // The chip that has keyboard focus keeps its description up when the pointer moves away.
  let focusedId: string | undefined;
  const leave = (): void => {
    if (focusedId === undefined || focusedId !== target()?.id) scheduleClose();
  };

  const active = createMemo(() => {
    const current = target();
    return current ? props.references.find((ref) => ref.id === current.id) : undefined;
  });

  return (
    <Show when={props.references.length > 0}>
      <ul
        class="ura-chat-ref-chips"
        aria-label={t('chat.composer.refs.label', { count: props.references.length })}
        data-genui-ref-chips="true"
      >
        <For each={props.references}>
          {(ref) => {
            let chip: HTMLLIElement | undefined;
            const show = (): void => {
              if (chip) open(ref.id, chip);
            };
            const focus = (): void => {
              focusedId = ref.id;
              show();
            };
            const blur = (): void => {
              if (focusedId === ref.id) focusedId = undefined;
              scheduleClose();
            };
            return (
              <li
                ref={(element) => {
                  chip = element;
                }}
                class="ura-chat-ref-chip"
                data-ref-kind={ref.kind}
              >
                <UnstyledButton
                  type="button"
                  variant="ref-chip-label"
                  aria-describedby={active()?.id === ref.id ? tooltipId : undefined}
                  onPointerEnter={show}
                  onPointerLeave={leave}
                  onFocus={focus}
                  onBlur={blur}
                  // Pressing the chip shows its description; Escape or a click outside hides it.
                  onClick={show}
                >
                  <MessageSquareQuote class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span class="truncate">{ref.title}</span>
                </UnstyledButton>
                <UnstyledButton
                  type="button"
                  variant="ref-chip-remove"
                  onPointerEnter={show}
                  onPointerLeave={leave}
                  aria-label={t('chat.composer.refs.remove', { title: ref.title })}
                  onClick={() => {
                    if (target()?.id === ref.id) closeNow();
                    props.onRemove(ref.id);
                  }}
                >
                  <X class="stroke-icon w-3 h-3" aria-hidden="true" />
                </UnstyledButton>
              </li>
            );
          }}
        </For>
      </ul>
      <GlassPopover
        open={active() !== undefined}
        onClose={closeNow}
        id={tooltipId}
        role="tooltip"
        placement="up"
        align="start"
        anchorEl={() => target()?.anchor}
        onPointerEnter={cancelClose}
        onPointerLeave={leave}
      >
        <Show when={active()}>
          {(ref) => (
            <div class="ura-chat-ref-popover-body">
              <div class="flex items-center gap-1.5 min-w-0">
                <Badge tone="info">{ref().kind}</Badge>
                <span class="text-caption font-heading text-fg-primary truncate">
                  {ref().title}
                </span>
              </div>
              <Show
                when={ref().comment.trim()}
                fallback={
                  <p class="text-caption text-fg-muted m-0">{t('chat.composer.refs.noComment')}</p>
                }
              >
                {(comment) => (
                  <p class="text-caption text-fg-secondary m-0 whitespace-pre-wrap break-words">
                    {comment()}
                  </p>
                )}
              </Show>
            </div>
          )}
        </Show>
      </GlassPopover>
    </Show>
  );
}
