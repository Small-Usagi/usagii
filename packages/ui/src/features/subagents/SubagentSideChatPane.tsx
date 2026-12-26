import type { JSX } from '@solidjs/web';
import type {
  PendingApprovalItem,
  SubagentProfile,
  SubagentRunState,
  SubagentStep,
} from '@usagii/shared';
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import { MarkdownReplyBody } from '../../components/chat/timeline/MarkdownReplyBody';
import { Button } from '../../primitives/controls/Button';
import { Input } from '../../primitives/controls/Input';
import { SmartScrollArea } from '../../primitives/controls/SmartScrollArea';
import { Bot, BrainIcon, Lock, Plus, RotateCcw, ShieldAlert, Square } from '../../primitives/icon';
import { CollapsibleCard } from '../../primitives/inline-block';
import { OrbitalIconSpinner, ShimmerText } from '../../primitives/motion';
import { usePrimitiveTranslate } from '../../primitives/shared';
import {
  formatSubagentElapsed,
  formatSubagentModelLabel,
  inferSubagentStepToolKind,
  matchPendingApprovalForRun,
  renderSubagentRoleIcon,
  renderSubagentToolIcon,
  type SubagentDisplayStatus,
  type SubagentStepToolKind,
} from './SubagentInspectorCard';

export interface SubagentSideChatPaneProps {
  readonly runs: readonly SubagentRunState[];
  readonly activeRunId: string | null;
  readonly profiles?: readonly SubagentProfile[];
  readonly pendingApprovals?: readonly PendingApprovalItem[];
  readonly onSelectRun: (runId: string) => void;
  readonly onRespondApproval?: (requestId: string, decision: 'allow_once' | 'reject_once') => void;
  readonly onAbort?: (run: SubagentRunState) => void;
  readonly onRetry?: (run: SubagentRunState) => void;
  /** Optional handler to dispatch a new subagent run directly from the pane UI. */
  readonly onStartSubagent?: (profileId: string, task: string) => Promise<void> | void;
}

/**
 * @feature SubagentSideChatPane
 * @invariants
 * - Domain view mounted strictly inside `rightPaneRegistry` (`'subagent-chat'`) hosted by `<RightSplitHost />` + `<PaneTabBar />`; owns zero split, tab, or resize chrome.
 * - Displays live worker status, clean model subtitle, zero-shift proportional step bar, full step-by-step roadmap, bounded return envelope, synchronized approval gate (`Decline`/`Allow`), and Stop/Retry. View-only: a subagent runs on its own brief and returns one bounded envelope, so where a composer would sit a bottom bar says why the run takes no messages and holds Stop/Retry on its right; a waiting permission sits just above that bar.
 * - Optional `onStartSubagent` exposes a compact role + brief launcher in the empty state (and via an explicit header toggle) so users can start a worker via UI buttons without turning active runs into a message box.
 * - The feed reads oldest at the top to newest at the bottom: steps in index order, the live step, then the return envelope.
 * - Composes strictly from `<SmartScrollArea />`, `<Button />`, `<Input />`, and `<Icon />` primitives with zero raw interactive tags or hardcoded literals.
 * - Live `subagent.update` frames patch the mounted pane in place (non-keyed `<Show>`, `<For keyed={false}>` step lists), so scroll position survives updates.
 * - `activeRunId` set but absent from `runs` renders the empty state (never a different run); with no selection the latest run shows.
 * - The run switcher is a `<fieldset>` (implicit `role="group"`) of `aria-pressed` toggle buttons labelled by the Subagents heading.
 * @consumers `AppShell.tsx` (`shellRightPaneRegistry` `'subagent-chat'`), `packages/ui/test/subagent-inspector-card.test.tsx`
 */
