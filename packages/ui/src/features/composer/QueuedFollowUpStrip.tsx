import type { JSX } from '@solidjs/web';
import { type QueuedFollowUpItem, readAnnotationTokens } from '@usagii/shared';
import { createMemo, For, Show } from 'solid-js';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import { promptWithNames } from '../../lib/sent-references';
import { PillButton } from '../../primitives/controls/PillButton';
import { DashedOutline } from '../../primitives/display/DashedOutline';
import { ArrowRight, PencilLine, Queue, Trash2 } from '../../primitives/icon';

/** Display text of a queued prompt: the user's words without the composer envelope blocks. */
export function queuedPromptDisplay(prompt: string): string {
  return readAnnotationTokens(promptWithNames(prompt));
}

export interface QueuedFollowUpStripProps {
  readonly items: readonly QueuedFollowUpItem[];
  readonly running: boolean;
  readonly onPromoteToSteer: (id: string) => void | Promise<void>;
  readonly onEdit?: (item: QueuedFollowUpItem) => void | Promise<void>;
  readonly onCancel: (id: string) => void | Promise<void>;
}

/**
 * @primitive QueuedFollowUpStrip
 * @invariants
 * - Renders ONLY queued follow-up items (`mode === 'queue' && status === 'queued'`); pending steer items render inline in `<Timeline />` and consumed/cancelled items are hidden.
 * - Sits inside the composer box, at the top above the editor (`.ura-cmp-queue`), so it never stacks with the plan dock on the shell's edge. Uses only `usagii` primitives (`<PillButton />`, Hugeicons `<Icon />`) and semantic `--ura-*` tokens.
 * - The `aria-live="polite"` region stays mounted while the strip content comes and goes, so the first queued item is announced (a live region inserted together with its content is often missed).
 * - No header and no fold: each queued prompt is one dashed row, like the dashed steer bubble in the timeline, with a `Queue` glyph. Its uniform `w-3 h-3` icon-only actions (`ArrowRight` one-click Promote to Steer when running, `PencilLine` edit, `Trash2` cancel) show on hover or keyboard focus, and always on touch screens. Past three rows the list scrolls.
 * - Shows the user's words only: composer envelope blocks (`<attached_context>` …) are stripped from the displayed prompt, and everything attached reads as its name.
 * @consumers `<Composer />` (its `queuedFollowUps` prop, at the top of the composer box), `packages/ui/test/queued-followup-strip.test.tsx`, `packages/ui/test/composer-triggers.test.tsx`
 */
export function QueuedFollowUpStrip(props: QueuedFollowUpStripProps): JSX.Element {
  const t = usePrimitiveTranslate();

  const queuedItems = createMemo(() =>
    props.items.filter((item) => item.mode === 'queue' && item.status === 'queued'),
  );
  return (
    // A real box, not `display: contents`: some Chromium/WebView2 accessibility trees drop
    // announcements from a `contents` live region when its children mount/unmount.
    <div aria-live="polite" data-queued-followup-live="true">
      <Show when={queuedItems().length > 0}>
        <section
          class="ura-cmp-queue"
          aria-label={t('chat.queue.groupLabel')}
          data-queued-followup-strip="true"
        >
          <div class="ura-cmp-queue-list">
            <For each={queuedItems()}>
              {(item) => (
                <div class="ura-cmp-queue-row" data-queue-item-id={item.id}>
                  <DashedOutline />
                  <Queue class="ura-cmp-queue-glyph" aria-hidden="true" />
                  <span class="ura-cmp-queue-prompt">{queuedPromptDisplay(item.prompt)}</span>
                  <div class="ura-cmp-queue-actions">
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
                        <ArrowRight class="w-3 h-3" aria-hidden="true" />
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
