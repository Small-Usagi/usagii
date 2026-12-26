import type { JSX } from '@solidjs/web';
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  Show,
  untrack,
} from 'solid-js';
import type { HydratedPlanEntry } from '../../../lib/chat-session';
import { cn } from '../../../lib/cn';
import { isIMECompositionEvent } from '../../../lib/ime';
import { Button } from '../../../primitives/controls/Button';
import { SmartScrollArea } from '../../../primitives/controls/SmartScrollArea';
import { Textarea } from '../../../primitives/controls/Textarea';
import { Check, ChevronRight, ListChecks } from '../../../primitives/icon';
import { Collapse, OrbitalIconSpinner } from '../../../primitives/motion';
import { usePrimitiveTranslate } from '../../../primitives/shared';

export interface ComposerPlanDockProps {
  /** The latest turn's plan, in order. */
  readonly entries: readonly HydratedPlanEntry[];
  /** The agent is still working the plan: the header shimmers and the icon spins. */
  readonly live?: boolean;
  /** The plan waits on the person (approve, decline or adjust): the dock opens by itself. */
  readonly awaitingDecision?: boolean;
  readonly onApprove?: () => void;
  readonly onDecline?: () => void;
  /** Called with the person's note on what to change. */
  readonly onAdjust?: (note: string) => void;
}

/**
 * Who last decided whether the dock is open. `auto` follows {@link ComposerPlanDockProps.awaitingDecision};
 * `open` and `closed` are the person's own clicks and win until the next decision starts.
 */
type DockOverride = 'auto' | 'open' | 'closed';

/** Which step the header names: the one in progress, else the next pending one, else the last. */
export function currentPlanStep(
  entries: readonly HydratedPlanEntry[],
): { readonly entry: HydratedPlanEntry; readonly index: number } | null {
  const pick = (status: string) => entries.findIndex((entry) => entry.status === status);
  const active = pick('in_progress');
  const index = active >= 0 ? active : pick('pending') >= 0 ? pick('pending') : entries.length - 1;
  const entry = entries[index];
  return entry ? { entry, index } : null;
}

/**
 * @feature ComposerPlanDock
 * @invariants
 * - Docked tab on the composer's top edge (`.ura-cmp-plan-dock`), never inline in the timeline.
 * - Collapsed by default; the header names the step in progress (like the thinking block's header).
 * - Opens by itself while `awaitingDecision`, and closes again once the decision is made, unless the
 *   person opened it themselves, which keeps it open until they close it.
 */
