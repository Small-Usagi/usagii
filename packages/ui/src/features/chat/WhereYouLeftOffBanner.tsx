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
          <div class="ura-chat-composer-card pb-2">
            <section
              class="ura-chat-column box-border rounded-panel bg-bg-elevated border border-solid border-border-subtle px-4 py-3 flex flex-col gap-2"
              aria-label={t('recap.title')}
            >
              <div class="flex items-center gap-2 text-fg-primary">
                <History class="stroke-icon w-4 h-4 shrink-0 text-fg-muted" aria-hidden="true" />
                <span class="flex-1 min-w-0 truncate text-caption font-heading">
                  {t('recap.title')}
                </span>
                <PillButton
                  variant="ghost"
                  size="xs"
                  iconOnly
                  ariaLabel={t('recap.dismiss')}
                  title={t('recap.dismiss')}
                  onClick={() => props.onDismiss()}
                >
                  <X class="stroke-icon w-3 h-3" aria-hidden="true" />
                </PillButton>
              </div>
              <ul class="m-0 p-0 list-none flex flex-col gap-1 text-caption text-fg-secondary">
                <li class="truncate" title={recap().lastActivity}>
                  <span class="text-fg-muted">{t('recap.activity.label')} </span>
                  {lastActivity(recap())}
                </li>
                <li class="truncate" title={workingTree(recap())}>
                  <span class="text-fg-muted">{t('recap.tree.label')} </span>
                  {workingTree(recap())}
                </li>
                <Show when={recap().nextStep}>
                  {(step) => (
                    <li class="truncate" title={step()}>
                      <span class="text-fg-muted">{t('recap.next.label')} </span>
                      {step()}
                    </li>
                  )}
                </Show>
              </ul>
              <div class="flex flex-wrap items-center gap-2">
                <PillButton variant="secondary" size="sm" onClick={() => resume(recap())}>
                  {t('recap.resume')}
                </PillButton>
                <Show when={props.onReviewDiff && recap().workingTree.changedFiles > 0}>
                  <PillButton variant="ghost" size="sm" onClick={() => props.onReviewDiff?.()}>
                    {t('recap.reviewDiff')}
                  </PillButton>
                </Show>
              </div>
            </section>
          </div>
        )}
      </Show>
    </Collapse>
  );
}
