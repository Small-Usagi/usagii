import type { JSX } from '@solidjs/web';
import type { ThreadAttentionSummary } from '@usagii/shared';
import { createEffect, createMemo, createSignal, onCleanup, Show } from 'solid-js';
import { cn } from '../../../lib/cn';
import { Hand, ShieldAlert } from '../../../primitives/icon';
import { GlassPopover } from '../../../primitives/overlay';
import { usePrimitiveTranslate } from '../../../primitives/shared';

const HOVER_CLOSE_DELAY_MS = 120;

interface AttentionHoverAnchor {
  readonly threadId: string;
  readonly anchorEl: HTMLElement;
}

export interface AttentionHoverTarget extends AttentionHoverAnchor {
  readonly attention: ThreadAttentionSummary;
}

export interface AttentionHoverController {
  readonly active: () => AttentionHoverTarget | null;
  readonly open: (target: AttentionHoverAnchor) => void;
  readonly scheduleClose: () => void;
  readonly cancelClose: () => void;
  readonly closeNow: () => void;
}

/**
 * Shared hover-intent controller for the session list's attention preview popover.
 * Keeps a single `<GlassPopover glide />` open as the pointer moves between attention rows or
 * across the gap onto the popover surface. `attentionOf` is read live, so the preview follows the
 * session and closes once nothing is pending.
 */
export function createAttentionHoverController(
  attentionOf: (threadId: string) => ThreadAttentionSummary | undefined,
): AttentionHoverController {
  const [anchor, setAnchor] = createSignal<AttentionHoverAnchor | null>(null);
  const active = createMemo((): AttentionHoverTarget | null => {
    const current = anchor();
    const attention = current ? attentionOf(current.threadId) : undefined;
    return current && attention ? { ...current, attention } : null;
  });
  let closeTimer: ReturnType<typeof setTimeout> | undefined;

  const cancelClose = (): void => {
    if (closeTimer !== undefined) {
      clearTimeout(closeTimer);
      closeTimer = undefined;
    }
  };

  const closeNow = (): void => {
    cancelClose();
    setAnchor(null);
  };

  const scheduleClose = (): void => {
    cancelClose();
    closeTimer = setTimeout(() => {
      closeTimer = undefined;
      setAnchor(null);
    }, HOVER_CLOSE_DELAY_MS);
  };

  const open = (target: AttentionHoverAnchor): void => {
    cancelClose();
    setAnchor(target);
  };

  // An answered session's row is rendered anew and its old element never gets `pointerleave`, so
  // forget the anchor here; otherwise the next question would open the preview without a hover.
  createEffect(
    () => [anchor(), active()] as const,
    ([current, target]) => {
      if (current && (!target || !current.anchorEl.isConnected)) closeNow();
    },
  );

  onCleanup(cancelClose);

  return { active, open, scheduleClose, cancelClose, closeNow };
}

export interface ThreadAttentionPopoverProps {
  readonly id: string;
  readonly target: AttentionHoverTarget | null;
  readonly sideBoundaryEl?: () => HTMLElement | undefined;
  readonly onClose: () => void;
  readonly onPointerEnter: () => void;
  readonly onPointerLeave: () => void;
}

/**
 * Shared hover preview card for sessions that require user attention (pending approval or question).
 * Reuses `<GlassPopover role="tooltip" placement="right" glide padding="compact" />` so the card
 * opens outside the sidebar edge and glides smoothly between attention rows.
 */
export function ThreadAttentionPopover(props: ThreadAttentionPopoverProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const attention = () => props.target?.attention;
  const extraCount = () => Math.max(0, (attention()?.count ?? 1) - 1);
  const isPermission = () => attention()?.kind === 'permission';

  return (
    <GlassPopover
      id={props.id}
      role="tooltip"
      open={props.target !== null}
      onClose={props.onClose}
      anchorEl={() => props.target?.anchorEl}
      sideBoundaryEl={props.sideBoundaryEl}
      placement="right"
      padding="compact"
      glide
      dismissOnWindowBlur={false}
      onPointerEnter={props.onPointerEnter}
      onPointerLeave={props.onPointerLeave}
      class="ura-attention-popover"
    >
      <Show when={attention()}>
        {(item) => (
          <div class="ura-attention-popover-body">
            <div class="ura-attention-popover-head">
              <span class="ura-attention-popover-badge">
                <Show
                  when={isPermission()}
                  fallback={<Hand class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />}
                >
                  <ShieldAlert class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />
                </Show>
                <span>
                  {isPermission()
                    ? t('chat.threads.attention.permission')
                    : t('chat.threads.attention.question')}
                </span>
              </span>
              <Show when={extraCount() > 0}>
                <span class="ura-attention-popover-count">
                  {t('chat.threads.attention.moreCount', { count: String(extraCount()) })}
                </span>
              </Show>
            </div>
            <p class="ura-attention-popover-title">{item().title}</p>
            <Show when={item().detail}>
              {(detail) => (
                <p
                  class={cn('ura-attention-popover-detail', {
                    'is-code': isPermission(),
                  })}
                >
                  {detail()}
                </p>
              )}
            </Show>
            <p class="ura-attention-popover-foot">{t('chat.threads.attention.clickToRespond')}</p>
          </div>
        )}
      </Show>
    </GlassPopover>
  );
}
