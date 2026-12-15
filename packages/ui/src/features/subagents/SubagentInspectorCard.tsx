import type { JSX } from '@solidjs/web';
import {
  isSubagentInheritHarnessId,
  type PendingApprovalItem,
  type SubagentProfile,
  type SubagentRoleKind,
  type SubagentRunState,
  type SubagentStep,
  type SubagentStepStatus,
} from '@usagii/shared';
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  onCleanup,
  Show,
} from 'solid-js';
import { Button } from '../../components/primitives';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import { HarnessLogo } from '../../lib/HarnessLogo';
import { getHarnessIconSpec } from '../../lib/harness-icon-catalog';
import { ActionRow } from '../../primitives/controls/ActionRow';
import { IconButton } from '../../primitives/controls/IconButton';
import {
  Bot,
  Check,
  Code,
  Compass,
  FileText,
  FlaskConical,
  GitBranch,
  Menu01,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  X,
} from '../../primitives/icon';
import { canAnimate, isReducedMotion, motionAnimate, stopMotion } from '../../primitives/motion';
import { GlassPopover } from '../../primitives/overlay/GlassPopover';

const EASE_EXPO = [0.16, 1, 0.3, 1] as const;
const EASE_POP = [0.34, 1.24, 0.64, 1] as const;
/** Assumed step length before the card has timed any step of its own. */
const DEFAULT_STEP_SEC = 12;
/** Caps one long step so it can't squeeze the rest of the bar to slivers. */
const MAX_SEGMENT_WEIGHT = 4;
/** Smallest share a finished step gets, so a quick step stays visible. */
const MIN_SEGMENT_WEIGHT = 0.75;
/** Smallest share the active step starts from; it then grows with its own clock. */
const MIN_ACTIVE_SEGMENT_WEIGHT = 0.25;
/** A new active segment grows in from nothing over this long, instead of appearing at its full share. */
const SEGMENT_ENTRY_SEC = 0.55;

/** Ease-out cubic for 0..1: fast at first, settling gently. */
function easeOutCubic(x: number): number {
  const t = Math.min(1, Math.max(0, x));
  return 1 - (1 - t) ** 3;
}

/** Compact collapsed tile shows up to 4 tool-chip slots (3 icons + `+N` overflow pill when >4). */
export const MAX_COMPACT_CHIPS = 4;

export type SubagentDisplayStatus = 'running' | 'needs_you' | 'completed' | 'failed' | 'cancelled';

export type SubagentStepToolKind = 'search' | 'file' | 'terminal' | 'git' | 'shield' | 'check';

const KNOWN_MODEL_LABELS: Readonly<Record<string, string>> = {
  'gemini-2.5-flash': 'Gemini 2.5 Flash',
  'gemini-2.5-pro': 'Gemini 2.5 Pro',
  'claude-sonnet-4-5': 'Sonnet 4.5',
  'claude-opus-4-5': 'Opus 4.5',
  'claude-haiku-4-5': 'Haiku 4.5',
  'gpt-5-mini': 'GPT-5 Mini',
  'gpt-5': 'GPT-5',
  'o4-mini': 'o4-mini',
};

/**
 * Formats a clean, jargon-free model subtitle for Inspector subagent cards (e.g.
 * `google/gemini-2.5-flash` -> `Gemini 2.5 Flash`, `claude-sonnet-4-5` -> `Sonnet 4.5`).
 * Never exposes internal `in-process` or `sub-01` identifiers. An `'inherit'` profile (legacy
 * `'direct-api'`) runs on the parent chat's harness with that harness's own model, so without an
 * explicit `modelId` it shows `inheritLabel` ("Inherit current") instead of its unused profile model.
 */
