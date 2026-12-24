import type { JSX } from '@solidjs/web';
import { type Accessor, createMemo, createSignal, For, onCleanup, Show, untrack } from 'solid-js';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import { UnstyledButton } from '../../primitives/controls/UnstyledButton';
import { UsageMeter } from '../../primitives/display/UsageMeter';
import { GlassPopover } from '../../primitives/overlay/GlassPopover';
import type { ProviderUsageMeterEntry, UsageMeterWindowSpec } from '../../registries';
import { renderUsageProviderMark, UsageProviderCard } from './UsageProviderCard';

export type { ProviderUsageMeterEntry, UsageMeterWindowSpec };

export interface UsageLimitRingsProps {
  /**
   * Meters to show, already ordered and filtered (see `resolveRailUsageMeters`). Real data only: with
   * none, the tracker renders nothing at all.
   */
  readonly meters?: Accessor<readonly ProviderUsageMeterEntry[]>;
  /** Opens Settings › Usage; shown as "Customize meters…" in the meter popover when provided. */
  readonly onCustomize?: () => void;
}

const HOVER_CLOSE_DELAY_MS = 120;
const NO_METERS: readonly ProviderUsageMeterEntry[] = [];

/**
 * Lower-left rail usage limit meters with dead-center provider marks,
 * hover-only trigger framing, and a floating GlassPopover breakdown card.
 * Renders nothing when `meters` is empty (no fabricated defaults). Local cache savings are not shown
 * here; they live in Settings › Usage, apart from provider quota.
 */
export function UsageLimitRings(props: UsageLimitRingsProps): JSX.Element {
  const t = usePrimitiveTranslate();
  // Keep `selectedId` retained while `popoverOpen` is false so GlassPopover's
  // exit-bloom animation keeps its content and anchor instead of collapsing to an empty dot.
  const [selectedId, setSelectedId] = createSignal<string | null>(null);
  const [popoverOpen, setPopoverOpen] = createSignal(false);
  const [pinned, setPinned] = createSignal(false);
  const triggerRefs = new Map<string, HTMLButtonElement>();
  let closeTimer: ReturnType<typeof setTimeout> | undefined;

  const cancelPendingClose = (): void => {
    if (closeTimer !== undefined) {
      clearTimeout(closeTimer);
      closeTimer = undefined;
    }
  };

  const openFor = (id: string): void => {
    setSelectedId(id);
    setPopoverOpen(true);
  };

  const closeNow = (): void => {
    cancelPendingClose();
    setPinned(false);
    setPopoverOpen(false);
  };

  const scheduleHoverClose = (): void => {
    if (pinned()) return;
    cancelPendingClose();
    closeTimer = setTimeout(() => {
      closeTimer = undefined;
      if (!pinned()) {
        setPopoverOpen(false);
      }
    }, HOVER_CLOSE_DELAY_MS);
  };

  onCleanup(() => {
    cancelPendingClose();
  });

  const entries = createMemo<readonly ProviderUsageMeterEntry[]>(() =>
    props.meters ? props.meters() : NO_METERS,
  );

  const activeEntry = createMemo<ProviderUsageMeterEntry | undefined>(() => {
    const id = selectedId();
    if (!id) return undefined;
    return entries().find((entry) => entry.id === id);
  });

  const activeAnchorEl = (): HTMLElement | undefined => {
    const id = selectedId();
    return id ? triggerRefs.get(id) : undefined;
  };

  return (
    <Show when={entries().length > 0}>
      <fieldset
        aria-label={t('shell.usage.title')}
        class="m-0 p-0 border-0 relative flex flex-col items-center gap-1"
      >
        {/* By id: new numbers keep the button, which is what the open card hangs on. */}
        <For each={entries()} keyed={(entry) => entry.id}>
          {(entry) => {
            const id = untrack(() => entry().id);
            const isOpen = () => popoverOpen() && selectedId() === id;
            // Drop the trigger ref when this meter unregisters so the map never holds detached nodes.
            let trigger: HTMLButtonElement | undefined;
            onCleanup(() => {
              if (triggerRefs.get(id) === trigger) triggerRefs.delete(id);
            });
            const ariaLabel = () =>
              entry().triggerAriaLabel ??
              t('shell.usage.triggerProvider', { provider: entry().label });
            return (
              <UnstyledButton
                ref={(el) => {
                  trigger = el;
                  triggerRefs.set(id, el);
                }}
                type="button"
                aria-label={ariaLabel()}
                aria-expanded={isOpen() ? 'true' : 'false'}
                aria-haspopup="dialog"
                variant="ghost-tile-trigger"
                onPointerEnter={() => {
                  cancelPendingClose();
                  if (!pinned()) {
                    openFor(id);
                  }
                }}
                onPointerLeave={scheduleHoverClose}
                onBlur={(event: FocusEvent) => {
                  // Tabbing into the card keeps it open.
                  const next = event.relatedTarget;
                  if (next instanceof Element && next.closest('.ura-usage-popover')) return;
                  scheduleHoverClose();
                }}
                onFocus={() => {
                  cancelPendingClose();
                  openFor(id);
                }}
                onClick={() => {
                  cancelPendingClose();
                  if (pinned() && popoverOpen() && selectedId() === id) {
                    setPinned(false);
                    setPopoverOpen(false);
                  } else {
                    setPinned(true);
                    openFor(id);
                  }
                }}
              >
                <UsageMeter
                  billing={entry().billing}
                  shortPctLeft={entry().shortLimit?.pctLeft ?? null}
                  weeklyPctLeft={entry().weeklyLimit?.pctLeft}
                  creditPctLeft={
                    entry().billing === 'credit'
                      ? (entry().creditBalance?.pctLeft ?? entry().weeklyLimit?.pctLeft)
                      : undefined
                  }
                  monthlyPctLeft={entry().monthlyLimit?.pctLeft ?? null}
                  overflowEnabled={entry().overflowEnabled}
                  center={renderUsageProviderMark(entry().providerId, 'meter')}
                />
              </UnstyledButton>
            );
          }}
        </For>

        <GlassPopover
          open={popoverOpen() && activeEntry() !== undefined}
          onClose={closeNow}
          role="dialog"
          ariaLabel={t('shell.usage.title')}
          placement="left"
          align="start"
          anchorEl={activeAnchorEl}
          onPointerEnter={cancelPendingClose}
          onPointerLeave={scheduleHoverClose}
        >
          <Show when={activeEntry()}>
            {(entry) => (
              <UsageProviderCard
                entry={entry()}
                onCustomize={
                  props.onCustomize
                    ? () => {
                        closeNow();
                        props.onCustomize?.();
                      }
                    : undefined
                }
              />
            )}
          </Show>
        </GlassPopover>
      </fieldset>
    </Show>
  );
}
