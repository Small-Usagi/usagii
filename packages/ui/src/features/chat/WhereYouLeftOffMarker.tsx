import type { JSX } from '@solidjs/web';
import type { SessionRecap } from '@usagii/shared';
import { createMemo, Show } from 'solid-js';
import { cn } from '../../lib/cn';
import { timeAgo } from '../../lib/github-attach';
import { PillButton } from '../../primitives/controls/PillButton';
import { DashedLine } from '../../primitives/display/DashedOutline';
import { History, X } from '../../primitives/icon';
import { Collapse } from '../../primitives/motion/Collapse';
import { usePrimitiveTranslate } from '../../primitives/shared';

export interface WhereYouLeftOffMarkerProps {
  readonly recap: SessionRecap | null;
  /** Puts the next step into the composer; never sends it. */
  readonly onResume: (prompt: string) => void;
  readonly onReviewDiff?: () => void;
  readonly onDismiss: () => void;
}

/**
 * @feature WhereYouLeftOffMarker
 * @invariants
 * - The break in time, drawn as a timeline divider after the last turn: how long ago it was and, when
 *   there are any, the next open step and the changed files. The last request is not repeated: it is
 *   right above. A Git status that is clean or did not arrive shows nothing.
 * - Facts come from the journal and Git (no model call).
 * - Continue only fills the composer. Dismiss hides the marker until those facts change.
 * - Opens and closes through the shared `<Collapse />` accordion; the last recap stays rendered while
 *   it closes. The space above is inside it, so a closed marker takes no room.
 * @consumers `pages/ChatWorkspace.tsx` (the `tail` of `<Timeline />`)
 */
export function WhereYouLeftOffMarker(props: WhereYouLeftOffMarkerProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const shown = createMemo<SessionRecap | null>((prev) => props.recap ?? prev ?? null);
  const changes = ({ workingTree: tree }: SessionRecap): string => {
    if (!tree.available || tree.changedFiles === 0) return '';
    return t(tree.changedFiles === 1 ? 'recap.tree.changedOne' : 'recap.tree.changed', {
      branch: tree.branch ?? t('recap.tree.detached'),
      count: tree.changedFiles,
    });
  };
  const resume = (recap: SessionRecap): void =>
    props.onResume(
      recap.nextStep
        ? t('recap.resumePrompt', { step: recap.nextStep })
        : t('recap.resumePromptActivity', { text: recap.lastActivity }),
    );

  return (
    <Collapse open={props.recap !== null} data-recap-marker="true">
      <Show when={shown()}>
        {(recap) => {
          const hasFacts = () => Boolean(recap().nextStep || changes(recap()));
          return (
            <section class="flex flex-col gap-2 pt-6" aria-label={t('recap.title')}>
              <div class="ura-timeline-divider" data-timeline-divider="recap">
                <span aria-hidden="true" class="ura-timeline-divider-rule" data-side="start">
                  <DashedLine from="end" />
                </span>
                <div class="ura-timeline-divider-body" data-layout="row">
                  <span class="ura-timeline-divider-route">
                    <History class="ura-timeline-divider-glyph" aria-hidden="true" />
                    <span class="ura-timeline-divider-title">{t('recap.title')}</span>
                  </span>
                  <span>
                    {timeAgo(
                      new Date(recap().lastTurnAt).toISOString(),
                      document.documentElement.lang || undefined,
                    )}
                  </span>
                </div>
                <span aria-hidden="true" class="ura-timeline-divider-rule" data-side="end">
                  <DashedLine from="start" />
                </span>
              </div>
              <div
                class={cn(
                  'flex flex-wrap items-center gap-x-3 gap-y-2',
                  !hasFacts() && 'justify-center',
                )}
              >
                <Show when={hasFacts()}>
                  <div class="flex-1 basis-sidebar min-w-0 flex flex-col gap-1">
                    <Show when={recap().nextStep}>
                      {(step) => (
                        <span class="text-body text-fg-primary wrap-anywhere">{step()}</span>
                      )}
                    </Show>
                    <Show when={changes(recap())}>
                      {(text) => (
                        <span
                          class="text-caption text-fg-muted wrap-anywhere"
                          title={recap().workingTree.samplePaths.join(', ')}
                        >
                          {text()}
                        </span>
                      )}
                    </Show>
                  </div>
                </Show>
                <div class="flex items-center gap-1">
                  <Show when={props.onReviewDiff && changes(recap())}>
                    <PillButton variant="ghost" size="sm" onClick={() => props.onReviewDiff?.()}>
                      {t('recap.reviewDiff')}
                    </PillButton>
                  </Show>
                  <PillButton variant="secondary" size="sm" onClick={() => resume(recap())}>
                    {t('recap.resume')}
                  </PillButton>
                  <PillButton
                    variant="ghost"
                    size="sm"
                    iconOnly
                    ariaLabel={t('recap.dismiss')}
                    title={t('recap.dismiss')}
                    onClick={() => props.onDismiss()}
                  >
                    <X class="stroke-icon w-3 h-3" aria-hidden="true" />
                  </PillButton>
                </div>
              </div>
            </section>
          );
        }}
      </Show>
    </Collapse>
  );
}
