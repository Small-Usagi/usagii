import type { JSX } from '@solidjs/web';
import type { SubagentRunState, SubagentStepStatus } from '@usagii/shared';
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import { usePrimitiveTranslate } from '../../../components/primitives/shared';
import { Bot, Check, Clock, X } from '../../../primitives/icon';
import { CollapsibleCard } from '../../../primitives/inline-block/CollapsibleCard';
import { OrbitalIconSpinner } from '../../../primitives/motion/OrbitalIconSpinner';
import type {
  InlineBlockComponentProps,
  InlineBlockRegistry,
} from '../../../registries/inlineBlockRegistry';

export interface SubagentCardPayload {
  readonly run: SubagentRunState;
  readonly defaultOpen?: boolean;
  /** Opens the subagent's dedicated side-pane chat when clicked. */
  readonly onOpenSideChat?: (runId: string) => void;
}

function formatElapsedDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

/**
 * Formats the collapsed `"Now + Next"` summary pill for a subagent run, e.g.:
 * `2/5 · Updating protocol.ts (Editing protocol.ts…) → Next: Write migration`
 */
export function formatSubagentNowNextPill(run: SubagentRunState): string {
  const total = Math.max(1, run.totalSteps || run.steps.length);
  const clampedStep = Math.max(1, Math.min(total, run.currentStep));
  const activeStep =
    run.steps.find((step) => step.index === clampedStep) ??
    run.steps[clampedStep - 1] ??
    run.steps[0];
  const currentLabel = activeStep?.label ?? run.profileName ?? run.profileId;
  const activity = run.activeToolActivity?.trim();
  const nextLabel =
    run.nextStepLabel ??
    (run.status === 'running' || run.status === 'pending'
      ? run.steps.find((step) => step.index === clampedStep + 1)?.label
      : undefined);

  const nowSegment = activity ? `${currentLabel} (${activity})` : currentLabel;
  const nextSegment = nextLabel ? ` → Next: ${nextLabel}` : '';
  return `${clampedStep}/${total} · ${nowSegment}${nextSegment}`;
}

function stepDotClass(status: SubagentStepStatus): string {
  switch (status) {
    case 'completed':
      return 'ura-subagent-step-dot ura-subagent-step-dot-completed';
    case 'running':
      return 'ura-subagent-step-dot ura-subagent-step-dot-running';
    case 'failed':
      return 'ura-subagent-step-dot ura-subagent-step-dot-failed';
    case 'skipped':
      return 'ura-subagent-step-dot ura-subagent-step-dot-skipped';
    default:
      return 'ura-subagent-step-dot ura-subagent-step-dot-pending';
  }
}

/**
 * @feature SubagentCard
 * @invariants
 * - Non-interactive, read-only inline stream block registered under `'subagent-card'` in `InlineBlockRegistry` and mounted inside `<InlineBlockHost />`.
 * - Composes strictly from `<CollapsibleCard />`, `<Badge />`, and `<Icon />` (`--ura-ease-expo-out` / shared `.ura-accordion`), displaying the collapsed `"Now + Next"` pill (`2/5 · Step (Activity…) → Next: Step`) and an expandable vertical roadmap drawer with `8px` step rows.
 * - Zero raw interactive tags, zero layout chrome, zero hardcoded hex/px literals, and zero direct `motion` / `@kobalte/core` imports.
 * @consumers `ChatInlineBlocks`, `<Timeline />`, `<InlineBlockHost />`, `InlineBlockRegistry`, `packages/ui/test/subagent-card.test.tsx`
 */