export function ComposerPlanDock(props: ComposerPlanDockProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const id = createUniqueId();
  const [override, setOverride] = createSignal<DockOverride>('auto');
  const [adjusting, setAdjusting] = createSignal(false);
  const [note, setNote] = createSignal('');

  const awaiting = () => props.awaitingDecision === true;
  const open = () => (override() === 'auto' ? awaiting() : override() === 'open');

  // A new decision starts from `auto` again, so it opens even if the person closed the last one. When a
  // decision ends, a dock that only opened for it closes; one the person opened stays open.
  createEffect(
    () => awaiting(),
    (now, before) => {
      if (now === before) return;
      if (untrack(override) === 'closed') setOverride('auto');
      if (!now) {
        setAdjusting(false);
        setNote('');
      }
    },
  );

  const toggle = () => {
    const next = !open();
    // Closing a dock that opened by itself is still the person's choice for this decision.
    setOverride(next ? 'open' : awaiting() ? 'closed' : 'auto');
  };

  const total = () => props.entries.length;
  const done = () => props.entries.filter((entry) => entry.status === 'completed').length;
  const current = createMemo(() => currentPlanStep(props.entries));
  const allDone = () => total() > 0 && done() === total();

  const headerText = () => {
    if (awaiting()) return t('chat.plan.dock.review');
    if (allDone()) return t('chat.plan.dock.done');
    return current()?.entry.content ?? t('chat.plan.dock.title');
  };
  const stepText = () =>
    t('chat.plan.dock.step', {
      current: String(allDone() ? total() : (current()?.index ?? 0) + 1),
      total: String(total()),
    });

  const submitNote = () => {
    const text = note().trim();
    if (!text) return;
    props.onAdjust?.(text);
    setAdjusting(false);
    setNote('');
  };

  return (
    <div
      class="ura-cmp-plan-dock"
      data-plan-dock="true"
      data-open={open() ? 'true' : 'false'}
      data-live={props.live && !awaiting() ? 'true' : 'false'}
      data-awaiting={awaiting() ? 'true' : 'false'}
    >
      <button
        type="button"
        class="ura-cmp-plan-head"
        aria-expanded={open() ? 'true' : 'false'}
        aria-controls={id}
        onClick={toggle}
      >
        <OrbitalIconSpinner active={props.live === true && !awaiting() && !allDone()}>
          <ListChecks class="ura-cmp-plan-icon stroke-icon size-3.5 shrink-0" aria-hidden="true" />
        </OrbitalIconSpinner>
        <span
          class="ura-cmp-plan-label ura-shimmer-text"
          data-text={headerText()}
          data-shimmer={props.live === true && !awaiting() && !allDone() ? 'true' : undefined}
        >
          {headerText()}
        </span>
        <span class="ura-cmp-plan-count font-ui tabular-nums">{stepText()}</span>
        <ChevronRight class="ura-cmp-plan-chevron size-4 shrink-0" aria-hidden="true" />
      </button>

      <Collapse id={id} open={open()}>
        <div class="ura-cmp-plan-body">
          <SmartScrollArea viewportClass="ura-cmp-plan-scroll" watch={() => props.entries.length}>
            <ol class="ura-cmp-plan-list">
              <For each={props.entries}>
                {(entry) => (
                  <li
                    class="ura-cmp-plan-row"
                    data-status={entry.status}
                    aria-current={entry.status === 'in_progress' ? 'step' : undefined}
                  >
                    <Show
                      when={entry.status === 'completed'}
                      fallback={
                        <Show
                          when={entry.status === 'in_progress'}
                          fallback={<span class="ura-ctx-circle" aria-hidden="true" />}
                        >
                          <span class="ura-ctx-spinner" aria-hidden="true" />
                        </Show>
                      }
                    >
                      <span class="ura-ctx-task-check-wrap" aria-hidden="true">
                        <Check class="ura-ctx-task-check stroke-icon shrink-0" aria-hidden="true" />
                      </span>
                    </Show>
                    <span
                      class={cn('ura-ctx-task-text', {
                        'is-done': entry.status === 'completed',
                        'is-active': entry.status === 'in_progress',
                      })}
                    >
                      {entry.content}
                    </span>
                  </li>
                )}
              </For>
            </ol>
          </SmartScrollArea>

          <Show when={awaiting()}>
            <Show
              when={adjusting()}
              fallback={
                <div class="ura-cmp-plan-actions">
                  <Show when={props.onDecline}>
                    <Button variant="ghost" size="sm" onClick={() => props.onDecline?.()}>
                      {t('chat.plan.dock.decline')}
                    </Button>
                  </Show>
                  <Show when={props.onAdjust}>
                    <Button variant="secondary" size="sm" onClick={() => setAdjusting(true)}>
                      {t('chat.plan.dock.adjust')}
                    </Button>
                  </Show>
                  <Show when={props.onApprove}>
                    <Button variant="primary" size="sm" onClick={() => props.onApprove?.()}>
                      {t('chat.plan.dock.approve')}
                    </Button>
                  </Show>
                </div>
              }
            >
              <div class="ura-cmp-plan-adjust">
                <Textarea
                  id={`${id}-adjust`}
                  label={t('chat.plan.dock.adjustLabel')}
                  hideLabel
                  placeholder={t('chat.plan.dock.adjustLabel')}
                  value={note()}
                  onInput={setNote}
                  onKeyDown={(event) => {
                    // Enter that confirms Japanese or Chinese input is not a send.
                    if (isIMECompositionEvent(event)) return;
                    if (event.key === 'Enter' && !event.shiftKey) {
                      event.preventDefault();
                      submitNote();
                    } else if (event.key === 'Escape') {
                      setAdjusting(false);
                    }
                  }}
                />
                <div class="ura-cmp-plan-actions">
                  <Button variant="ghost" size="sm" onClick={() => setAdjusting(false)}>
                    {t('chat.plan.dock.cancel')}
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={note().trim().length === 0}
                    onClick={submitNote}
                  >
                    {t('chat.plan.dock.sendAdjust')}
                  </Button>
                </div>
              </div>
            </Show>
          </Show>
        </div>
      </Collapse>
    </div>
  );
}