export function SubagentSideChatPane(props: SubagentSideChatPaneProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [nowMs, setNowMs] = createSignal(Date.now());
  const [stepsOverride, setStepsOverride] = createSignal<
    { readonly runId: string; readonly open: boolean } | undefined
  >(undefined);
  const [launcherOpen, setLauncherOpen] = createSignal(false);
  const [selectedProfileId, setSelectedProfileId] = createSignal<string>('');
  const [launchTask, setLaunchTask] = createSignal('');
  const [launching, setLaunching] = createSignal(false);

  const enabledProfiles = createMemo<readonly SubagentProfile[]>(() =>
    (props.profiles ?? []).filter((p) => p.enabled !== false),
  );
  const effectiveProfileId = createMemo<string>(() => {
    const chosen = selectedProfileId();
    const list = enabledProfiles();
    if (chosen && list.some((p) => p.id === chosen)) return chosen;
    return list[0]?.id ?? '';
  });
  const canLaunch = (): boolean =>
    Boolean(
      props.onStartSubagent &&
        !launching() &&
        effectiveProfileId() &&
        launchTask().trim().length > 0,
    );
  const submitLaunch = async (): Promise<void> => {
    if (!canLaunch() || !props.onStartSubagent) return;
    const profileId = effectiveProfileId();
    const task = launchTask().trim();
    setLaunching(true);
    try {
      await props.onStartSubagent(profileId, task);
      setLaunchTask('');
      setLauncherOpen(false);
    } finally {
      setLaunching(false);
    }
  };

  const renderLauncher = (): JSX.Element => (
    <div class="flex flex-col gap-2 w-full max-w-sm" data-subagent-launcher="true">
      <fieldset class="ura-sa-sidechat-switcher" aria-label={t('chat.inspector.subagentsHeading')}>
        <For keyed={false} each={enabledProfiles()}>
          {(profile) => {
            const active = () => profile().id === effectiveProfileId();
            return (
              <Button
                variant={active() ? 'secondary' : 'ghost'}
                size="xs"
                ariaPressed={active()}
                onClick={() => setSelectedProfileId(profile().id)}
              >
                {profile().name}
              </Button>
            );
          }}
        </For>
      </fieldset>
      <div class="flex items-center gap-2">
        <div class="flex-1 min-w-0">
          <Input
            label={t('subagents.sideChat.heading')}
            hideLabel
            value={launchTask()}
            placeholder={t('subagents.sideChat.briefPlaceholder')}
            onInput={setLaunchTask}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.isComposing) {
                event.preventDefault();
                void submitLaunch();
              }
            }}
          />
        </div>
        <Button
          variant="primary"
          size="sm"
          disabled={!canLaunch()}
          onClick={() => void submitLaunch()}
        >
          {t('sideChat.send')}
        </Button>
      </div>
    </div>
  );

  const activeRun = createMemo((): SubagentRunState | undefined => {
    if (props.runs.length === 0) return undefined;
    // An explicit selection that is not in this thread shows the empty state, never another run.
    if (props.activeRunId) return props.runs.find((r) => r.runId === props.activeRunId);
    return props.runs[props.runs.length - 1];
  });

  const activeProfile = createMemo((): SubagentProfile | undefined => {
    const run = activeRun();
    if (!run || !props.profiles) return undefined;
    return props.profiles.find((p) => p.id === run.profileId);
  });

  const pendingApproval = createMemo((): PendingApprovalItem | undefined => {
    const run = activeRun();
    if (!run) return undefined;
    return matchPendingApprovalForRun(run, props.pendingApprovals);
  });

  const isRunning = (): boolean => {
    const status = activeRun()?.status;
    return status === 'running' || status === 'pending';
  };

  createEffect(
    () => isRunning(),
    (running) => {
      if (!running) return;
      const id = setInterval(() => setNowMs(Date.now()), 1000);
      return () => clearInterval(id);
    },
  );

  const displayStatus = createMemo((): SubagentDisplayStatus => {
    if (pendingApproval()) return 'needs_you';
    const status = activeRun()?.status;
    if (status === 'completed') return 'completed';
    if (status === 'failed') return 'failed';
    if (status === 'cancelled') return 'cancelled';
    return 'running';
  });

  const statusLabel = createMemo((): string => {
    switch (displayStatus()) {
      case 'needs_you':
        return t('subagents.status.needsYou');
      case 'completed':
        return t('subagents.status.done');
      case 'failed':
        return t('subagents.status.failed');
      case 'cancelled':
        return t('subagents.status.stopped');
      default:
        return t('subagents.status.running');
    }
  });

  const segmentVisualState = (
    run: SubagentRunState,
    step: SubagentStep,
  ): 'completed' | 'running' | 'needs_you' | 'failed' | 'pending' => {
    if (step.status === 'completed') return 'completed';
    if (step.status === 'failed') return 'failed';
    if (pendingApproval() && (step.status === 'running' || step.index === run.currentStep)) {
      return 'needs_you';
    }
    if (step.status === 'running') return 'running';
    return 'pending';
  };

  return (
    <section
      class="ura-sa-sidechat"
      data-subagent-sidechat="true"
      aria-label={t('subagents.sideChat.heading')}
    >
      {/* Non-keyed: live updates patch the pane in place (scroll position and input focus survive). */}
      <Show
        when={activeRun()}
        fallback={
          <div class="ura-sa-sidechat-empty">
            <Bot class="stroke-icon w-5 h-5 text-fg-muted" aria-hidden="true" />
            <p class="ura-sa-sidechat-empty-text">{t('subagents.sideChat.empty')}</p>
            <Show when={props.onStartSubagent && enabledProfiles().length > 0}>
              {renderLauncher()}
            </Show>
          </div>
        }
      >
        {(run) => {
          const roleName = () => run().profileName ?? activeProfile()?.name ?? run().profileId;
          const modelLabel = () =>
            formatSubagentModelLabel(
              undefined,
              activeProfile(),
              t('subagents.settings.harness.inherit'),
            );
          const totalSteps = () => Math.max(1, run().totalSteps || run().steps.length);
          const elapsed = () => formatSubagentElapsed(run().startedAt, run().finishedAt, nowMs());
          const liveLabel = () => {
            const activity = run().activeToolActivity?.trim();
            if (activity) return activity;
            const step =
              run().steps.find((candidate) => candidate.status === 'running') ??
              run().steps.find((candidate) => candidate.index === run().currentStep);
            return step?.label ?? t('subagents.status.running');
          };
          // Main-chat grammar: the step group opens while the run is live and auto-collapses once
          // it settles, unless the person toggled it.
          const stepsOpen = (): boolean => {
            const override = stepsOverride();
            return override && override.runId === run().runId ? override.open : isRunning();
          };
          // Oldest step at the top, newest at the bottom, like the main chat.
          const orderedSteps = (): readonly SubagentStep[] =>
            [...run().steps].sort((a, b) => a.index - b.index);
          const stepKinds = (): readonly SubagentStepToolKind[] => {
            const seen: SubagentStepToolKind[] = [];
            for (const step of run().steps) {
              const kind = inferSubagentStepToolKind(step.label, undefined, step.status);
              if (!seen.includes(kind)) seen.push(kind);
            }
            return seen.slice(0, 3);
          };
          const stepsTitle = (): string => {
            const total = totalSteps();
            const completed = run().steps.filter((step) => step.status === 'completed').length;
            const index = Math.min(total, Math.max(1, run().currentStep || completed || 1));
            return t('subagents.inspector.stepOf', { index, total });
          };

          return (
            <>
              <Show when={props.runs.length > 1}>
                {/* <fieldset> = implicit role="group": a labelled set of aria-pressed toggles. */}
                <fieldset
                  class="ura-sa-sidechat-switcher"
                  aria-label={t('chat.inspector.subagentsHeading')}
                >
                  <For keyed={false} each={props.runs}>
                    {(candidate) => {
                      const selected = () => candidate().runId === run().runId;
                      return (
                        <Button
                          variant={selected() ? 'secondary' : 'ghost'}
                          size="xs"
                          ariaPressed={selected()}
                          onClick={() => props.onSelectRun(candidate().runId)}
                        >
                          {candidate().profileName ?? candidate().profileId}
                        </Button>
                      );
                    }}
                  </For>
                </fieldset>
              </Show>

              <header class="ura-sa-sidechat-header">
                <div class="ura-sa-ident">
                  <span class="ura-sa-vendor-box">
                    {renderSubagentRoleIcon(run().roleKind ?? activeProfile()?.roleKind)}
                  </span>
                  <div class="ura-sa-name-col">
                    <span class="ura-sa-role">{roleName()}</span>
                    <Show when={modelLabel().length > 0}>
                      <span class="ura-sa-subline">{modelLabel()}</span>
                    </Show>
                  </div>
                </div>

                <div class="ura-sa-top-right">
                  <span class="ura-sa-badge" data-status={displayStatus()}>
                    <span class="ura-sa-badge-dot" aria-hidden="true" />
                    <span>{statusLabel()}</span>
                  </span>
                  <span class="ura-sa-well-time">{elapsed()}</span>
                  <Show when={props.onStartSubagent && enabledProfiles().length > 0}>
                    <Button
                      variant="ghost"
                      size="xs"
                      iconOnly
                      ariaPressed={launcherOpen()}
                      ariaLabel={t('subagents.sideChat.heading')}
                      title={t('subagents.sideChat.heading')}
                      onClick={() => setLauncherOpen((prev) => !prev)}
                    >
                      <Plus class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />
                    </Button>
                  </Show>
                </div>
              </header>

              <Show when={launcherOpen() && props.onStartSubagent && enabledProfiles().length > 0}>
                <div class="px-3 py-2 border-b border-solid border-border-subtle">
                  {renderLauncher()}
                </div>
              </Show>

              <div class="ura-sa-sidechat-progress">
                <div class="ura-sa-seg-track">
                  <For keyed={false} each={orderedSteps()}>
                    {(step) => {
                      const state = () => segmentVisualState(run(), step());
                      return (
                        <div
                          class="ura-sa-seg-hit"
                          data-state={state()}
                          data-finished={run().status === 'completed' ? 'true' : undefined}
                          data-interactive="false"
                        >
                          <span class="ura-sa-seg-bar">
                            <Show when={state() === 'running' || state() === 'needs_you'}>
                              <span class="ura-sa-seg-fill" />
                            </Show>
                          </span>
                        </div>
                      );
                    }}
                  </For>
                </div>
              </div>

              <SmartScrollArea
                class="flex-1 min-h-0"
                viewportClass="h-full overflow-y-auto overflow-x-hidden"
                watch={() =>
                  `${run().runId}:${run().currentStep}:${run().status}:${run().steps.length}`
                }
              >
                <div class="ura-sidechat-feed">
                  <div class="ura-sidechat-log">
                    <article class="ura-sidechat-turn">
                      <div class="ura-chat-assistant">
                        <CollapsibleCard
                          variant="inline"
                          open={stepsOpen()}
                          onOpenChange={(open) => setStepsOverride({ runId: run().runId, open })}
                          title={stepsTitle()}
                          icon={
                            <span class="ura-tool-icon-stack" aria-hidden="true">
                              <For keyed={false} each={stepKinds()}>
                                {(kind) => (
                                  <span class="ura-tool-icon-badge">
                                    {renderSubagentToolIcon(kind())}
                                  </span>
                                )}
                              </For>
                            </span>
                          }
                        >
                          <ol
                            class="ura-tool-group-list ura-sidechat-tools"
                            aria-label={t('subagents.card.roadmapAria', { name: roleName() })}
                          >
                            <For keyed={false} each={orderedSteps()}>
                              {(step) => {
                                const kind = () =>
                                  inferSubagentStepToolKind(step().label, undefined, step().status);
                                const isStepCurrent = () =>
                                  step().status === 'running' ||
                                  (step().index === run().currentStep && isRunning());
                                return (
                                  <li
                                    class="ura-tool-row"
                                    data-step-index={String(step().index)}
                                    data-step-status={step().status}
                                  >
                                    <div class="ura-tool-row-btn" data-expandable="false">
                                      <span class="ura-tool-row-left">
                                        <span class="ura-sa-step-ic">
                                          {renderSubagentToolIcon(kind(), step().status)}
                                        </span>
                                        <span class="ura-tool-row-title">{step().label}</span>
                                      </span>
                                      <span class="ura-sa-step-dur">
                                        {`${step().index}/${totalSteps()}`}
                                      </span>
                                    </div>
                                    <Show
                                      when={isStepCurrent() && run().activeToolActivity?.trim()}
                                    >
                                      {(activity) => (
                                        <div class="ura-sa-sc-event-target font-ui tabular-nums">
                                          {activity()}
                                        </div>
                                      )}
                                    </Show>
                                    <Show when={step().summary?.trim()}>
                                      {(summary) => (
                                        <p class="ura-sa-sc-event-summary">{summary()}</p>
                                      )}
                                    </Show>
                                  </li>
                                );
                              }}
                            </For>
                          </ol>
                        </CollapsibleCard>

                        <Show when={isRunning()}>
                          <div class="ura-thinking" data-live="true" data-expanded="false">
                            <div class="ura-thinking-header">
                              <OrbitalIconSpinner active={true}>
                                <BrainIcon
                                  class="stroke-icon size-3.5 shrink-0"
                                  aria-hidden="true"
                                />
                              </OrbitalIconSpinner>
                              <span class="ura-thinking-label">
                                <ShimmerText active={true}>{liveLabel()}</ShimmerText>
                              </span>
                            </div>
                          </div>
                        </Show>

                        <Show when={run().returnEnvelope?.trim()}>
                          {(envelope) => (
                            <div
                              class="ura-sidechat-envelope"
                              data-subagent-sidechat-envelope="true"
                            >
                              <span class="ura-sidechat-quote-head">
                                {t('subagents.card.returnSummary')}
                              </span>
                              <MarkdownReplyBody turnId={run().runId} text={envelope()} />
                            </div>
                          )}
                        </Show>
                      </div>
                    </article>
                  </div>
                </div>
              </SmartScrollArea>

              <div class="ura-sa-sidechat-footer">
                <Show when={pendingApproval()} keyed>
                  {(approval) => (
                    <div
                      class="ura-sa-sc-approval"
                      data-subagent-sidechat-approval={approval.requestId}
                    >
                      <div class="ura-sa-sc-approval-head">
                        <ShieldAlert class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
                        <div class="ura-sa-sc-approval-copy">
                          <span class="ura-sa-sc-approval-title">{approval.title}</span>
                          <Show when={approval.toolKey}>
                            <span class="ura-sa-sc-approval-key font-code">{approval.toolKey}</span>
                          </Show>
                        </div>
                      </div>
                      <div class="ura-sa-gate-split">
                        <Button
                          variant="destructive"
                          size="sm"
                          class="w-full"
                          onClick={() =>
                            props.onRespondApproval?.(approval.requestId, 'reject_once')
                          }
                        >
                          {t('subagents.inspector.decline')}
                        </Button>
                        <Button
                          variant="primary"
                          size="sm"
                          class="w-full"
                          onClick={() =>
                            props.onRespondApproval?.(approval.requestId, 'allow_once')
                          }
                        >
                          {t('subagents.inspector.allow')}
                        </Button>
                      </div>
                    </div>
                  )}
                </Show>
                <div class="ura-sa-sidechat-readonly" data-subagent-sidechat-readonly="true">
                  <Lock class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <p class="ura-sa-sidechat-readonly-copy">{t('subagents.sideChat.readOnly')}</p>
                  <div class="ura-sa-sidechat-readonly-actions">
                    <Show when={isRunning() && props.onAbort}>
                      {(abort) => (
                        <Button
                          variant="secondary"
                          size="sm"
                          leadingIcon={
                            <Square class="stroke-icon w-2.5 h-2.5" aria-hidden="true" />
                          }
                          onClick={() => abort()(run())}
                        >
                          {t('subagents.inspector.stop')}
                        </Button>
                      )}
                    </Show>
                    <Show
                      when={
                        (run().status === 'failed' || run().status === 'cancelled') && props.onRetry
                      }
                    >
                      {(retry) => (
                        <Button
                          variant="secondary"
                          size="sm"
                          leadingIcon={<RotateCcw class="stroke-icon w-3 h-3" aria-hidden="true" />}
                          onClick={() => retry()(run())}
                        >
                          {t('subagents.inspector.retry')}
                        </Button>
                      )}
                    </Show>
                  </div>
                </div>
              </div>
            </>
          );
        }}
      </Show>
    </section>
  );
}
