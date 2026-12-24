import type { JSX } from '@solidjs/web';
import { parseUserTurnEnvelope, type QueuedFollowUpItem } from '@usagii/shared';
import { createMemo, createSignal, For, Show } from 'solid-js';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import { PillButton } from '../../primitives/controls/PillButton';
import { UnstyledButton } from '../../primitives/controls/UnstyledButton';
import { ArrowUp, ChevronRight, CornerDownLeft, PencilLine, Trash2 } from '../../primitives/icon';

/** Display text of a queued prompt: the user's words without the composer envelope blocks. */
export function queuedPromptDisplay(prompt: string): string {
  return parseUserTurnEnvelope(prompt).prompt;
}

export interface QueuedFollowUpStripProps {
  readonly items: readonly QueuedFollowUpItem[];
  readonly running: boolean;
  readonly onPromoteToSteer: (id: string) => void | Promise<void>;
  readonly onEdit?: (item: QueuedFollowUpItem) => void | Promise<void>;
  readonly onCancel: (id: string) => void | Promise<void>;
  /** Start folded to the header row, as when the plan dock sits below and space is short. */
  readonly defaultCollapsed?: boolean;
}

/**
 * @primitive QueuedFollowUpStrip
 * @invariants
 * - Renders ONLY queued follow-up items (`mode === 'queue' && status === 'queued'`); pending steer items render inline in `<Timeline />` and consumed/cancelled items are hidden.
 * - Docked as a tab on the composer's top edge (`.ura-cmp-queue-dock`), styled like `<ComposerPlanDock />`; when the plan dock is there too, it sits on top of it, inset, as a second tab. Uses only `usagii` primitives (`<PillButton />`, Hugeicons `<Icon />`) and semantic `--ura-*` tokens.
 * - The `aria-live="polite"` region stays mounted while the strip content comes and goes, so the first queued item is announced (a live region inserted together with its content is often missed).
 * - Exposes uniform `w-3 h-3` icon-only actions (`ArrowUp` one-click Promote to Steer when running, `PencilLine` edit, `Trash2` cancel) with tooltips and zero badge clutter.
 * - Foldable: the header row (`N queued`, the next prompt while folded, a `ChevronRight`) folds the list away (items stay queued and still auto-dispatch FIFO); `defaultCollapsed` starts it folded.
 * - Shows the user's words only: composer envelope blocks (`<attached_context>` …) are stripped from the displayed prompt.
 * @consumers `<Composer />` (its `queuedFollowUps` prop, docked on the shell's top edge), `packages/ui/test/queued-followup-strip.test.tsx`, `packages/ui/test/composer-triggers.test.tsx`
 */
export function QueuedFollowUpStrip(props: QueuedFollowUpStripProps): JSX.Element {
  const t = usePrimitiveTranslate();

  const queuedItems = createMemo(() =>
    props.items.filter((item) => item.mode === 'queue' && item.status === 'queued'),
  );
  const [collapsed, setCollapsed] = createSignal(props.defaultCollapsed === true);
  const toggleLabel = () =>
    collapsed()
      ? t('chat.queue.expand', { count: queuedItems().length })
      : t('chat.queue.collapse');

  return (
    // A real box, not `display: contents`: some Chromium/WebView2 accessibility trees drop
    // announcements from a `contents` live region when its children mount/unmount.
    <div aria-live="polite" data-queued-followup-live="true">
      <Show when={queuedItems().length > 0}>
        <section
          class="ura-cmp-queue-dock"
          aria-label={t('chat.queue.groupLabel')}
          data-queued-followup-strip="true"
          data-collapsed={collapsed() ? 'true' : undefined}
        >
          <UnstyledButton
            variant="dock-tab-head"
            aria-expanded={collapsed() ? 'false' : 'true'}
            aria-label={toggleLabel()}
            title={toggleLabel()}
            onClick={() => setCollapsed((v) => !v)}
          >
            <CornerDownLeft class="size-3.5 shrink-0" aria-hidden="true" />
            <span class="ura-cmp-queue-count">
              {t('chat.queue.count', { count: queuedItems().length })}
            </span>
            <span class="ura-cmp-queue-next">
              <Show when={collapsed()}>{queuedPromptDisplay(queuedItems()[0]?.prompt ?? '')}</Show>
            </span>
            <ChevronRight class="ura-cmp-queue-chevron size-4 shrink-0" aria-hidden="true" />
          </UnstyledButton>
          <div class="ura-cmp-queue-list">
            <For each={collapsed() ? [] : queuedItems()}>
              {(item) => (
                <div class="ura-cmp-queue-row" data-queue-item-id={item.id}>
                  <span class="ura-cmp-queue-prompt">{queuedPromptDisplay(item.prompt)}</span>
                  <div class="inline-flex items-center gap-1 shrink-0">
                    <Show when={props.running}>
                      <PillButton
                        variant="ghost"
                        size="xs"
                        iconOnly
                        ariaLabel={t('chat.queue.promoteToSteer')}
                        title={t('chat.queue.promoteToSteer')}
                        onClick={() => {
                          void props.onPromoteToSteer(item.id);
                        }}
                      >
                        <ArrowUp class="w-3 h-3" aria-hidden="true" />
                      </PillButton>
                    </Show>
                    <Show when={props.onEdit}>
                      <PillButton
                        variant="ghost"
                        size="xs"
                        iconOnly
                        ariaLabel={t('chat.queue.edit')}
                        title={t('chat.queue.edit')}
                        onClick={() => {
                          void props.onEdit?.(item);
                        }}
                      >
                        <PencilLine class="w-3 h-3" aria-hidden="true" />
                      </PillButton>
                    </Show>
                    <PillButton
                      variant="ghost"
                      size="xs"
                      iconOnly
                      ariaLabel={t('chat.queue.delete')}
                      title={t('chat.queue.delete')}
                      onClick={() => {
                        void props.onCancel(item.id);
                      }}
                    >
                      <Trash2 class="w-3 h-3" aria-hidden="true" />
                    </PillButton>
                  </div>
                </div>
              )}
            </For>
          </div>
        </section>
      </Show>
    </div>
  );
}