export function formatSubagentModelLabel(
  modelId?: string,
  profile?: SubagentProfile,
  inheritLabel = '',
): string {
  if (modelId === undefined && profile && isSubagentInheritHarnessId(profile.harnessId)) {
    return inheritLabel;
  }
  const raw = (modelId ?? profile?.modelId ?? '').trim();
  if (!raw) return '';
  const stripped = raw.includes('/') ? (raw.split('/').pop() ?? raw) : raw;
  const known = KNOWN_MODEL_LABELS[stripped.toLowerCase()];
  if (known) return known;
  return stripped
    .replace(/^claude-/i, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

/** Formats how long a step took or has run: `2.6s`, `14s`, `1m 04s`. */
export function formatSubagentStepDuration(sec: number): string {
  if (sec < 10) return `${(Math.floor(sec * 10) / 10).toFixed(1)}s`;
  if (sec < 60) return `${Math.floor(sec)}s`;
  const whole = Math.floor(sec);
  const secs = whole % 60;
  return `${Math.floor(whole / 60)}m ${secs < 10 ? `0${secs}` : String(secs)}s`;
}

/** Formats elapsed seconds as `m:ss` (e.g. `0:04`, `1:18`). */
export function formatSubagentElapsed(
  startedAt?: number,
  finishedAt?: number,
  nowMs: number = Date.now(),
): string {
  if (!startedAt) return '0:00';
  const end = finishedAt && finishedAt >= startedAt ? finishedAt : nowMs;
  const totalSec = Math.max(0, Math.floor((end - startedAt) / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs < 10 ? `0${secs}` : String(secs)}`;
}

/** Infers the semantic tool-call icon kind for a subagent step or live tool activity. */
export function inferSubagentStepToolKind(
  label: string,
  activity?: string,
  status?: SubagentStepStatus,
): SubagentStepToolKind {
  const text = `${label} ${activity ?? ''}`.toLowerCase();
  if (
    text.includes('search') ||
    text.includes('grep') ||
    text.includes('find') ||
    text.includes('scan') ||
    text.includes('explor') ||
    text.includes('map')
  ) {
    return 'search';
  }
  if (
    text.includes('test') ||
    text.includes('run ') ||
    text.includes('bash') ||
    text.includes('shell') ||
    text.includes('cmd') ||
    text.includes('build') ||
    text.includes('verify')
  ) {
    return 'terminal';
  }
  if (
    text.includes('git') ||
    text.includes('worktree') ||
    text.includes('branch') ||
    text.includes('diff') ||
    text.includes('merge') ||
    text.includes('commit')
  ) {
    return 'git';
  }
  if (
    text.includes('approv') ||
    text.includes('perm') ||
    text.includes('guard') ||
    text.includes('review') ||
    text.includes('audit')
  ) {
    return 'shield';
  }
  if (status === 'completed' && (text.includes('return') || text.includes('summar'))) {
    return 'check';
  }
  return 'file';
}

/**
 * Matches a parent-thread pending approval item belonging to a specific subagent run
 * (`SubagentApprovalScope` stamps `requestId: "apr-sub-<runId>-…"`, `toolCallId: "subagent:<runId>:…"`,
 * or spawn-gate `toolKey: "subagent.spawn:<profileId>"`).
 */
export function matchPendingApprovalForRun(
  run: SubagentRunState,
  pendingApprovals?: readonly PendingApprovalItem[],
): PendingApprovalItem | undefined {
  if (!pendingApprovals || pendingApprovals.length === 0) return undefined;
  const reqPrefix = `apr-sub-${run.runId}-`;
  const toolCallPrefix = `subagent:${run.runId}:`;
  const exact = pendingApprovals.find(
    (item) => item.requestId.startsWith(reqPrefix) || item.toolCallId.startsWith(toolCallPrefix),
  );
  if (exact) return exact;
  if (run.status === 'pending') {
    const spawnKey = `subagent.spawn:${run.profileId}`;
    return pendingApprovals.find((item) => item.toolKey === spawnKey);
  }
  return undefined;
}

export function renderSubagentRoleIcon(roleKind?: SubagentRoleKind, compact = false): JSX.Element {
  const cls = compact ? 'stroke-icon w-3 h-3 shrink-0' : 'stroke-icon w-3.5 h-3.5 shrink-0';
  switch (roleKind) {
    case 'explore':
      return <Compass class={cls} aria-hidden="true" />;
    case 'implement':
      return <Code class={cls} aria-hidden="true" />;
    case 'review':
      return <ShieldCheck class={cls} aria-hidden="true" />;
    case 'verify':
      return <FlaskConical class={cls} aria-hidden="true" />;
    default:
      return <Bot class={cls} aria-hidden="true" />;
  }
}

export function renderSubagentToolIcon(
  kind: SubagentStepToolKind,
  status?: SubagentStepStatus,
): JSX.Element {
  const cls = 'stroke-icon w-3 h-3 shrink-0';
  if (status === 'failed') {
    return <X class={cls} aria-hidden="true" />;
  }
  switch (kind) {
    case 'search':
      return <Search class={cls} aria-hidden="true" />;
    case 'terminal':
      return <Terminal class={cls} aria-hidden="true" />;
    case 'git':
      return <GitBranch class={cls} aria-hidden="true" />;
    case 'shield':
      return <ShieldCheck class={cls} aria-hidden="true" />;
    case 'check':
      return <Check class={cls} aria-hidden="true" />;
    default:
      return <FileText class={cls} aria-hidden="true" />;
  }
}

export interface SubagentInspectorCardProps {
  readonly run: SubagentRunState;
  readonly profile?: SubagentProfile;
  readonly modelLabel?: string;
  readonly pendingApproval?: PendingApprovalItem;
  readonly sideChatActive?: boolean;
  readonly defaultCollapsed?: boolean;
  readonly onOpenSideChat: (runId: string) => void;
  readonly onRespondApproval?: (requestId: string, decision: 'allow_once' | 'reject_once') => void;
  readonly onAbort?: (run: SubagentRunState) => void;
  readonly onRetry?: (run: SubagentRunState) => void;
}

/**
 * What the hover tooltip describes. Steps are referenced by `SubagentStep.index` (never by object)
 * so the tooltip re-reads the live step from `props.run` on every `subagent.update`.
 */
type PopoverTarget =
  | { readonly kind: 'step'; readonly stepIndex: number; readonly anchor: HTMLElement }
  | { readonly kind: 'overflow'; readonly anchor: HTMLElement };

/**
 * @primitive SubagentInspectorCard
 * @invariants
 * - Renders inside the 320px Inspector `.ura-ctx-card` `Subagents` container (expanded worker card + collapsible compact tile) matching the local-only (untracked) `docs/design/mocks/subagent-card-mockup.html`.
 * - Header displays role icon, profile name, clean model subtitle only (never `in-process` / `sub-01`), status pill and `Menu01` side-chat button. There is no separate collapse button: the whole header closes the card, and the whole collapsed row opens it.
 * - Proportional `5px` segmented progress bar has zero layout/height shift on hover; hovering a segment, step row, or compact `+N` overflow chip blooms a left-anchored `<GlassPopover role="tooltip" placement="left" />` linked through the anchor's `aria-describedby`; moving between anchors while it is open glides the tooltip there (`glide`).
 * - The tooltip stores the step's `index` (never the object) and re-reads it from `props.run`; steps render through `<For keyed={false}>` so live `subagent.update` frames patch the DOM in place. Every collapse/expand closes the tooltip and cancels its close timer.
 * - The bar shows only steps that have started: one segment per finished step, sized by how long it took, plus the active step, which grows with its own clock. Steps that haven't started get no segment, so a new run starts as one full-width bar that splits as steps finish.
 * - Collapsed compact tile caps tool-call chips at `MAX_COMPACT_CHIPS = 4` (`[ic][ic][ic][+N]` with right-aligned `+N` pill matching chip height).
 * - Composes strictly from `<Button />`, `<IconButton />`, `<GlassPopover />`, and `<Icon />` primitives with zero raw interactive tags or hardcoded literals.
 * @consumers `SubagentsListCard.tsx`, `SubagentSideChatPane.tsx`, kit page (`dev/kit/docs/motionAndBlocks.tsx`), `packages/ui/test/subagent-inspector-card.test.tsx`
 */
export function SubagentInspectorCard(props: SubagentInspectorCardProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [collapsed, setCollapsedState] = createSignal(Boolean(props.defaultCollapsed));
  const [nowMs, setNowMs] = createSignal(Date.now());
  const [popoverTarget, setPopoverTarget] = createSignal<PopoverTarget | null>(null);
  const [displayedTarget, setDisplayedTarget] = createSignal<PopoverTarget | null>(null);
  const tooltipId = `ura-sa-tooltip-${createUniqueId()}`;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;

  createEffect(
    () => popoverTarget(),
    (target) => {
      if (target) setDisplayedTarget(target);
    },
  );

  const isRunning = (): boolean => props.run.status === 'running' || props.run.status === 'pending';

  createEffect(
    () => isRunning(),
    (running) => {
      if (!running) return;
      const id = setInterval(() => setNowMs(Date.now()), 1000);
      return () => clearInterval(id);
    },
  );

  onCleanup(() => {
    if (closeTimer !== undefined) clearTimeout(closeTimer);
  });

  const cancelPopoverClose = (): void => {
    if (closeTimer !== undefined) {
      clearTimeout(closeTimer);
      closeTimer = undefined;
    }
  };

  const schedulePopoverClose = (): void => {
    cancelPopoverClose();
    closeTimer = setTimeout(() => {
      setPopoverTarget(null);
      closeTimer = undefined;
    }, 110);
  };

  const closePopoverNow = (): void => {
    cancelPopoverClose();
    setPopoverTarget(null);
  };

  /** Every collapse/expand swaps the DOM the tooltip is anchored to, so it always closes first. */
  const setCollapsed = (next: boolean): void => {
    closePopoverNow();
    setCollapsedState(next);
  };

  const openStepPopover = (stepIndex: number, anchor: HTMLElement): void => {
    cancelPopoverClose();
    setPopoverTarget({ kind: 'step', stepIndex, anchor });
  };

  const openOverflowPopover = (anchor: HTMLElement): void => {
    cancelPopoverClose();
    setPopoverTarget({ kind: 'overflow', anchor });
  };

  const popoverStep = createMemo((): SubagentStep | undefined => {
    const target = displayedTarget();
    if (target?.kind !== 'step') return undefined;
    return props.run.steps.find((step) => step.index === target.stepIndex);
  });

  /** `aria-describedby` for an anchor: the tooltip id while it describes that anchor. */
  const describedBy = (anchor: HTMLElement | undefined): string | undefined =>
    anchor !== undefined && popoverTarget()?.anchor === anchor ? tooltipId : undefined;

  const displayStatus = createMemo((): SubagentDisplayStatus => {
    if (props.pendingApproval) return 'needs_you';
    switch (props.run.status) {
      case 'completed':
        return 'completed';
      case 'failed':
        return 'failed';
      case 'cancelled':
        return 'cancelled';
      default:
        return 'running';
    }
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

  /** The harness's own mark (Claude, Gemini, …) when the profile names one that has a logo; else the role icon shows. */
  const harnessMarkId = (): string | undefined => {
    const id = props.profile?.harnessId;
    if (!id || isSubagentInheritHarnessId(id)) return undefined;
    return getHarnessIconSpec(id).assetPath ? id : undefined;
  };
  const renderIdentityMark = (compact: boolean): JSX.Element => (
    <Show
      when={harnessMarkId()}
      fallback={renderSubagentRoleIcon(props.run.roleKind ?? props.profile?.roleKind, compact)}
    >
      {(id) => <HarnessLogo harnessId={id()} compact />}
    </Show>
  );

  /**
   * While a permission waits: Esc declines only with focus on the Allow/Decline controls (Esc
   * elsewhere in the card, such as closing a popover, leaves the request pending), and Enter allows
   * with focus on the card itself or on text that is not a control.
   */
  const onGateKeyDown = (event: KeyboardEvent): void => {
    const approval = props.pendingApproval;
    if (!approval || event.defaultPrevented || event.isComposing) return;
    const target = event.target as HTMLElement | null;
    if (event.key === 'Escape') {
      if (!target?.closest('[data-subagent-approval-gate]')) return;
      event.preventDefault();
      props.onRespondApproval?.(approval.requestId, 'reject_once');
      return;
    }
    if (event.key === 'Enter' && !target?.closest('button, a, input, textarea, select')) {
      event.preventDefault();
      props.onRespondApproval?.(approval.requestId, 'allow_once');
    }
  };

  const roleName = (): string =>
    props.run.profileName ?? props.profile?.name ?? props.run.profileId;

  const modelSubtitle = createMemo((): string => {
    if (props.modelLabel !== undefined) return props.modelLabel;
    return formatSubagentModelLabel(
      undefined,
      props.profile,
      t('subagents.settings.harness.inherit'),
    );
  });

  const elapsedLabel = createMemo((): string =>
    formatSubagentElapsed(props.run.startedAt, props.run.finishedAt, nowMs()),
  );

  const totalSteps = (): number => Math.max(1, props.run.totalSteps || props.run.steps.length);

  const completedStepsCount = createMemo(
    () => props.run.steps.filter((step) => step.status === 'completed').length,
  );

  const progressFraction = createMemo((): string => {
    const total = totalSteps();
    if (props.run.status === 'completed') return `${total}/${total}`;
    const done = completedStepsCount();
    const current = Math.max(done, Math.min(total, props.run.currentStep));
    return `${current}/${total}`;
  });

  const activeStep = createMemo((): SubagentStep | undefined => {
    const runningStep = props.run.steps.find((s) => s.status === 'running');
    if (runningStep) return runningStep;
    const byIdx = props.run.steps.find((s) => s.index === props.run.currentStep);
    if (byIdx) return byIdx;
    return props.run.steps[props.run.steps.length - 1];
  });

  const activeWellText = createMemo((): string => {
    const approval = props.pendingApproval;
    if (approval) {
      return approval.title || approval.toolKey;
    }
    if (props.run.status === 'completed') {
      const doneSummary = activeStep()?.summary?.trim() || props.run.returnEnvelope?.trim();
      return doneSummary || t('subagents.status.done');
    }
    if (props.run.status === 'failed' || props.run.status === 'cancelled') {
      return (
        props.run.returnEnvelope?.trim() ||
        activeStep()?.summary?.trim() ||
        (props.run.status === 'cancelled'
          ? t('subagents.status.stopped')
          : t('subagents.status.failed'))
      );
    }
    const activity = props.run.activeToolActivity?.trim();
    if (activity) return activity;
    return activeStep()?.label ?? roleName();
  });

  /**
   * The live tool activity ("read chat-session.ts") split into its tool word and target, so the
   * current-step box can show the tool word capitalised and bold like the chat's tool call rows.
   * Only plain tool activity is split: approvals, summaries and step labels show as they are.
   */
  const activeWellParts = createMemo((): { verb: string; rest: string } | undefined => {
    if (props.pendingApproval) return undefined;
    if (props.run.status !== 'running') return undefined;
    const activity = props.run.activeToolActivity?.trim();
    if (!activity) return undefined;
    const match = /^([A-Za-z][\w-]*)(?:\s+(.+))?$/s.exec(activity);
    if (!match?.[1]) return undefined;
    const word = match[1];
    return { verb: word.charAt(0).toUpperCase() + word.slice(1), rest: match[2]?.trim() ?? '' };
  });

  const recentFinishedSteps = createMemo((): readonly SubagentStep[] =>
    props.run.steps
      .filter((step) => step.status === 'completed' || step.status === 'failed')
      .slice(-3)
      .reverse(),
  );

  const compactChips = createMemo(() => {
    const steps = props.run.steps;
    if (steps.length <= MAX_COMPACT_CHIPS) {
      return { visible: steps, folded: [] as readonly SubagentStep[] };
    }
    const visibleCount = MAX_COMPACT_CHIPS - 1;
    return {
      visible: steps.slice(0, visibleCount),
      folded: steps.slice(visibleCount),
    };
  });

  const segmentVisualState = (
    step: SubagentStep,
  ): 'completed' | 'running' | 'needs_you' | 'failed' | 'pending' => {
    if (step.status === 'completed') return 'completed';
    if (step.status === 'failed') return 'failed';
    if (
      props.pendingApproval &&
      (step.status === 'running' || step.index === props.run.currentStep)
    ) {
      return 'needs_you';
    }
    if (step.status === 'running') return 'running';
    return 'pending';
  };

  const stepStatusText = (status: SubagentStepStatus): string => {
    switch (status) {
      case 'completed':
        return t('subagents.status.done');
      case 'running':
        return t('subagents.status.running');
      case 'failed':
        return t('subagents.status.failed');
      case 'skipped':
        return t('subagents.status.stopped');
      default:
        return t('subagents.status.pending');
    }
  };

  // ---- Motion (mirrors docs/design/mocks/subagent-card-mockup.html) ----
  let shellRef: HTMLElement | undefined;
  let compactBodyRef: HTMLDivElement | undefined;
  let tileBodyRef: HTMLDivElement | undefined;
  let badgeRef: HTMLSpanElement | undefined;
  let wellViewportRef: HTMLDivElement | undefined;
  let wellSlotRef: HTMLDivElement | undefined;
  let wellSnapshot: HTMLElement | undefined;
  let stepsListRef: HTMLOListElement | undefined;
  let footRef: HTMLElement | undefined;
  let restingHeight = 0;

  /** Tweens the shell from its last rendered height to the new one (380ms expo), like the mock. */
  const morphShellHeight = (): void => {
    const el = shellRef;
    if (!el) return;
    stopMotion(el);
    el.style.height = '';
    const from = restingHeight;
    const to = el.getBoundingClientRect().height;
    restingHeight = to;
    if (from <= 0 || Math.abs(to - from) < 1 || !canAnimate(el)) return;
    void motionAnimate(
      el,
      { height: [`${from}px`, `${to}px`] },
      { duration: 0.38, ease: EASE_EXPO, layout: true },
    );
  };

  const shellObserver =
    typeof ResizeObserver === 'undefined'
      ? undefined
      : new ResizeObserver(() => {
          if (shellRef) restingHeight = shellRef.getBoundingClientRect().height;
        });
  onCleanup(() => shellObserver?.disconnect());

  const setShellRef = (el: HTMLElement): void => {
    shellRef = el;
    shellObserver?.observe(el);
  };

  const footKind = createMemo((): 'gate' | 'retry' | 'idle' => {
    if (props.pendingApproval) return 'gate';
    if ((props.run.status === 'failed' || props.run.status === 'cancelled') && props.onRetry) {
      return 'retry';
    }
    return 'idle';
  });

  /** Changes that alter the card's height; each one morphs the shell instead of jumping. */
  const layoutKey = createMemo(
    () =>
      `${collapsed() ? 'c' : 'e'}|${footKind()}|${recentFinishedSteps().length}|${displayStatus()}`,
  );
  let layoutKeySeen = false;
  createEffect(
    () => layoutKey(),
    () => {
      if (!layoutKeySeen) {
        layoutKeySeen = true;
        restingHeight = shellRef?.getBoundingClientRect().height ?? 0;
        return;
      }
      morphShellHeight();
    },
  );

  let collapsedSeen = false;
  createEffect(
    () => collapsed(),
    (isCollapsed) => {
      if (!collapsedSeen) {
        collapsedSeen = true;
        return;
      }
      if (isCollapsed && compactBodyRef) {
        void motionAnimate(
          compactBodyRef,
          { opacity: [0, 1], transform: ['scale(0.96)', 'scale(1)'] },
          { duration: 0.28, ease: EASE_EXPO },
        );
      } else if (!isCollapsed && tileBodyRef) {
        void motionAnimate(
          tileBodyRef,
          {
            opacity: [0, 1],
            transform: ['translateY(-4px) scale(0.985)', 'translateY(0) scale(1)'],
          },
          { duration: 0.32, ease: EASE_EXPO },
        );
      }
    },
  );

  let statusSeen = false;
  createEffect(
    () => displayStatus(),
    () => {
      if (!statusSeen) {
        statusSeen = true;
        return;
      }
      if (badgeRef) {
        void motionAnimate(
          badgeRef,
          { transform: ['scale(0.92)', 'scale(1)'] },
          { duration: 0.26, ease: EASE_POP },
        );
      }
    },
  );

  let footSeen = false;
  createEffect(
    () => footKind(),
    () => {
      if (!footSeen) {
        footSeen = true;
        return;
      }
      if (footRef) {
        void motionAnimate(
          footRef,
          { opacity: [0, 1], transform: ['translateY(5px)', 'translateY(0)'] },
          { duration: 0.28, ease: EASE_EXPO },
        );
      }
    },
  );

  /**
   * A finished step drops out of its bar segment into the list: a copy of the segment falls and
   * shrinks onto the new row's icon while the row fades in under it. Without a segment to drop
   * from, the row unfolds from just above.
   */
  const dropStepIntoList = (stepIndex: number, row: HTMLElement): boolean => {
    const shell = shellRef;
    if (!shell || !canAnimate(shell)) return false;
    const bar = shell.querySelector<HTMLElement>(
      `[data-step-index="${stepIndex}"] .ura-sa-seg-bar`,
    );
    const icon = row.querySelector<HTMLElement>('.ura-sa-step-ic') ?? row;
    if (!bar) return false;
    const shellRect = shell.getBoundingClientRect();
    const from = bar.getBoundingClientRect();
    const to = icon.getBoundingClientRect();
    if (from.width <= 0 || to.width <= 0) return false;
    const ghost = document.createElement('span');
    ghost.className = 'ura-sa-drop-ghost';
    ghost.setAttribute('aria-hidden', 'true');
    ghost.dataset.state = bar.closest<HTMLElement>('[data-state]')?.dataset.state ?? 'completed';
    ghost.style.setProperty('--ura-sa-drop-left', `${to.left - shellRect.left}px`);
    ghost.style.setProperty('--ura-sa-drop-top', `${to.top - shellRect.top}px`);
    ghost.style.setProperty('--ura-sa-drop-w', `${to.width}px`);
    ghost.style.setProperty('--ura-sa-drop-h', `${to.height}px`);
    shell.appendChild(ghost);
    const dx = from.left - to.left;
    const dy = from.top - to.top;
    const sx = from.width / to.width;
    const sy = from.height / to.height;
    const fall = motionAnimate(
      ghost,
      {
        transform: [
          `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`,
          'translate(0px, 0px) scale(1, 1)',
        ],
        opacity: [1, 1, 0.85, 0],
      },
      { duration: 0.5, ease: EASE_EXPO },
    );
    void fall.finished.finally(() => ghost.remove());
    // Each track's frames are evenly spaced, so the row stays hidden for the first third of the fall.
    void motionAnimate(
      row,
      {
        opacity: [0, 0, 0.7, 1],
        transform: ['translateY(-4px)', 'translateY(-4px)', 'translateY(0)'],
      },
      { duration: 0.5, ease: EASE_EXPO },
    );
    return true;
  };

  /** Newest finished step drops in at the top; older rows slide down into place (FLIP). */
  // The first run only records what was already finished, so the first step to finish live
  // still drops in even though nothing had finished before it.
  let newestStepSeen: number | undefined;
  let finishedStepsSeen = false;
  createEffect(
    () => recentFinishedSteps()[0]?.index,
    (newest) => {
      const previous = newestStepSeen;
      const firstRun = !finishedStepsSeen;
      newestStepSeen = newest;
      finishedStepsSeen = true;
      if (firstRun || newest === undefined || newest === previous) return;
      const rows = stepsListRef
        ? Array.from(stepsListRef.children).filter(
            (c): c is HTMLElement => c instanceof HTMLElement,
          )
        : [];
      const [first, second] = rows;
      if (!first) return;
      const shift = second ? second.offsetTop - first.offsetTop : 0;
      if (!dropStepIntoList(newest, first)) {
        void motionAnimate(
          first,
          { opacity: [0, 1], transform: ['translateY(-6px)', 'translateY(0)'] },
          { duration: 0.36, ease: EASE_EXPO },
        );
      }
      if (shift <= 0) return;
      for (const row of rows.slice(1)) {
        void motionAnimate(
          row,
          { transform: [`translateY(${-shift}px)`, 'translateY(0)'] },
          { duration: 0.34, ease: EASE_EXPO },
        );
      }
    },
  );

  /** One key per well "slot": a new key reels the old line up and out and the new one in. */
  const wellKey = createMemo((): string => {
    const status = displayStatus();
    if (status === 'needs_you') return `gate:${activeWellText()}`;
    if (status === 'completed') return 'done';
    if (status === 'failed' || status === 'cancelled') return `err:${activeWellText()}`;
    return `run:${activeWellText()}`;
  });

  const snapshotWellSlot = (): void => {
    if (!wellSlotRef) return;
    const clone = wellSlotRef.cloneNode(true);
    if (!(clone instanceof HTMLElement)) return;
    clone.removeAttribute('style');
    clone.setAttribute('aria-hidden', 'true');
    clone.dataset.ghost = 'true';
    wellSnapshot = clone;
  };

  let wellSeen = false;
  createEffect(
    () => wellKey(),
    () => {
      const viewport = wellViewportRef;
      const incoming = wellSlotRef;
      const ghost = wellSnapshot;
      if (wellSeen && viewport && incoming && canAnimate(viewport)) {
        if (ghost && ghost !== incoming) {
          viewport.insertBefore(ghost, viewport.firstChild);
          void motionAnimate(
            ghost,
            {
              opacity: [1, 0],
              transform: ['translateY(0)', 'translateY(-12px)'],
              filter: ['blur(0px)', 'blur(2px)'],
            },
            { duration: 0.26, ease: EASE_EXPO, settle: 'keep' },
          ).finished.then(() => ghost.remove());
        }
        void motionAnimate(
          incoming,
          {
            opacity: [0, 1],
            transform: ['translateY(12px)', 'translateY(0)'],
            filter: ['blur(2px)', 'blur(0px)'],
          },
          { duration: 0.34, ease: EASE_EXPO },
        );
      }
      wellSeen = true;
      snapshotWellSlot();
    },
  );

  // Step timing. The engine stamps `startedAt`/`finishedAt` on each step; for older runs the card
  // falls back to when it first saw a step run. Like the mockup, the running step's width and fill
  // are driven every animation frame (no CSS transition on them), and the clock pauses while the
  // run waits on the user, so the bar resumes where it stopped instead of jumping ahead.
  const seenStartedAt = new Map<number, number>();
  const seenFinishedAt = new Map<number, number>();
  const pausedMs = new Map<number, number>();
  let pauseStartedAt: number | undefined;
  /** Step the open pause belongs to, recorded when the gate opens. */
  let pausedStepIndex: number | undefined;
  let observedRunId: string | undefined;
  const [frameNow, setFrameNow] = createSignal(Date.now());
  // Bumped whenever the observed start/finish times change, so labels built from them update.
  const [observedVersion, setObservedVersion] = createSignal(0);

  createEffect(
    () => ({
      runId: props.run.runId,
      steps: props.run.steps.map((step) => ({ index: step.index, status: step.status })),
    }),
    ({ runId, steps }) => {
      const now = Date.now();
      let changed = false;
      // Observed times belong to one run: a new run id starts them over.
      if (runId !== observedRunId) {
        observedRunId = runId;
        changed = seenStartedAt.size + seenFinishedAt.size + pausedMs.size > 0;
        seenStartedAt.clear();
        seenFinishedAt.clear();
        pausedMs.clear();
      }
      for (const step of steps) {
        if (step.status === 'pending') {
          // A step back at pending (a restarted run) has not started in this run.
          if (seenStartedAt.delete(step.index)) changed = true;
          if (seenFinishedAt.delete(step.index)) changed = true;
          pausedMs.delete(step.index);
        } else if (step.status === 'running') {
          if (!seenStartedAt.has(step.index)) {
            seenStartedAt.set(step.index, now);
            changed = true;
          }
          if (seenFinishedAt.delete(step.index)) changed = true;
        } else if (seenStartedAt.has(step.index) && !seenFinishedAt.has(step.index)) {
          seenFinishedAt.set(step.index, now);
          changed = true;
        }
      }
      if (changed) setObservedVersion((v) => v + 1);
    },
  );

  const runningStepIndex = (): number | undefined =>
    props.run.steps.find((step) => step.status === 'running')?.index;

  // Ticking: every frame while a step runs and nobody is needed; paused during a gate.
  const ticking = (): boolean =>
    isRunning() && displayStatus() === 'running' && runningStepIndex() !== undefined;

  createEffect(
    () => ({ tick: ticking(), gate: displayStatus() === 'needs_you', index: runningStepIndex() }),
    ({ tick, gate, index }) => {
      const now = Date.now();
      if (gate && pauseStartedAt === undefined) {
        pauseStartedAt = now;
        pausedStepIndex = index;
      }
      if (!gate && pauseStartedAt !== undefined) {
        // Charge the wait to the step that was running when the gate opened, even if the run has
        // moved on to another step by the time it closes.
        const paused = pausedStepIndex ?? index;
        if (paused !== undefined)
          pausedMs.set(paused, (pausedMs.get(paused) ?? 0) + now - pauseStartedAt);
        pauseStartedAt = undefined;
        pausedStepIndex = undefined;
      }
      setFrameNow(now);
      if (!tick) return;
      // The app's Reduce Motion setting (or the OS one) drops the bar to a once-a-second tick.
      if (isReducedMotion() || typeof requestAnimationFrame !== 'function') {
        const id = setInterval(() => setFrameNow(Date.now()), 1000);
        return () => clearInterval(id);
      }
      let handle = requestAnimationFrame(function frame() {
        setFrameNow(Date.now());
        handle = requestAnimationFrame(frame);
      });
      return () => cancelAnimationFrame(handle);
    },
  );

  const stepStartMs = (step: SubagentStep): number | undefined => {
    observedVersion();
    return step.startedAt ?? seenStartedAt.get(step.index);
  };

  /** Seconds a finished step ran, when known. */
  const finishedStepSec = (step: SubagentStep): number | undefined => {
    const started = stepStartMs(step);
    observedVersion();
    const finished = step.finishedAt ?? seenFinishedAt.get(step.index);
    if (started === undefined || finished === undefined || finished < started) return undefined;
    return Math.max(0, (finished - started - (pausedMs.get(step.index) ?? 0)) / 1000);
  };

  /** Seconds the active step has run so far, not counting time spent waiting on the user. */
  const activeStepSec = (step: SubagentStep): number => {
    const started = stepStartMs(step);
    if (started === undefined) return 0;
    const end = pauseStartedAt ?? frameNow();
    return Math.max(0, (end - started - (pausedMs.get(step.index) ?? 0)) / 1000);
  };

  /** The usual length of a step in this run: the average of finished steps, or a default. */
  const usualStepSec = createMemo((): number => {
    const known = props.run.steps
      .filter((step) => step.status === 'completed')
      .map(finishedStepSec)
      .filter((sec): sec is number => sec !== undefined && sec > 0);
    if (known.length === 0) return DEFAULT_STEP_SEC;
    return known.reduce((sum, sec) => sum + sec, 0) / known.length;
  });

  // Widths are in "usual steps": a pending step takes 1.1, a finished one its own length, and the
  // running one grows from 0.75 as it runs, so long steps visibly take more of the bar.
  const rawSegmentWeight = (step: SubagentStep): number => {
    const state = segmentVisualState(step);
    const active = state === 'running' || state === 'needs_you';
    const sec = active ? activeStepSec(step) : finishedStepSec(step);
    if (sec === undefined) return 1;
    const min = active ? MIN_ACTIVE_SEGMENT_WEIGHT : MIN_SEGMENT_WEIGHT;
    const weight = Math.max(min, Math.min(MAX_SEGMENT_WEIGHT, sec / usualStepSec()));
    // The active segment grows in from zero width, pushing the finished ones aside as it starts.
    if (!active || isReducedMotion()) return weight;
    return weight * easeOutCubic(sec / SEGMENT_ENTRY_SEC);
  };

  /** Whether this run's steps carry engine start times (older saved runs have none). */
  const runHasStepTimes = createMemo(() =>
    props.run.steps.some((step) => step.startedAt !== undefined),
  );

  /**
   * Steps that have started, in order: the only ones the progress bar draws. A run with start
   * times goes by them, so a step jumped over (completed without running) stays off the bar and a
   * step cancelled while it ran stays on it. An older run without times falls back to the status.
   */
  const startedSteps = createMemo(() =>
    props.run.steps.filter((step) => {
      const state = segmentVisualState(step);
      if (state === 'running' || state === 'needs_you') return true;
      if (runHasStepTimes()) return stepStartMs(step) !== undefined;
      return state !== 'pending';
    }),
  );

  /**
   * Flex-grow below 1 in total fills only part of the track (one just-started step would sit at a
   * quarter width), so weights are scaled up until they add to at least 1.
   */
  const segmentScale = (): number => {
    const steps = startedSteps();
    // The first step alone always fills the track; it has nothing to grow in beside.
    if (steps.length === 1) {
      const only = steps[0];
      const weight = only ? rawSegmentWeight(only) : 0;
      return weight > 0 ? 1 / weight : 1;
    }
    const total = steps.reduce((sum, step) => sum + rawSegmentWeight(step), 0);
    return total > 0 && total < 1 ? 1 / total : 1;
  };

  const segmentWeight = (step: SubagentStep): number => {
    const weight = rawSegmentWeight(step) * segmentScale();
    // A lone step that has not ticked yet has a raw weight of 0; it still fills the track.
    if (weight <= 0 && startedSteps().length === 1) return 1;
    return weight;
  };

  /** Seconds a step took (finished) or has run so far (running); undefined when not started or unknown. */
  const stepSeconds = (step: SubagentStep): number | undefined => {
    if (step.status === 'pending') return undefined;
    if (step.status === 'running') return activeStepSec(step);
    return finishedStepSec(step);
  };

  const stepDurationLabel = (step: SubagentStep): string => {
    const sec = stepSeconds(step);
    return sec === undefined ? '' : formatSubagentStepDuration(sec);
  };

  /** The step's share of all time spent on steps so far, as a whole percent. */
  const stepShareLabel = (step: SubagentStep): string => {
    const sec = stepSeconds(step);
    if (sec === undefined) return '—';
    const total = props.run.steps.reduce((sum, item) => sum + (stepSeconds(item) ?? 0), 0);
    if (total <= 0) return '—';
    return `${Math.max(1, Math.round((sec / total) * 100))}%`;
  };

  /** When the step started, counted from the start of the run: `+0:02`. */
  const stepStartedLabel = (step: SubagentStep): string => {
    if (step.status === 'pending') return '—';
    const started = stepStartMs(step);
    if (started === undefined || !props.run.startedAt) return '—';
    return `+${formatSubagentElapsed(props.run.startedAt, started, started)}`;
  };

  /** Step index the popover is showing, so its row and bar can be highlighted. */
  const inspectedStepIndex = (): number | undefined => {
    const target = popoverTarget();
    return target?.kind === 'step' ? target.stepIndex : undefined;
  };

  return (
    <article
      data-flip-item
      data-subagent-worker={props.run.runId}
      data-status={displayStatus()}
      data-collapsed={collapsed() ? 'true' : 'false'}
      class="ura-sa-worker-shell"
      ref={setShellRef}
      onKeyDown={onGateKeyDown}
    >
      <Show
        when={!collapsed()}
        fallback={
          <div class="ura-sa-compact-body" data-row-toggle="true" ref={compactBodyRef}>
            {/* The whole row opens the card: one button under the content; only the step chips
                sit above it, since they have their own hover details. */}
            <div class="ura-sa-row-toggle">
              <ActionRow
                variant="compact"
                class="w-full h-full"
                ariaLabel={t('subagents.inspector.expandCard', { name: roleName() })}
                onClick={() => setCollapsed(false)}
              />
            </div>
            <span class="ura-sa-compact-left">
              <span class="ura-sa-compact-vendor">{renderIdentityMark(true)}</span>
              <span class="ura-sa-compact-name">{roleName()}</span>
            </span>

            <div class="ura-sa-chip-strip" data-subagent-compact-chips={props.run.runId}>
              <For keyed={false} each={compactChips().visible}>
                {(step) => {
                  const kind = () =>
                    inferSubagentStepToolKind(step().label, undefined, step().status);
                  const state = () => segmentVisualState(step());
                  let chipRef: HTMLSpanElement | undefined;
                  return (
                    <span
                      ref={chipRef}
                      class="ura-sa-chip-wrap"
                      data-subagent-chip="true"
                      onPointerEnter={() => {
                        if (chipRef) openStepPopover(step().index, chipRef);
                      }}
                      onPointerLeave={schedulePopoverClose}
                      onFocusIn={() => {
                        if (chipRef) openStepPopover(step().index, chipRef);
                      }}
                      onFocusOut={schedulePopoverClose}
                    >
                      <ActionRow
                        variant="compact"
                        ariaLabel={`${step().index}/${totalSteps()} ${step().label}`}
                        ariaDescribedBy={describedBy(chipRef)}
                        onClick={() => setCollapsed(false)}
                      >
                        <span class="ura-sa-mini-chip-inner" data-state={state()}>
                          {renderSubagentToolIcon(kind(), step().status)}
                        </span>
                      </ActionRow>
                    </span>
                  );
                }}
              </For>
              <Show when={compactChips().folded.length > 0}>
                {(() => {
                  let overflowRef: HTMLSpanElement | undefined;
                  return (
                    <span
                      ref={overflowRef}
                      class="ura-sa-chip-wrap"
                      data-subagent-overflow-pill="true"
                      onPointerEnter={() => {
                        if (overflowRef) openOverflowPopover(overflowRef);
                      }}
                      onPointerLeave={schedulePopoverClose}
                      onFocusIn={() => {
                        if (overflowRef) openOverflowPopover(overflowRef);
                      }}
                      onFocusOut={schedulePopoverClose}
                    >
                      <ActionRow
                        variant="compact"
                        ariaLabel={t('subagents.inspector.moreSteps', {
                          count: String(compactChips().folded.length),
                        })}
                        ariaDescribedBy={describedBy(overflowRef)}
                        onClick={() => setCollapsed(false)}
                      >
                        <span class="ura-sa-mini-overflow-label">
                          {`+${compactChips().folded.length}`}
                        </span>
                      </ActionRow>
                    </span>
                  );
                })()}
              </Show>
            </div>

            <div class="ura-sa-compact-right">
              <span
                class="ura-sa-dot-only"
                data-status={displayStatus()}
                aria-hidden="true"
                title={statusLabel()}
              />
              <span class="sr-only">{statusLabel()}</span>
              <span class="ura-sa-well-time">{elapsedLabel()}</span>
            </div>
          </div>
        }
      >
        <div class="ura-sa-tile-body" ref={tileBodyRef}>
          {/* Header: role icon, name + clean model subtitle, status pill, side chat + collapse buttons */}
          <header class="ura-sa-top" data-row-toggle="true">
            {/* The whole header closes the card: one button under the content; the side chat
                button sits above it. */}
            <div class="ura-sa-row-toggle">
              <ActionRow
                variant="compact"
                class="w-full h-full"
                ariaLabel={t('subagents.inspector.collapseCard', { name: roleName() })}
                onClick={() => setCollapsed(true)}
              />
            </div>
            <div class="ura-sa-ident">
              <span class="ura-sa-vendor-box">{renderIdentityMark(false)}</span>
              <div class="ura-sa-name-col">
                <span class="ura-sa-role">{roleName()}</span>
                <Show when={modelSubtitle().length > 0}>
                  <span class="ura-sa-subline" data-subagent-model-subtitle="true">
                    {modelSubtitle()}
                  </span>
                </Show>
              </div>
            </div>

            <div class="ura-sa-top-right">
              {/* Every status shows as its dot alone (name in the tooltip and for screen readers):
                  a word badge was cutting off the name and model, and one style keeps cards alike. */}
              <span
                class="ura-sa-badge"
                ref={badgeRef}
                data-status={displayStatus()}
                data-dot-only="true"
                title={statusLabel()}
              >
                <span class="ura-sa-badge-dot" aria-hidden="true" />
                <span class="sr-only">{statusLabel()}</span>
              </span>
              <IconButton
                size="xs"
                variant="ghost"
                active={Boolean(props.sideChatActive)}
                ariaLabel={t('subagents.inspector.openSideChat', { name: roleName() })}
                icon={<Menu01 class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />}
                onClick={() => props.onOpenSideChat(props.run.runId)}
              />
            </div>
          </header>

          {/* Recessed Active Step Well */}
          <div class="ura-sa-well" data-status={displayStatus()}>
            <div class="ura-sa-well-viewport" ref={wellViewportRef}>
              <Show when={wellKey()} keyed>
                {(_key) => (
                  <div class="ura-sa-well-slot" ref={wellSlotRef}>
                    <span class="ura-sa-tool-sq" data-status={displayStatus()}>
                      <Show
                        when={!props.pendingApproval}
                        fallback={<ShieldAlert class="stroke-icon w-3 h-3" aria-hidden="true" />}
                      >
                        <Show
                          when={props.run.status !== 'completed'}
                          fallback={<Check class="stroke-icon w-3 h-3" aria-hidden="true" />}
                        >
                          <Show
                            when={props.run.status !== 'failed' && props.run.status !== 'cancelled'}
                            fallback={<X class="stroke-icon w-3 h-3" aria-hidden="true" />}
                          >
                            {renderSubagentToolIcon(
                              inferSubagentStepToolKind(
                                activeStep()?.label ?? '',
                                props.run.activeToolActivity,
                                activeStep()?.status,
                              ),
                            )}
                          </Show>
                        </Show>
                      </Show>
                    </span>
                    <span
                      class={
                        displayStatus() === 'needs_you'
                          ? 'ura-sa-well-code'
                          : 'ura-sa-well-text ura-shimmer-text'
                      }
                      data-shimmer={displayStatus() === 'running' ? 'true' : undefined}
                      title={activeWellText()}
                    >
                      <Show when={activeWellParts()} fallback={activeWellText()}>
                        {(parts) => (
                          <>
                            <span class="ura-sa-well-verb">{parts().verb}</span>
                            <Show when={parts().rest}>{(rest) => ` ${rest()}`}</Show>
                          </>
                        )}
                      </Show>
                    </span>
                  </div>
                )}
              </Show>
            </div>
            <span class="ura-sa-well-time">{elapsedLabel()}</span>
          </div>

          {/* Zero-shift Proportional Segmented Progress Bar */}
          <section
            class="ura-sa-seg-track"
            aria-label={t('subagents.card.roadmapAria', { name: roleName() })}
          >
            <For keyed={false} each={startedSteps()}>
              {(step) => {
                const state = () => segmentVisualState(step());
                // Only started steps are drawn, but a step can drop back (a retry), so keep the guard.
                // A step stopped while it ran (cancelled) keeps its start time and stays inspectable.
                const interactive = () =>
                  state() !== 'pending' || stepStartMs(step()) !== undefined;
                let segRef: HTMLDivElement | undefined;
                createEffect(
                  () => ({ inert: !interactive(), anchor: popoverTarget()?.anchor }),
                  ({ inert, anchor }) => {
                    if (inert && segRef && anchor === segRef) {
                      closePopoverNow();
                    }
                  },
                );
                return (
                  <div
                    ref={segRef}
                    class="ura-sa-seg-hit"
                    data-state={state()}
                    data-step-index={step().index}
                    data-inspected={inspectedStepIndex() === step().index ? 'true' : undefined}
                    data-finished={props.run.status === 'completed' ? 'true' : undefined}
                    data-interactive={interactive() ? 'true' : 'false'}
                    style={{
                      '--ura-sa-seg-weight': segmentWeight(step()).toFixed(3),
                      '--ura-sa-seg-i': String(step().index - 1),
                    }}
                    onPointerEnter={() => {
                      if (segRef && interactive()) openStepPopover(step().index, segRef);
                    }}
                    onPointerLeave={schedulePopoverClose}
                    onFocusIn={() => {
                      if (segRef && interactive()) openStepPopover(step().index, segRef);
                    }}
                    onFocusOut={schedulePopoverClose}
                  >
                    <ActionRow
                      variant="compact"
                      class="w-full"
                      disabled={!interactive()}
                      ariaLabel={`${step().index}/${totalSteps()} ${step().label}`}
                      ariaDescribedBy={describedBy(segRef)}
                      onClick={() => {
                        if (interactive()) props.onOpenSideChat(props.run.runId);
                      }}
                    >
                      <span class="ura-sa-seg-bar">
                        {/* Always present, so a finishing step fades from its active colour to grey. */}
                        <span class="ura-sa-seg-fill" />
                      </span>
                    </ActionRow>
                  </div>
                );
              }}
            </For>
          </section>

          {/* Flush-left Completed / Recent Step Rows */}
          <Show when={recentFinishedSteps().length > 0}>
            <ol class="ura-sa-steps-list" ref={stepsListRef}>
              <For keyed={false} each={recentFinishedSteps()}>
                {(step, idx) => {
                  const kind = () =>
                    inferSubagentStepToolKind(step().label, undefined, step().status);
                  let rowRef: HTMLLIElement | undefined;
                  // Keep the hovered step tooltip synced if `recentFinishedSteps` shifts under this row.
                  createEffect(
                    () => ({ currentStepIndex: step().index, target: popoverTarget() }),
                    ({ currentStepIndex, target }) => {
                      if (
                        rowRef &&
                        target?.kind === 'step' &&
                        target.anchor === rowRef &&
                        target.stepIndex !== currentStepIndex
                      ) {
                        setPopoverTarget({
                          kind: 'step',
                          stepIndex: currentStepIndex,
                          anchor: rowRef,
                        });
                      }
                    },
                  );
                  return (
                    <li
                      ref={rowRef}
                      class="ura-sa-step-item"
                      data-age={String(idx)}
                      data-inspected={inspectedStepIndex() === step().index ? 'true' : undefined}
                      onPointerEnter={() => {
                        if (rowRef) openStepPopover(step().index, rowRef);
                      }}
                      onPointerLeave={schedulePopoverClose}
                      onFocusIn={() => {
                        if (rowRef) openStepPopover(step().index, rowRef);
                      }}
                      onFocusOut={schedulePopoverClose}
                    >
                      <ActionRow
                        variant="compact"
                        class="w-full"
                        ariaDescribedBy={describedBy(rowRef)}
                        onClick={() => props.onOpenSideChat(props.run.runId)}
                      >
                        <span class="ura-sa-step-row-inner">
                          <span class="ura-sa-step-left">
                            <span class="ura-sa-step-ic">
                              {renderSubagentToolIcon(kind(), step().status)}
                            </span>
                            <span class="ura-sa-step-label">{step().label}</span>
                          </span>
                          <span class="ura-sa-step-dur">{stepDurationLabel(step())}</span>
                        </span>
                      </ActionRow>
                    </li>
                  );
                }}
              </For>
            </ol>
          </Show>

          {/* Footer: Needs-You Approval Gate OR Full-Width Retry OR Progress Counter (+ Stop) */}
          <footer class="ura-sa-foot" ref={footRef}>
            <Show
              when={props.pendingApproval}
              keyed
              fallback={
                <Show
                  when={
                    (props.run.status === 'failed' || props.run.status === 'cancelled') &&
                    props.onRetry
                  }
                  fallback={
                    <>
                      <div class="ura-sa-foot-left">
                        <Show when={isRunning() && props.onAbort}>
                          {(abort) => (
                            <Button
                              variant="ghost"
                              size="xs"
                              leadingIcon={<span class="ura-sa-stop-glyph" aria-hidden="true" />}
                              onClick={() => abort()(props.run)}
                            >
                              {t('subagents.inspector.stop')}
                            </Button>
                          )}
                        </Show>
                      </div>
                      <div class="ura-sa-foot-right">
                        <span class="ura-sa-frac" data-subagent-progress="true">
                          {progressFraction()}
                        </span>
                      </div>
                    </>
                  }
                >
                  <Button
                    variant="secondary"
                    size="sm"
                    class="w-full"
                    leadingIcon={<RotateCcw class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />}
                    onClick={() => props.onRetry?.(props.run)}
                  >
                    {t('subagents.inspector.retry')}
                  </Button>
                </Show>
              }
            >
              {(approval) => (
                <div class="ura-sa-gate-split" data-subagent-approval-gate={approval.requestId}>
                  <Button
                    variant="secondary"
                    size="sm"
                    class="w-full"
                    ariaLabel={t('subagents.inspector.decline')}
                    onClick={() => props.onRespondApproval?.(approval.requestId, 'reject_once')}
                  >
                    <span>{t('subagents.inspector.decline')}</span>
                    <kbd class="ura-sa-kbd">Esc</kbd>
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    class="w-full"
                    ariaLabel={t('subagents.inspector.allow')}
                    onClick={() => props.onRespondApproval?.(approval.requestId, 'allow_once')}
                  >
                    <span>{t('subagents.inspector.allow')}</span>
                    <kbd class="ura-sa-kbd">↵</kbd>
                  </Button>
                </div>
              )}
            </Show>
          </footer>
        </div>
      </Show>

      {/* Left-anchored hover tooltip for step & +N overflow inspection (non-interactive) */}
      <GlassPopover
        open={popoverTarget() !== null}
        onClose={closePopoverNow}
        id={tooltipId}
        role="tooltip"
        ariaLabel={t('subagents.card.roadmapAria', { name: roleName() })}
        placement="left"
        sideBoundaryEl={() =>
          displayedTarget()?.anchor?.closest<HTMLElement>('.ura-inspector-pane') ?? undefined
        }
        align="start"
        padding="compact"
        originBloom
        glide
        anchorEl={() => displayedTarget()?.anchor}
        onPointerEnter={cancelPopoverClose}
        onPointerLeave={schedulePopoverClose}
      >
        <div class="ura-sa-step-popover-body">
          <Show
            when={popoverStep()}
            fallback={
              <Show when={displayedTarget()?.kind === 'overflow'}>
                <div class="ura-sa-pop-overflow">
                  <div class="ura-sa-pop-head">
                    <span class="ura-sa-pop-title">{roleName()}</span>
                    <span class="ura-sa-pop-meta">
                      {t('subagents.inspector.moreSteps', {
                        count: String(compactChips().folded.length),
                      })}
                    </span>
                  </div>
                  <div class="ura-sa-pop-overflow-list">
                    <For keyed={false} each={compactChips().folded}>
                      {(step) => (
                        <div class="ura-sa-pop-overflow-row">
                          <span class="ura-sa-pop-overflow-left">
                            {renderSubagentToolIcon(
                              inferSubagentStepToolKind(step().label, undefined, step().status),
                              step().status,
                            )}
                            <span>{step().label}</span>
                          </span>
                          <span class="ura-sa-pop-meta">{stepDurationLabel(step())}</span>
                        </div>
                      )}
                    </For>
                  </div>
                </div>
              </Show>
            }
          >
            {(step) => (
              <div class="ura-sa-pop-step">
                <header class="ura-sa-pop-ident">
                  <span class="ura-sa-pop-icon">
                    {renderSubagentToolIcon(
                      inferSubagentStepToolKind(
                        step().label,
                        step().status === 'running' ? props.run.activeToolActivity : undefined,
                        step().status,
                      ),
                      step().status,
                    )}
                  </span>
                  <span class="ura-sa-pop-ident-text">
                    <span class="ura-sa-pop-title">{step().label}</span>
                    <span class="ura-sa-pop-source">
                      {`${roleName()} · ${t('subagents.inspector.stepOf', {
                        index: String(step().index),
                        total: String(totalSteps()),
                      })}`}
                    </span>
                  </span>
                  <span class="ura-sa-pop-state" data-tone={step().status}>
                    <span class="ura-sa-pop-state-dot" aria-hidden="true" />
                    {stepStatusText(step().status)}
                  </span>
                </header>
                {/* This step's slice of the run so far: every started step, sized by its time. */}
                <div class="ura-sa-pop-track" aria-hidden="true">
                  <For keyed={false} each={startedSteps()}>
                    {(item) => (
                      <span
                        class="ura-sa-pop-track-seg"
                        data-current={item().index === step().index ? 'true' : undefined}
                        data-state={item().status}
                        style={{
                          '--ura-sa-pop-grow': String(Math.max(0.05, stepSeconds(item()) ?? 0)),
                        }}
                      />
                    )}
                  </For>
                </div>
                <dl class="ura-sa-pop-facts">
                  <div>
                    <dt>{t('subagents.inspector.popStarted')}</dt>
                    <dd>{stepStartedLabel(step())}</dd>
                  </div>
                  <div>
                    <dt>{t('subagents.inspector.popTook')}</dt>
                    <dd>{stepDurationLabel(step()) || '—'}</dd>
                  </div>
                  <div>
                    <dt>{t('subagents.inspector.popShare')}</dt>
                    <dd>{stepShareLabel(step())}</dd>
                  </div>
                </dl>
                <Show when={step().summary?.trim()}>
                  {(summary) => <p class="ura-sa-pop-summary">{summary()}</p>}
                </Show>
                <Show
                  when={
                    step().status === 'running' && props.run.activeToolActivity?.trim()
                      ? props.run.activeToolActivity.trim()
                      : undefined
                  }
                >
                  {(activity) => <div class="ura-sa-pop-code">{activity()}</div>}
                </Show>
              </div>
            )}
          </Show>
        </div>
      </GlassPopover>
    </article>
  );
}
