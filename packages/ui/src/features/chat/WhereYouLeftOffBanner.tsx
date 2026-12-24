import type { JSX } from '@solidjs/web';
import type { SessionRecap } from '@usagii/shared';
import { createMemo, Show } from 'solid-js';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import { PillButton } from '../../primitives/controls/PillButton';
import { History, X } from '../../primitives/icon';
import { Collapse } from '../../primitives/motion/Collapse';

export interface WhereYouLeftOffBannerProps {
  readonly recap: SessionRecap | null;
  /** Puts the next step into the composer; never sends it. */
  readonly onResume: (prompt: string) => void;
  readonly onReviewDiff?: () => void;
  readonly onDismiss: () => void;
}

/**
 * @feature WhereYouLeftOffBanner
 * @invariants
 * - Facts the engine read from the journal and Git (no model call): last activity, working tree and,
 *   when the last turn left one open, the next step.
 * - Resume only fills the composer. Dismiss hides the recap until those facts change.
 * - The last block of the conversation, under the final reply: it scrolls with the chat and takes no
 *   space from the composer.
 * - Opens and closes through the shared `<Collapse />` accordion; the last recap stays rendered while
 *   it closes.
 * @consumers `pages/ChatWorkspace.tsx`
 */
export function WhereYouLeftOffBanner(props: WhereYouLeftOffBannerProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const shown = createMemo<SessionRecap | null>((prev) => props.recap ?? prev ?? null);
  const lastActivity = (recap: SessionRecap): string => {
    if (recap.lastTurnStatus === 'stopped') {
      return t('recap.activity.stopped', { text: recap.lastActivity });
    }
    if (recap.lastTurnStatus === 'needs_review') {
      return t('recap.activity.needsReview', { text: recap.lastActivity });
    }
    return recap.lastActivity;
  };
  const workingTree = ({ workingTree: tree }: SessionRecap): string => {
    if (!tree.available) return t('recap.tree.unavailable');
    const branch = tree.branch ?? t('recap.tree.detached');
    if (tree.changedFiles === 0) return t('recap.tree.clean', { branch });
    return t('recap.tree.changed', {
      branch,
      count: tree.changedFiles,
      files: tree.samplePaths.join(', '),
    });
  };
  const resume = (recap: SessionRecap): void =>
    props.onResume(
      recap.nextStep
        ? t('recap.resumePrompt', { step: recap.nextStep })
        : t('recap.resumePromptActivity', { text: recap.lastActivity }),
    );

  return (
    <Collapse open={props.recap !== null} data-recap-banner="true">
      <Show when={shown()}>
        {(recap) => (
          <section class="ura-recap" aria-label={t('recap.title')}>
            <div class="ura-timeline-divider" aria-hidden="true">
              <span class="ura-timeline-divider-rule" data-side="start" />
              <span class="ura-timeline-divider-route">
                <History class="ura-timeline-divider-glyph stroke-icon" />
                {t('recap.title')}
              </span>
              <span class="ura-timeline-divider-rule" data-side="end" />
            </div>
            <dl class="ura-recap-facts">
              <Show when={recap().nextStep}>
                {(step) => (
                  <>
                    <dt>{t('recap.next.label')}</dt>
                    <dd>{step()}</dd>
                  </>
                )}
              </Show>
              <dt>{t('recap.activity.label')}</dt>
              <dd>{lastActivity(recap())}</dd>
              <dt>{t('recap.tree.label')}</dt>
              <dd>{workingTree(recap())}</dd>
            </dl>
            <div class="flex flex-wrap items-center gap-2">
              <PillButton variant="secondary" size="sm" onClick={() => resume(recap())}>
                {t('recap.resume')}
              </PillButton>
              <Show when={props.onReviewDiff && recap().workingTree.changedFiles > 0}>
                <PillButton variant="secondary" size="sm" onClick={() => props.onReviewDiff?.()}>
                  {t('recap.reviewDiff')}
                </PillButton>
              </Show>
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
          </section>
        )}
      </Show>
    </Collapse>
  );
}