export function SubagentCard(props: InlineBlockComponentProps<SubagentCardPayload>): JSX.Element {
  const t = usePrimitiveTranslate();
  const run = () => props.payload.run;
  const pillSummary = createMemo(() => formatSubagentNowNextPill(run()));
  const roleLabel = createMemo(() => run().profileName ?? run().roleKind ?? run().profileId);
  const statusLabel = createMemo(() => {
    switch (run().status) {
      case 'running':
        return t('subagents.status.running');
      case 'completed':
        return t('subagents.status.completed');
      case 'failed':
        return t('subagents.status.failed');
      case 'cancelled':
        return t('subagents.status.cancelled');
      default:
        return t('subagents.status.pending');
    }
  });

  const isRunning = () => run().status === 'running' || run().status === 'pending';
  const totalSteps = () => Math.max(1, run().totalSteps || run().steps.length);
  const clampedStep = () => Math.max(1, Math.min(totalSteps(), run().currentStep));
  const previewText = createMemo(() => run().activeToolActivity?.trim() || pillSummary());
  const [nowMs, setNowMs] = createSignal(Date.now());

  createEffect(
    () => ({ running: isRunning(), startedAt: run().startedAt }),
    ({ running, startedAt }) => {
      if (!running || startedAt === undefined || typeof window === 'undefined') return;
      setNowMs(Date.now());
      const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
      return () => window.clearInterval(timer);
    },
  );

  const elapsedLabel = createMemo((): string | undefined => {
    const started = run().startedAt;
    if (started === undefined) return undefined;
    const end = isRunning() ? nowMs() : (run().finishedAt ?? nowMs());
    return formatElapsedDuration(Math.max(0, end - started));
  });

  const openSideChat = (event: MouseEvent | KeyboardEvent) => {
    event.stopPropagation();
    props.payload.onOpenSideChat?.(run().runId);
  };

  return (
    <CollapsibleCard
      id={`subagent-${run().runId}`}
      variant="inline"
      defaultOpen={props.payload.defaultOpen ?? false}
      icon={
        <OrbitalIconSpinner active={isRunning()}>
          <Bot class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        </OrbitalIconSpinner>
      }
      title={
        <span
          class="ura-subagent-title-inline"
          data-subagent-pill="true"
          data-subagent-status={run().status}
        >
          <Show
            when={props.payload.onOpenSideChat}
            fallback={<span class="font-semibold text-fg-primary shrink-0">{roleLabel()}</span>}
          >
            {/* biome-ignore lint/a11y/useFocusableInteractive: Solid 2.0 uses lowercase tabindex */}
            {/* biome-ignore lint/a11y/useSemanticElements: opens the side chat in place, not a URL, so there is no href */}
            <span
              role="link"
              tabindex={0}
              class="font-semibold text-fg-primary shrink-0 ura-tool-row-file-link"
              onClick={openSideChat}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  openSideChat(e);
                }
              }}
            >
              {roleLabel()}
            </span>
          </Show>
          <span class="ura-subagent-pill-text">{previewText()}</span>
        </span>
      }
      statusBadge={
        <span class="ura-subagent-progress-meta" title={statusLabel()}>
          <Show when={elapsedLabel()}>
            {(elapsed) => (
              <span
                class="ura-subagent-step-counter font-code tabular-nums"
                data-subagent-timer="true"
              >
                {elapsed()}
              </span>
            )}
          </Show>
          <span class="ura-subagent-segs" aria-hidden="true">
            <For each={run().steps}>
              {(step) => <span class="ura-subagent-seg" data-step-status={step.status} />}
            </For>
          </span>
          <span class="ura-subagent-step-counter">
            {clampedStep()}/{totalSteps()}
          </span>
          {/* A stopped run says how it ended, so a cancelled 2/3 doesn't read as still in progress. */}
          <Show when={run().status === 'failed' || run().status === 'cancelled'}>
            <span class="ura-subagent-status-label" data-subagent-status={run().status}>
              {statusLabel()}
            </span>
          </Show>
        </span>
      }
    >
      <section
        class="ura-subagent-drawer"
        data-subagent-roadmap={run().runId}
        aria-label={t('subagents.card.roadmapAria', { name: roleLabel() })}
      >
        <ol class="ura-subagent-roadmap-list">
          <For each={run().steps}>
            {(step) => {
              const isCurrent = () =>
                step.index === run().currentStep &&
                (run().status === 'running' || run().status === 'pending');
              return (
                <li
                  class="ura-subagent-step-row"
                  data-step-index={String(step.index)}
                  data-step-status={step.status}
                  aria-current={isCurrent() ? 'step' : undefined}
                >
                  <Show
                    when={step.status === 'running'}
                    fallback={
                      <span class={stepDotClass(step.status)} aria-hidden="true">
                        <Show when={step.status === 'completed'}>
                          <Check class="stroke-icon w-3 h-3" />
                        </Show>
                        <Show when={step.status === 'failed'}>
                          <X class="stroke-icon w-3 h-3" />
                        </Show>
                        <Show when={step.status === 'pending' || step.status === 'skipped'}>
                          <Clock class="stroke-icon w-3 h-3" />
                        </Show>
                      </span>
                    }
                  >
                    <span class="ura-ctx-spinner ura-subagent-step-spinner" aria-hidden="true" />
                  </Show>
                  <div class="ura-subagent-step-body">
                    <div class="ura-subagent-step-head">
                      <span class="ura-subagent-step-counter">
                        {step.index}/{run().totalSteps}
                      </span>
                      <span class="ura-subagent-step-label">{step.label}</span>
                    </div>
                    <Show when={isCurrent() && run().activeToolActivity}>
                      {(activity) => (
                        <div class="ura-subagent-step-meta" data-subagent-activity="true">
                          {activity()}
                        </div>
                      )}
                    </Show>
                    <Show when={step.summary}>
                      {(summary) => <div class="ura-subagent-step-summary">{summary()}</div>}
                    </Show>
                  </div>
                </li>
              );
            }}
          </For>
        </ol>

        <Show when={run().returnEnvelope}>
          {(envelope) => (
            <div class="ura-subagent-envelope" data-subagent-envelope="true">
              <div class="ura-subagent-envelope-heading">{t('subagents.card.returnSummary')}</div>
              <p class="ura-subagent-envelope-body">{envelope()}</p>
            </div>
          )}
        </Show>
      </section>
    </CollapsibleCard>
  );
}

/** Registers `<SubagentCard />` under `'subagent-card'` on an `InlineBlockRegistry`. */
export function registerSubagentInlineBlock(registry: InlineBlockRegistry): () => void {
  return registry.register<SubagentCardPayload>({
    kind: 'subagent-card',
    label: 'Subagent Progress',
    component: SubagentCard,
  });
}

/** Ensures `'subagent-card'` is registered without overwriting custom/plugin registrations. */
export function ensureSubagentInlineBlock(registry: InlineBlockRegistry): void {
  if (!registry.has('subagent-card')) {
    registerSubagentInlineBlock(registry);
  }
}
