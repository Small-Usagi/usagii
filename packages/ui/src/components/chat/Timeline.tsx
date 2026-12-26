import type { JSX } from '@solidjs/web';
import {
  AUTO_VERIFY_PROMPT_PREFIX,
  type QueuedFollowUpItem,
  type TimeFormat,
} from '@usagii/shared';
import {
  createEffect,
  createMemo,
  createProjection,
  createSignal,
  For,
  onCleanup,
  Show,
  useContext,
} from 'solid-js';
import { createCodeBlockRunAddon } from '../../features/chat/blocks/CodeBlockRun';
import {
  type ApprovalGatePayload,
  type AutoVerifyReceiptPayload,
  ensureDefaultChatInlineBlocks,
  type GitGraphBlockPayload,
  type InlineDiffPayload,
  type ReasoningPillPayload,
} from '../../features/chat/ChatInlineBlocks';
import {
  ensureGenUiInlineBlocks,
  type GenUiBlockPayload,
  type GenUiQuotedReference,
  GenUiQuotePopover,
  type GenUiQuoteRequest,
  MockPreviewReceiptPill,
} from '../../features/genui';
import type { ChatSession, HydratedTurn } from '../../lib/chat-session';
import { createCopyFeedback } from '../../lib/copy-feedback';
import type { InlineShellSession } from '../../lib/inline-shell-session';
import { type MockPreviewReceipt, resolveMockPreviewUrl } from '../../lib/mock-preview-controller';
import {
  createPassageAnchor,
  getPassageText,
  type PassageAnchor,
  passageContentRevision,
} from '../../lib/passage-anchor';
import { ProfileSessionContext } from '../../lib/profile-session';
import { type SubagentPromptPort, sendSubagentPrompt } from '../../lib/subagent-prompt';
import type { WorkspaceSession } from '../../lib/workspace-session';
import { SmartScrollArea } from '../../primitives/controls/SmartScrollArea';
import type { CommitGraphItem } from '../../primitives/display';
import {
  ArrowDown,
  Bookmark,
  Check,
  Copy,
  Ellipsis,
  History,
  Info,
  RefreshCw,
  Settings,
  Split,
} from '../../primitives/icon';
import { InlineBlockHost } from '../../primitives/inline-block/InlineBlockHost';
import { LiveStatusPill } from '../../primitives/motion';
import {
  canAnimate,
  createLayoutMotionGate,
  isInstantMotion,
} from '../../primitives/motion/animate';
import { motionTimeScale } from '../../primitives/motion/springs';
import { GlassMenu } from '../../primitives/overlay/GlassMenu';
import { usePrimitiveTranslate } from '../../primitives/shared';
import { createVirtualizer } from '../../primitives/virtual';
import {
  type InlineBlockRegistry,
  inlineBlockRegistry,
} from '../../registries/inlineBlockRegistry';
import { useChatDetail } from './chat-detail';
import { effortMeta } from './composer/effort-levels';
import { HarnessIcon } from './composer/harness-icons';
import { PassageToolbar } from './PassageToolbar';
import { formatModelThinkingLabel } from './thinking/thinking-phrases';
import { createTurnPacing } from './thinking/turn-pacing';
import {
  CompactingBlock,
  CompactionDivider,
  type CompactionSummaryTarget,
  HarnessSwitchDivider,
  harnessSwitchBetween,
  ProfileSwitchDivider,
} from './timeline/ContextDividers';
import { MarkdownReplyBody } from './timeline/MarkdownReplyBody';
import { PendingSteersList } from './timeline/PendingSteersList';
import { PromptNavigator } from './timeline/PromptNavigator';
import { turnModelName } from './timeline/turn-model-name';
import { UserPromptBubble } from './timeline/UserPromptBubble';

export interface TimelineProps {
  readonly session: ChatSession;
  readonly workspaceSession?: WorkspaceSession;
  readonly onOpenGit?: () => void;
  readonly onOpenFile?: (path: string) => void;
  /** Opens a compaction's summary (a finished one, or the one being written) in the side panel. */
  readonly onOpenCompactionSummary?: (target: CompactionSummaryTarget) => void;
  /** The summary the side panel shows, to mark its Summary button. */
  readonly activeCompactionSummary?: CompactionSummaryTarget | null;
  readonly onOpenSettings?: () => void;
  readonly inlineBlocks?: InlineBlockRegistry;
  readonly followStreaming?: boolean;
  readonly collapseLongUserMessages?: boolean;
  readonly stickyUserHeader?: boolean;
  readonly promptNavigator?: boolean;
  readonly inlineAssistantActions?: boolean;
  readonly timeFormat?: TimeFormat;
  readonly checkpointTurnIds?: ReadonlySet<string>;
  readonly hasCheckpoint?: (turnId: string) => boolean;
  readonly onRewindTurn?: (turnId: string) => Promise<void> | void;
  readonly pendingSteers?: readonly QueuedFollowUpItem[];
  readonly onEditSteer?: (item: QueuedFollowUpItem) => void | Promise<void>;
  readonly onCancelSteer?: (id: string) => void | Promise<void>;
  readonly onQuoteGenUiBlock?: (reference: GenUiQuotedReference) => void;
  readonly mockPreviewBaseUrl?: string | null;
  readonly mockPreviewReceiptsForTurn?: (turnId: string) => readonly MockPreviewReceipt[];
  readonly onOpenMockPreview?: (url: string, title: string) => void;
  /** Inline shell runs behind the Run button on shell code fences; omitted: no Run button. */
  readonly inlineShell?: InlineShellSession;
  /** Opens or focuses the terminal (code fence "Open in Terminal"). */
  readonly onOpenTerminal?: () => void;
}

const VIRTUAL_VIEWPORT_FALLBACK_WIDTH = 800;
const VIRTUAL_VIEWPORT_FALLBACK_HEIGHT = 900;
const VIRTUAL_ESTIMATED_TURN_HEIGHT = 220;
const VIRTUAL_OVERSCAN = 6;
const VIRTUAL_ROW_GAP = 24;

const EXPLICIT_GIT_WORKTREE =
  /^git[ \t]+-C[ \t]+(?:"([^"]+)"|'([^']+)'|([^ \t"']+))[ \t]+(?:merge|rebase|commit|push|checkout|switch|branch|cherry-pick)(?:[ \t]|$)/;

function gitCommandWorktree(command: string): string | undefined {
  // Tool activity has no cwd. Accept only one simple Git command with a literal absolute -C.
  if (/[&|;<>`$%!*?^()[\]\r\n]/.test(command)) return undefined;
  const match = EXPLICIT_GIT_WORKTREE.exec(command.trim());
  const path = match?.[1] ?? match?.[2] ?? match?.[3];
  if (!path || !/^(?:[A-Za-z]:\/|\/)/.test(path) || path.includes('\\')) return undefined;
  return path.replace(/\/+$/, '') || '/';
}

function buildVirtualTrackStyle(totalSize: number): JSX.CSSProperties {
  return {
    position: 'relative',
    width: '100%',
    height: `${totalSize}px`,
  };
}

function buildVirtualRowStyle(start: number): JSX.CSSProperties {
  return {
    position: 'absolute',
    top: '0',
    left: '0',
    width: '100%',
    transform: `translateY(${start}px)`,
  };
}

/**
 * Virtualizer scroll-element rect observer that skips forced layout reads during drawer/split slides
 * and flushes once in a single rAF after `ura:layoutmotionend`.
 */
export function observeTimelineElementRect(
  element: HTMLElement,
  cb: (rect: { width: number; height: number }) => void,
): () => void {
  const report = (): void => {
    const width = element.clientWidth;
    const height = element.clientHeight;
    cb({
      width: width > 0 ? width : VIRTUAL_VIEWPORT_FALLBACK_WIDTH,
      height: height > 0 ? height : VIRTUAL_VIEWPORT_FALLBACK_HEIGHT,
    });
  };
  report();
  if (typeof ResizeObserver !== 'function') return () => {};
  const gate = createLayoutMotionGate(report);
  const observer = new ResizeObserver(() => gate.request());
  observer.observe(element);
  return () => {
    observer.disconnect();
    gate.dispose();
  };
}

export function Timeline(props: TimelineProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const activeRegistry = (): InlineBlockRegistry => props.inlineBlocks ?? inlineBlockRegistry;
  ensureDefaultChatInlineBlocks(activeRegistry());
  ensureGenUiInlineBlocks(activeRegistry());

  // One Run addon per assistant turn, so a re-render keeps the same factory.
  const codeRunAddons = new Map<string, ReturnType<typeof createCodeBlockRunAddon>>();
  const codeRunAddonFor = (turnId: string) => {
    const shell = props.inlineShell;
    if (!shell) return undefined;
    let addon = codeRunAddons.get(turnId);
    if (!addon) {
      addon = createCodeBlockRunAddon({
        shell,
        turnId,
        t,
        threadId: () => props.session.activeThreadId(),
        ...(props.onOpenTerminal ? { onOpenTerminal: () => props.onOpenTerminal?.() } : {}),
      });
      codeRunAddons.set(turnId, addon);
    }
    return addon;
  };

  let scrollEl: HTMLElement | undefined;
  let wasAtTail = true;

  const [activeQuoteRequest, setActiveQuoteRequest] = createSignal<GenUiQuoteRequest | null>(null);
  const [showJumpToNew, setShowJumpToNew] = createSignal(false);
  const copyFeedback = createCopyFeedback();
  const [expandedUserTurns, setExpandedUserTurns] = createSignal<Record<string, boolean>>({});
  const [liveStatusAnnouncement, setLiveStatusAnnouncement] = createSignal('');

  const shouldFollowStreaming = (): boolean => props.followStreaming !== false;
  const shouldCollapseUser = (): boolean => props.collapseLongUserMessages !== false;
  const isStickyUserHeader = (): boolean => Boolean(props.stickyUserHeader);
  const showPromptNavigator = (): boolean => props.promptNavigator !== false;
  const showInlineAssistantActions = (): boolean => props.inlineAssistantActions !== false;
  const chatDetail = useChatDetail();
  const is12HourTime = (): boolean => props.timeFormat === '12h';

  const harnessName = (turn: HydratedTurn) =>
    props.session.harnesses().find((entry) => entry.harnessId === turn.harnessId)?.displayName ??
    turn.harnessId;
  const modelName = (turn: HydratedTurn): string =>
    turnModelName(props.session.harnesses(), turn, t('chat.composer.model.default'));
  const profiles = useContext(ProfileSessionContext);
  const profileName = (id: string): string | undefined =>
    profiles?.list().find((profile) => profile.id === id)?.name;
  /** The profile a turn was written in, when the turn before it was written in another one. */
  const newProfile = (
    previous: HydratedTurn | undefined,
    turn: HydratedTurn,
  ): string | undefined => {
    if (!previous || previous.profile === turn.profile) return undefined;
    const here = profiles?.open()?.id;
    const now = turn.profile ?? here;
    return now === (previous.profile ?? here) ? undefined : now;
  };
  const harnessLabel = (id: string): string =>
    props.session.harnesses().find((entry) => entry.harnessId === id)?.displayName ?? id;
  const duration = (elapsed: number) =>
    t('chat.timeline.duration', { seconds: (elapsed / 1000).toFixed(1) });

  const turns = (): readonly HydratedTurn[] => props.session.activeThread()?.turns ?? [];
  /**
   * The plan the turn's thinking block lists. The composer docks the latest turn's plan while that turn runs
   * or has steps left, so the timeline leaves it out there and keeps it only in finished history.
   */
  const inlinePlan = (turn: HydratedTurn): HydratedTurn['plan'] => {
    if (turns().at(-1)?.turnId !== turn.turnId) return turn.plan;
    const docked =
      turn.status === 'open' || turn.plan.some((entry) => entry.status !== 'completed');
    return docked ? [] : turn.plan;
  };
  const continuationPromptPort: SubagentPromptPort = {
    activeThreadId: () => props.session.activeThreadId(),
    isTurnRunning: () => turns().some((entry) => entry.status === 'open'),
    currentDraft: () => props.session.currentDraft(),
    updateCurrentDraft: (updater) => props.session.updateCurrentDraft(updater),
    updateDraftForThread: (threadId, updater) => {
      if (props.session.updateDraftForThread) {
        props.session.updateDraftForThread(threadId, updater);
      } else {
        props.session.updateCurrentDraft(updater);
      }
    },
    sendCurrentDraft: async () => {
      await props.session.sendCurrentDraft();
    },
    sendMidStream: (_mode, prompt) => props.session.sendMidStream('queue', prompt),
  };
  let continuationChain: Promise<void> = Promise.resolve();
  const enqueueContinuation = (
    sourceThreadId: string,
    message: string,
    context?: Readonly<Record<string, unknown>>,
  ): Promise<void> => {
    const run = continuationChain
      .catch(() => undefined)
      .then(async () => {
        if (props.session.activeThreadId() !== sourceThreadId) return;
        let prompt = message;
        if (context) {
          const extraEntries = Object.entries(context).filter(
            ([k, v]) => k !== 'message' && k !== 'component' && v !== undefined,
          );
          if (extraEntries.length > 0) {
            const extraObj = Object.fromEntries(extraEntries);
            prompt = `${message}\n\nContext: ${JSON.stringify(extraObj)}`;
          }
        }
        await sendSubagentPrompt(continuationPromptPort, prompt);
      });
    continuationChain = run;
    return run;
  };
  // Hydration refreshes snapshots during streaming. A projection reconciles each answer by `turnId`,
  // so every turn keeps its DOM and disclosure state, without writing a store from a render effect.
  const rendered = createProjection<{ turns: readonly HydratedTurn[] }>(
    () => ({ turns: turns() }),
    null,
    { key: 'turnId' },
  );
  const toolTurnIds = createMemo(
    () =>
      new Set(
        rendered.turns
          .filter((turn) => turn.activity.some((item) => item.kind === 'tool'))
          .map((turn) => turn.turnId),
      ),
  );
  const [throughput, setThroughput] = createSignal<number>();
  let sample: { turnId: string; length: number; at: number } | undefined;

  const virtualizer = createVirtualizer<HTMLElement, HTMLElement>({
    get count() {
      return rendered.turns.length;
    },
    getScrollElement: () => scrollEl ?? null,
    estimateSize: () => VIRTUAL_ESTIMATED_TURN_HEIGHT,
    gap: VIRTUAL_ROW_GAP,
    overscan: VIRTUAL_OVERSCAN,
    initialRect: {
      width: VIRTUAL_VIEWPORT_FALLBACK_WIDTH,
      height: VIRTUAL_VIEWPORT_FALLBACK_HEIGHT,
    },
    getItemKey: (index) => rendered.turns[index]?.turnId ?? index,
    measureElement: (element) => {
      const measured = element.getBoundingClientRect().height;
      return measured > 0 ? measured : VIRTUAL_ESTIMATED_TURN_HEIGHT;
    },
    observeElementRect: (instance, cb) => {
      const element = instance.scrollElement;
      if (!element) return;
      return observeTimelineElementRect(element, cb);
    },
  });

  // A tool turn can only host its pending approvals inline while its row is mounted in the
  // virtualizer window. Offscreen tool turns must fall back to the always-mounted gate.
  const mountedToolTurnIds = createMemo(() => {
    const toolIds = toolTurnIds();
    const mounted = new Set<string>();
    for (const virtualRow of virtualizer.getVirtualItems()) {
      const turnId = rendered.turns[virtualRow.index]?.turnId;
      if (turnId && toolIds.has(turnId)) mounted.add(turnId);
    }
    return mounted;
  });
  const unattachedApprovals = createMemo(() =>
    props.session.pendingApprovals().filter((item) => !mountedToolTurnIds().has(item.turnId)),
  );

  let cancelSmoothScroll: (() => void) | undefined;
  const rowResizeObserver =
    typeof ResizeObserver === 'function'
      ? new ResizeObserver((entries) => {
          for (const entry of entries) {
            const target = entry.target as HTMLElement;
            if (target.isConnected) virtualizer.measureElement(target);
          }
        })
      : null;

  onCleanup(() => {
    rowResizeObserver?.disconnect();
    cancelSmoothScroll?.();
    cancelSmoothScroll = undefined;
  });

  const scrollToTail = (options?: { readonly smooth?: boolean }): void => {
    if (!scrollEl) return;
    cancelSmoothScroll?.();
    cancelSmoothScroll = undefined;
    const targetTop = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
    if (
      !options?.smooth ||
      !canAnimate(scrollEl) ||
      typeof requestAnimationFrame !== 'function' ||
      Math.abs(scrollEl.scrollTop - targetTop) < 2
    ) {
      scrollEl.scrollTop = scrollEl.scrollHeight;
      return;
    }

    const node = scrollEl;
    const startTop = node.scrollTop;
    const durationMs = 360 * motionTimeScale();
    const startTime = performance.now();
    let rafId = 0;

    const stop = (): void => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = 0;
      for (const ev of ['wheel', 'pointerdown', 'touchstart', 'keydown'] as const) {
        node.removeEventListener(ev, stop);
      }
      if (cancelSmoothScroll === stop) cancelSmoothScroll = undefined;
    };
    cancelSmoothScroll = stop;
    for (const ev of ['wheel', 'pointerdown', 'touchstart', 'keydown'] as const) {
      node.addEventListener(ev, stop, { passive: true });
    }

    const step = (nowMs: number): void => {
      if (cancelSmoothScroll !== stop) return;
      const t = Math.min(1, Math.max(0, (nowMs - startTime) / durationMs));
      const eased = 1 - (1 - t) ** 4;
      const latestTarget = Math.max(0, node.scrollHeight - node.clientHeight);
      node.scrollTop = startTop + (latestTarget - startTop) * eased;
      if (t < 1) {
        rafId = requestAnimationFrame(step);
      } else {
        node.scrollTop = node.scrollHeight;
        stop();
      }
    };
    rafId = requestAnimationFrame(step);
  };

  let lastThreadId: string | null = null;
  createEffect(
    () => props.session.activeThread()?.threadId ?? null,
    (threadId) => {
      if (threadId !== lastThreadId) {
        lastThreadId = threadId;
        wasAtTail = true;
        setShowJumpToNew(false);
      }
    },
  );

  const handleScroll = (): void => {
    if (!scrollEl) return;
    const distanceFromBottom = scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight;
    wasAtTail = distanceFromBottom <= 24;
    if (wasAtTail && showJumpToNew()) {
      setShowJumpToNew(false);
    } else if (
      !wasAtTail &&
      rendered.turns.length > 0 &&
      scrollEl.scrollHeight > scrollEl.clientHeight + 24
    ) {
      setShowJumpToNew(true);
    }
  };

  // The live Compacting block grows the scroll height without touching turns or the virtual
  // track, so follow it on its own: keep the tail in view when the reader was already there.
  createEffect(
    () => ({
      compacting: props.session.compactionInProgress?.() ?? null,
      follow: shouldFollowStreaming(),
    }),
    ({ compacting, follow }) => {
      if (!compacting || !follow || !scrollEl || !wasAtTail) return;
      requestAnimationFrame(() => {
        if (wasAtTail && shouldFollowStreaming()) scrollToTail();
      });
    },
  );

  createEffect(
    // Fresh object: re-run on every stream/layout pulse, even when the derived values are equal.
    () => ({
      list: turns(),
      live: props.session.streamingTextByTurn(),
      totalSize: virtualizer.getTotalSize(),
      follow: shouldFollowStreaming(),
      liveStatus: t('chat.timeline.liveStatus'),
    }),
    ({ list, live, totalSize, follow, liveStatus }) => {
      const open = list.find((item) => item.status === 'open');
      const length = open ? (live[open.turnId] ?? open.assistantText).length : 0;
      if (open && length > 0) {
        setLiveStatusAnnouncement(liveStatus);
        const now = performance.now();
        if (!sample || sample.turnId !== open.turnId || sample.length > length) {
          sample = { turnId: open.turnId, length, at: now };
          setThroughput(undefined);
        } else if (length > sample.length && now > sample.at) {
          // Display deltas are text, not tokenizer output; estimate from observed growth.
          setThroughput(
            Math.max(1, Math.round(((length - sample.length) * 250) / (now - sample.at))),
          );
          sample = { turnId: open.turnId, length, at: now };
        }
      } else {
        sample = undefined;
        setThroughput(undefined);
      }
      if (!scrollEl) return;
      void totalSize;
      const canScroll = scrollEl.scrollHeight > scrollEl.clientHeight + 24;
      if (wasAtTail && follow) {
        scrollToTail();
        setShowJumpToNew(false);
      } else if (list.length > 0 && canScroll && (!wasAtTail || Boolean(open))) {
        setShowJumpToNew(true);
      } else if (!canScroll) {
        setShowJumpToNew(false);
      }
    },
  );

  const effectiveReplyText = (turn: HydratedTurn): string => {
    if (turn.status === 'open') {
      return props.session.streamingTextByTurn()[turn.turnId] ?? turn.assistantText;
    }
    return turn.assistantText;
  };

  const effectiveThoughtText = (turn: HydratedTurn): string => {
    if (turn.status === 'open') {
      return props.session.streamingReasoningByTurn?.()[turn.turnId] ?? turn.thoughtText;
    }
    return turn.thoughtText;
  };

  const isGitWorkflowTurn = (turn: HydratedTurn): boolean => {
    const worktree = props.workspaceSession?.activeWorktreePath();
    if (!worktree) return false;
    const path = worktree.replace(/\\/g, '/').replace(/\/+$/, '') || '/';
    return turn.activity.some(
      (item) => item.kind === 'tool' && item.command && gitCommandWorktree(item.command) === path,
    );
  };

  const formatCommitAge = (dateIso: string): string => {
    const ms = Date.parse(dateIso);
    if (!Number.isFinite(ms)) return '';
    const s = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (s < 60) return 'now';
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}m`;
    const h = Math.floor(m / 60);
    if (h < 24) return `${h}h`;
    return `${Math.floor(h / 24)}d`;
  };

  const inlineGitGraphItems = createMemo((): readonly CommitGraphItem[] =>
    (props.workspaceSession?.commits() ?? []).slice(0, 7).map((c) => ({
      id: c.oid,
      shortId: c.shortOid,
      title: c.subject,
      author: c.author,
      timeLabel: formatCommitAge(c.dateIso),
      parents: c.parents,
      refs: c.refs,
    })),
  );

  const handleCopyError = (turnId: string, message: string): void => {
    copyFeedback.copy(`error:${turnId}`, message);
  };

  const handleCopy = (turn: HydratedTurn, text: string): void => {
    copyFeedback.copy(`reply:${turn.turnId}`, text);
  };

  return (
    <div class="flex-1 min-h-0 flex flex-col relative overflow-hidden">
      <div class="sr-only" aria-live="polite">
        {liveStatusAnnouncement()}
      </div>
      <div class="sr-only" role="status" aria-live="polite">
        <Show when={copyFeedback.copiedKey()} keyed>
          {(key) => (
            <span data-copied-turn={key.startsWith('reply:') ? key.slice(6) : undefined}>
              {t('chat.timeline.copied')}
            </span>
          )}
        </Show>
      </div>

      <SmartScrollArea
        class="flex-1 min-h-0"
        viewportClass="ura-chat-feed"
        viewportRef={(el) => {
          scrollEl = el;
        }}
        onScroll={handleScroll}
        watch={() => [
          rendered.turns.length,
          virtualizer.getTotalSize(),
          props.pendingSteers?.length ?? 0,
        ]}
        afterViewport={<PassageToolbar session={props.session} viewport={() => scrollEl} />}
      >
        <div class="ura-chat-column ura-chat-log">
          <Show when={unattachedApprovals().length > 0}>
            <InlineBlockHost<ApprovalGatePayload>
              id="pending-approvals"
              kind="approval-gate"
              registry={activeRegistry()}
              payload={{
                items: unattachedApprovals(),
                asksEveryTime: props.session.permission() === 'always',
                onRespond: (requestId, decision) => {
                  void props.session.respondToApproval(requestId, decision);
                },
              }}
            />
          </Show>

          <Show
            when={rendered.turns.length > 0}
            fallback={
              <div class="flex-1 min-h-0 flex flex-col items-center justify-center text-center gap-2 text-body text-fg-muted w-full">
                {t('chat.timeline.empty')}
              </div>
            }
          >
            <div
              data-virtualized-timeline="true"
              style={buildVirtualTrackStyle(virtualizer.getTotalSize())}
            >
              <For each={virtualizer.getVirtualItems()}>
                {(virtualRow) => {
                  const turn = () => rendered.turns[virtualRow.index];
                  return (
                    <Show when={turn()} keyed>
                      {(currentTurn) => {
                        const replyText = () => effectiveReplyText(currentTurn);
                        const isUserExpanded = () =>
                          Boolean(expandedUserTurns()[currentTurn.turnId]);
                        const splitByteEnd = () => new TextEncoder().encode(replyText()).length;
                        const isHighlighted = () =>
                          props.session.highlightedAnchor()?.messageId === currentTurn.turnId;
                        const awaitingApproval = () =>
                          props.session
                            .pendingApprovals()
                            .some((item) => item.turnId === currentTurn.turnId);
                        const live = () => currentTurn.status === 'open' && !awaitingApproval();
                        const hasInProgressTool = () =>
                          currentTurn.activity.some(
                            (item) => item.kind === 'tool' && item.status === 'in_progress',
                          );
                        const paced = createTurnPacing({
                          activity: () => currentTurn.activity,
                          thoughtText: () => effectiveThoughtText(currentTurn),
                          replyText,
                          open: () => currentTurn.status === 'open',
                          instant: () =>
                            awaitingApproval() ||
                            (currentTurn.status !== 'open' && currentTurn.status !== 'completed'),
                        });
                        const replyWaiting = () => Boolean(replyText()) && !paced.replyText();
                        const thinkingLive = () =>
                          replyWaiting() ||
                          (currentTurn.status === 'open' && (!replyText() || hasInProgressTool()));
                        const outputTools = () =>
                          currentTurn.tools.filter(
                            (tool) =>
                              !['search', 'fetch', 'read', 'think'].includes(tool.toolKind) &&
                              (tool.summary || tool.exitCode !== undefined) &&
                              !currentTurn.activity.some(
                                (item) =>
                                  item.kind === 'tool' && item.toolCallId === tool.toolCallId,
                              ),
                          );
                        const status = () =>
                          awaitingApproval()
                            ? 'approval'
                            : currentTurn.reason === 'adapter_failed'
                              ? 'failed'
                              : currentTurn.status;
                        const isCheckFix = (): boolean =>
                          currentTurn.prompt.startsWith(AUTO_VERIFY_PROMPT_PREFIX) &&
                          (turns()[virtualRow.index - 1]?.autoVerify ?? []).some(
                            (receipt) => receipt.willRetry === true,
                          );
                        const statusText = () => {
                          switch (status()) {
                            case 'approval':
                              return t('chat.timeline.status.approval');
                            case 'failed':
                              return t('chat.timeline.status.failed');
                            case 'stopped':
                              return currentTurn.needsReview
                                ? t('chat.timeline.status.needsReview')
                                : t('chat.timeline.status.stopped');
                            default:
                              return '';
                          }
                        };
                        // An imported turn has one time only, so how long it took is not known.
                        const elapsed = () =>
                          currentTurn.startedAt !== undefined &&
                          currentTurn.endedAt !== undefined &&
                          currentTurn.endedAt > currentTurn.startedAt
                            ? duration(currentTurn.endedAt - currentTurn.startedAt)
                            : undefined;
                        let assistantBody: HTMLDivElement | undefined;
                        const useWholePassage = (action: (anchor: PassageAnchor) => void) => {
                          const text = assistantBody ? getPassageText(assistantBody) : '';
                          const anchor = createPassageAnchor(text, 0, text.length, {
                            messageId: currentTurn.turnId,
                            revision: passageContentRevision(text),
                            partOrdinal: 0,
                          });
                          if (anchor) action(anchor);
                        };

                        let rowEl: HTMLDivElement | undefined;
                        onCleanup(() => {
                          if (rowEl) rowResizeObserver?.unobserve(rowEl);
                        });
                        return (
                          <div
                            data-index={virtualRow.index}
                            style={buildVirtualRowStyle(virtualRow.start)}
                            ref={(el) => {
                              rowEl = el;
                              queueMicrotask(() => {
                                if (el.isConnected) virtualizer.measureElement(el);
                              });
                              rowResizeObserver?.observe(el);
                            }}
                          >
                            <article
                              data-turn-id={currentTurn.turnId}
                              data-highlighted={isHighlighted() ? 'true' : 'false'}
                              class="flex flex-col gap-6 w-full"
                            >
                              <Show
                                when={newProfile(rendered.turns[virtualRow.index - 1], currentTurn)}
                              >
                                {(id) => <ProfileSwitchDivider name={profileName(id())} />}
                              </Show>
                              <Show
                                when={harnessSwitchBetween(
                                  rendered.turns[virtualRow.index - 1],
                                  currentTurn,
                                )}
                              >
                                {(change) => (
                                  <HarnessSwitchDivider
                                    fromId={change().fromId}
                                    fromLabel={harnessLabel(change().fromId)}
                                    toId={change().toId}
                                    toLabel={harnessLabel(change().toId)}
                                    handoff={change().handoff}
                                  />
                                )}
                              </Show>
                              {/* Usagii's own message about a failed check: the check's card above says it. */}
                              <Show when={!isCheckFix()}>
                                <UserPromptBubble
                                  turn={currentTurn}
                                  stickyHeader={isStickyUserHeader()}
                                  collapseLongMessages={shouldCollapseUser()}
                                  expanded={isUserExpanded()}
                                  is12HourTime={is12HourTime()}
                                  readImage={props.session.readImage}
                                  onToggleExpanded={() =>
                                    setExpandedUserTurns((prev) => ({
                                      ...prev,
                                      [currentTurn.turnId]: !prev[currentTurn.turnId],
                                    }))
                                  }
                                />
                              </Show>

                              <div class="ura-chat-assistant">
                                {(() => {
                                  const turnPendingApprovals = () =>
                                    mountedToolTurnIds().has(currentTurn.turnId)
                                      ? props.session
                                          .pendingApprovals()
                                          .filter((item) => item.turnId === currentTurn.turnId)
                                      : [];
                                  return (
                                    <Show
                                      when={
                                        currentTurn.activity.length ||
                                        inlinePlan(currentTurn).length ||
                                        effectiveThoughtText(currentTurn).length > 0 ||
                                        turnPendingApprovals().length > 0 ||
                                        (currentTurn.status === 'open' && !replyText())
                                      }
                                    >
                                      <InlineBlockHost<ReasoningPillPayload>
                                        id={`reasoning-${currentTurn.turnId}`}
                                        kind="reasoning-pill"
                                        registry={activeRegistry()}
                                        payload={{
                                          live: thinkingLive(),
                                          activity: paced.activity(),
                                          plan: inlinePlan(currentTurn),
                                          thoughtText: paced.thoughtText(),
                                          startedAt: currentTurn.startedAt,
                                          duration: currentTurn.reasoningDuration,
                                          pendingApprovals: turnPendingApprovals(),
                                          asksEveryTime: props.session.permission() === 'always',
                                          onRespondApproval: (requestId, decision) => {
                                            void props.session.respondToApproval(
                                              requestId,
                                              decision,
                                            );
                                          },
                                          onOpenFile: props.onOpenFile,
                                          onFetchToolOutput: props.session.fetchToolOutput,
                                        }}
                                      />
                                    </Show>
                                  );
                                })()}
                                <Show
                                  when={
                                    isGitWorkflowTurn(currentTurn) &&
                                    inlineGitGraphItems().length > 0
                                  }
                                >
                                  <InlineBlockHost<GitGraphBlockPayload>
                                    id={`git-graph-${currentTurn.turnId}`}
                                    kind="git-graph"
                                    registry={activeRegistry()}
                                    payload={{
                                      title:
                                        props.workspaceSession?.gitStatus()?.branch ??
                                        t('git.tabs.history'),
                                      statusLabel: live()
                                        ? t('chat.threads.runningBadge')
                                        : t('chat.timeline.status.completed'),
                                      statusTone: live() ? 'info' : 'success',
                                      items: inlineGitGraphItems(),
                                      onOpenGit: props.onOpenGit,
                                    }}
                                  />
                                </Show>

                                <Show when={outputTools().length > 0}>
                                  <div class="flex flex-col gap-2">
                                    <For each={outputTools()}>
                                      {(tool) => (
                                        <InlineBlockHost<InlineDiffPayload>
                                          id={`tool-${currentTurn.turnId}-${tool.toolCallId}`}
                                          kind="inline-diff"
                                          registry={activeRegistry()}
                                          payload={{
                                            toolCallId: tool.toolCallId,
                                            title: tool.title || undefined,
                                            summary: tool.summary,
                                            exitCode: tool.exitCode,
                                          }}
                                        />
                                      )}
                                    </For>
                                  </div>
                                </Show>

                                <MarkdownReplyBody
                                  ref={(el) => {
                                    assistantBody = el;
                                  }}
                                  turnId={currentTurn.turnId}
                                  text={paced.replyText()}
                                  isStreaming={currentTurn.status === 'open' || replyWaiting()}
                                  codeBlockAddon={codeRunAddonFor(currentTurn.turnId)}
                                />
                                <Show when={thinkingLive() && !awaitingApproval()}>
                                  <LiveStatusPill
                                    active
                                    label={formatModelThinkingLabel(
                                      t,
                                      modelName(currentTurn),
                                      currentTurn.turnId,
                                    )}
                                  />
                                </Show>
                                <Show when={chatDetail().showReplySpeed && live() && throughput()}>
                                  {(tps) => (
                                    <span class="ura-chat-tps">
                                      {t('chat.timeline.tps', { tps: tps() })}
                                    </span>
                                  )}
                                </Show>

                                {(() => {
                                  const genUiBlocks = () =>
                                    props.session.genUiBlocksForTurn?.(currentTurn.turnId) ??
                                    currentTurn.genUiBlocks ??
                                    [];
                                  return (
                                    <Show when={genUiBlocks().length > 0}>
                                      <div class="flex flex-col gap-3">
                                        {/* Keyed by blockId: a saved local patch replaces the block object, and remounting
                                            would reset the block's controls and focus. */}
                                        <For each={genUiBlocks()} keyed={(b) => b.blockId}>
                                          {(block) => (
                                            <InlineBlockHost<GenUiBlockPayload>
                                              id={`genui-${currentTurn.turnId}-${block().blockId}`}
                                              kind="genui-block"
                                              registry={activeRegistry()}
                                              payload={{
                                                get block() {
                                                  return block();
                                                },
                                                turnActive: currentTurn.status === 'open',
                                                get revisionPending() {
                                                  const editTurnId = block().revisingTurnId;
                                                  return (
                                                    editTurnId !== undefined &&
                                                    turns().some(
                                                      (t) =>
                                                        t.turnId === editTurnId &&
                                                        t.status === 'open',
                                                    )
                                                  );
                                                },
                                                onSubmit: async (value) => {
                                                  await props.session.submitUiInteraction?.({
                                                    turnId: currentTurn.turnId,
                                                    blockId: block().blockId,
                                                    value,
                                                  });
                                                },
                                                onLocalPatch: (patches) =>
                                                  props.session.dispatchUiLocalPatch?.({
                                                    threadId: block().threadId,
                                                    turnId: currentTurn.turnId,
                                                    blockId: block().blockId,
                                                    patches,
                                                  }),
                                                onRetryLocalSave: () =>
                                                  props.session.retryUiLocalSave?.({
                                                    threadId: block().threadId,
                                                    turnId: currentTurn.turnId,
                                                    blockId: block().blockId,
                                                  }),
                                                onQuote: props.onQuoteGenUiBlock
                                                  ? (req) => setActiveQuoteRequest(req)
                                                  : undefined,
                                                get mockPreviewBaseUrl() {
                                                  return props.mockPreviewBaseUrl ?? null;
                                                },
                                                onFixMockError: props.onQuoteGenUiBlock
                                                  ? (req) => {
                                                      props.onQuoteGenUiBlock?.({
                                                        id: `fix-${req.blockId}-${Date.now()}`,
                                                        blockId: req.blockId,
                                                        threadId: req.threadId,
                                                        kind: req.kind,
                                                        title: req.title,
                                                        comment: `Fix runtime error in mock: ${req.errorMessage}`,
                                                      });
                                                    }
                                                  : undefined,
                                                onContinueConversation: async (
                                                  message,
                                                  context,
                                                ) => {
                                                  await enqueueContinuation(
                                                    block().threadId,
                                                    message,
                                                    context,
                                                  );
                                                },
                                              }}
                                            />
                                          )}
                                        </For>
                                      </div>
                                    </Show>
                                  );
                                })()}

                                {/* Under the reply: checks run once the agent is done. */}
                                <Show when={(currentTurn.autoVerify?.length ?? 0) > 0}>
                                  <div class="flex flex-col gap-1">
                                    {/* `Index`: a receipt updating running → passed keeps its card mounted. */}
                                    <For keyed={false} each={currentTurn.autoVerify}>
                                      {(receipt) => (
                                        <InlineBlockHost<AutoVerifyReceiptPayload>
                                          id={`auto-verify-${currentTurn.turnId}-${receipt().attempt}`}
                                          kind="auto-verify-receipt"
                                          registry={activeRegistry()}
                                          payload={{
                                            ...receipt(),
                                            fixing:
                                              receipt().willRetry === true &&
                                              turns()[virtualRow.index + 1]?.status === 'open',
                                          }}
                                        />
                                      )}
                                    </For>
                                  </div>
                                </Show>
                                {(() => {
                                  const receipts = () =>
                                    props.mockPreviewReceiptsForTurn?.(currentTurn.turnId) ?? [];
                                  return (
                                    <Show when={receipts().length > 0}>
                                      <div class="mt-2.5 flex flex-wrap gap-2">
                                        <For each={receipts()} keyed={(r) => r.filePath}>
                                          {(receipt) => (
                                            <MockPreviewReceiptPill
                                              title={receipt().title}
                                              filePath={receipt().filePath}
                                              url={receipt().url}
                                              onOpen={(url, title) =>
                                                props.onOpenMockPreview?.(
                                                  resolveMockPreviewUrl(
                                                    url,
                                                    props.mockPreviewBaseUrl ?? null,
                                                  ),
                                                  title,
                                                )
                                              }
                                            />
                                          )}
                                        </For>
                                      </div>
                                    </Show>
                                  );
                                })()}

                                <Show
                                  when={
                                    currentTurn.errorMessage ||
                                    (currentTurn.status === 'stopped' &&
                                      currentTurn.needsReview &&
                                      !replyText().trim())
                                  }
                                >
                                  {(() => {
                                    const errorText = () =>
                                      currentTurn.errorMessage ??
                                      'This turn stopped before finishing — your API key or harness session may have expired. Check Settings → Providers or retry.';
                                    const isCopied = () =>
                                      copyFeedback.copiedKey() === `error:${currentTurn.turnId}`;
                                    return (
                                      <div class="ura-chat-turn-error" role="alert">
                                        <div class="ura-chat-turn-error-header">
                                          <div class="ura-chat-turn-error-title-group">
                                            <span
                                              class="ura-chat-turn-error-icon"
                                              aria-hidden="true"
                                            >
                                              <Info class="w-4 h-4 stroke-icon" />
                                            </span>
                                            <span class="ura-chat-turn-error-title">
                                              {currentTurn.status === 'stopped'
                                                ? t('chat.timeline.error.stopped')
                                                : t('chat.timeline.error.request')}
                                            </span>
                                          </div>
                                          <button
                                            type="button"
                                            class="ura-chat-turn-error-copy"
                                            aria-label={t('chat.timeline.error.copy')}
                                            onClick={() => {
                                              handleCopyError(currentTurn.turnId, errorText());
                                            }}
                                          >
                                            <Show
                                              when={isCopied()}
                                              fallback={
                                                <Copy
                                                  class="w-3 h-3 stroke-icon shrink-0"
                                                  aria-hidden="true"
                                                />
                                              }
                                            >
                                              <Check
                                                class="w-3 h-3 stroke-icon shrink-0"
                                                aria-hidden="true"
                                              />
                                            </Show>
                                            <span>
                                              {isCopied()
                                                ? t('chat.timeline.copied')
                                                : t('genui.copy')}
                                            </span>
                                          </button>
                                        </div>
                                        <p class="ura-chat-turn-error-message">{errorText()}</p>
                                        <Show
                                          when={
                                            currentTurn.status === 'stopped' || props.onOpenSettings
                                          }
                                        >
                                          <div class="ura-chat-turn-error-actions">
                                            <Show when={props.onOpenSettings}>
                                              {(openSettings) => (
                                                <button
                                                  type="button"
                                                  class="ura-chat-turn-error-action"
                                                  onClick={() => openSettings()()}
                                                >
                                                  <Settings
                                                    class="ura-chat-action-icon shrink-0"
                                                    aria-hidden="true"
                                                  />
                                                  <span>{t('chat.timeline.error.settings')}</span>
                                                </button>
                                              )}
                                            </Show>
                                            <Show when={currentTurn.status === 'stopped'}>
                                              <button
                                                type="button"
                                                class="ura-chat-turn-error-retry"
                                                onClick={() => {
                                                  void props.session.retryTurn(currentTurn.turnId);
                                                }}
                                              >
                                                <RefreshCw
                                                  class="ura-chat-action-icon shrink-0"
                                                  aria-hidden="true"
                                                />
                                                <span>{t('chat.timeline.retry')}</span>
                                              </button>
                                            </Show>
                                          </div>
                                        </Show>
                                      </div>
                                    );
                                  })()}
                                </Show>

                                <footer class="ura-chat-footer">
                                  <div class="ura-chat-meta" data-turn-meta={currentTurn.turnId}>
                                    <span class="ura-chat-meta-stack">
                                      <Show when={chatDetail().showReplyModel}>
                                        <span class="ura-chat-meta-field ura-chat-model">
                                          {modelName(currentTurn)}
                                        </span>
                                      </Show>
                                      <span class="ura-chat-meta-line">
                                        <Show
                                          when={
                                            chatDetail().showReplyModel && harnessName(currentTurn)
                                          }
                                        >
                                          {(name) => (
                                            <span class="ura-chat-harness">
                                              <HarnessIcon id={currentTurn.harnessId ?? ''} />
                                              {name()}
                                            </span>
                                          )}
                                        </Show>
                                        <Show
                                          when={
                                            chatDetail().showReplyModel &&
                                            currentTurn.effort &&
                                            currentTurn.effort !== 'default'
                                          }
                                        >
                                          <span class="ura-chat-effort">
                                            {t(
                                              effortMeta(currentTurn.effort ?? 'default').labelKey,
                                            )}
                                          </span>
                                        </Show>
                                        <Show
                                          when={Boolean(
                                            props.checkpointTurnIds?.has(currentTurn.turnId) ||
                                              props.hasCheckpoint?.(currentTurn.turnId),
                                          )}
                                        >
                                          <span
                                            class="ura-checkpoint-badge"
                                            role="img"
                                            data-checkpoint-badge={currentTurn.turnId}
                                            title={t('chat.timeline.checkpointBadge')}
                                            aria-label={t('chat.timeline.checkpointBadge')}
                                          >
                                            <Bookmark
                                              class="ura-checkpoint-badge-icon"
                                              aria-hidden="true"
                                            />
                                          </span>
                                        </Show>
                                        <Show when={statusText()}>
                                          {(text) => (
                                            <span class="ura-chat-status" data-status={status()}>
                                              <span class="ura-chat-meta-field">{text()}</span>
                                            </span>
                                          )}
                                        </Show>
                                      </span>
                                    </span>
                                  </div>

                                  <div class="ura-chat-footer-controls">
                                    <div class="ura-chat-rail">
                                      <Show when={chatDetail().showReplyTime && elapsed()}>
                                        {(time) => (
                                          <span class="ura-chat-meta-field ura-chat-time">
                                            {time()}
                                          </span>
                                        )}
                                      </Show>
                                      <div class="ura-chat-hover-actions">
                                        <Show when={currentTurn.status === 'stopped'}>
                                          <button
                                            type="button"
                                            class="ura-chat-quiet-action ura-chat-icon-action ura-chat-retry-action"
                                            aria-label={t('chat.timeline.retry')}
                                            data-tooltip={t('chat.timeline.retry')}
                                            onClick={() => {
                                              void props.session.retryTurn(currentTurn.turnId);
                                            }}
                                          >
                                            <RefreshCw
                                              class="ura-chat-action-icon shrink-0"
                                              aria-hidden="true"
                                            />
                                          </button>
                                        </Show>
                                        <Show
                                          when={
                                            // Settled turns (completed or stopped): a stopped turn may
                                            // have captured edits before it was stopped.
                                            currentTurn.status !== 'open' &&
                                            Boolean(props.onRewindTurn) &&
                                            // Rewind refuses (thread_busy) while any turn runs.
                                            !props.session
                                              .activeThread()
                                              ?.turns.some((turn) => turn.status === 'open') &&
                                            (!props.checkpointTurnIds && !props.hasCheckpoint
                                              ? true
                                              : Boolean(
                                                  props.checkpointTurnIds?.has(
                                                    currentTurn.turnId,
                                                  ) || props.hasCheckpoint?.(currentTurn.turnId),
                                                ))
                                          }
                                        >
                                          <button
                                            type="button"
                                            class="ura-chat-quiet-action ura-chat-icon-action"
                                            aria-label={t('chat.timeline.rewind')}
                                            aria-haspopup="dialog"
                                            data-tooltip={t('chat.timeline.rewindTooltip')}
                                            data-turn-rewind={currentTurn.turnId}
                                            onClick={() => {
                                              // Confirmation is owned by the caller (ModalHost).
                                              void props.onRewindTurn?.(currentTurn.turnId);
                                            }}
                                          >
                                            <History
                                              class="ura-chat-action-icon"
                                              aria-hidden="true"
                                            />
                                          </button>
                                        </Show>
                                        <Show when={showInlineAssistantActions()}>
                                          <button
                                            type="button"
                                            class="ura-chat-quiet-action ura-chat-icon-action"
                                            aria-label={t('chat.timeline.copy')}
                                            data-tooltip={t('chat.timeline.copy')}
                                            disabled={!replyText().trim()}
                                            onClick={() => {
                                              handleCopy(
                                                currentTurn,
                                                assistantBody
                                                  ? getPassageText(assistantBody)
                                                  : replyText(),
                                              );
                                            }}
                                          >
                                            <Show
                                              when={
                                                copyFeedback.copiedKey() ===
                                                `reply:${currentTurn.turnId}`
                                              }
                                              fallback={
                                                <Copy
                                                  class="ura-chat-action-icon"
                                                  aria-hidden="true"
                                                />
                                              }
                                            >
                                              <Check
                                                class="ura-chat-action-icon"
                                                aria-hidden="true"
                                              />
                                            </Show>
                                          </button>
                                        </Show>
                                        <Show
                                          when={showInlineAssistantActions() && replyText().trim()}
                                        >
                                          <button
                                            type="button"
                                            class="ura-chat-quiet-action ura-chat-icon-action"
                                            aria-label={t('chat.timeline.splitFromHere')}
                                            data-tooltip={t('chat.timeline.splitFromHere')}
                                            onClick={() => {
                                              void props.session.splitFromTurn(
                                                currentTurn.turnId,
                                                splitByteEnd(),
                                              );
                                            }}
                                          >
                                            <Split
                                              class="ura-chat-action-icon"
                                              aria-hidden="true"
                                            />
                                          </button>
                                          <GlassMenu
                                            placement="up"
                                            align="end"
                                            triggerClass="ura-chat-quiet-action ura-chat-icon-action"
                                            ariaLabel={t('chat.timeline.more')}
                                            tooltip={t('chat.timeline.more')}
                                            label={
                                              <Ellipsis
                                                class="ura-chat-action-icon"
                                                aria-hidden="true"
                                              />
                                            }
                                            items={[
                                              {
                                                id: 'comment',
                                                label: t('chat.passage.comment'),
                                                onSelect: () =>
                                                  useWholePassage(props.session.commentOnPassage),
                                              },
                                              {
                                                id: 'side-chat',
                                                label: t('chat.passage.byTheWay'),
                                                onSelect: () =>
                                                  useWholePassage(props.session.openSideChat),
                                              },
                                              {
                                                id: 'notes',
                                                label: t('chat.passage.addToNotes'),
                                                onSelect: () =>
                                                  useWholePassage(props.session.addPassageToNotes),
                                              },
                                              {
                                                id: 'helpful',
                                                label: t('chat.passage.thumbsUp'),
                                                onSelect: () =>
                                                  props.session.togglePassageThumbsUp(
                                                    currentTurn.turnId,
                                                  ),
                                              },
                                              {
                                                id: 'copy-source',
                                                label: t('chat.timeline.copyRaw'),
                                                onSelect: () =>
                                                  handleCopy(currentTurn, replyText()),
                                              },
                                            ]}
                                          />
                                        </Show>
                                      </div>
                                    </div>
                                  </div>
                                </footer>
                              </div>
                              <Show when={currentTurn.compaction}>
                                {(compaction) => (
                                  <CompactionDivider
                                    compaction={compaction()}
                                    onOpenSummary={
                                      props.onOpenCompactionSummary
                                        ? () =>
                                            props.onOpenCompactionSummary?.({
                                              kind: 'turn',
                                              turnId: currentTurn.turnId,
                                            })
                                        : undefined
                                    }
                                    summaryActive={(() => {
                                      const active = props.activeCompactionSummary;
                                      return (
                                        active?.kind === 'turn' &&
                                        active.turnId === currentTurn.turnId
                                      );
                                    })()}
                                  />
                                )}
                              </Show>
                            </article>
                          </div>
                        );
                      }}
                    </Show>
                  );
                }}
              </For>
            </div>
            {/* Normal flow after the virtual track: inside it, absolutely positioned rows would
                overlap this block at y=0 and the track height would not count it. */}
            <Show when={props.session.compactionInProgress?.()}>
              {(compacting) => (
                <CompactingBlock
                  compaction={compacting()}
                  onOpenSummary={
                    props.onOpenCompactionSummary
                      ? () => props.onOpenCompactionSummary?.({ kind: 'live' })
                      : undefined
                  }
                  summaryActive={props.activeCompactionSummary?.kind === 'live'}
                />
              )}
            </Show>
            <PendingSteersList
              steers={props.pendingSteers ?? []}
              onEditSteer={props.onEditSteer}
              onCancelSteer={props.onCancelSteer}
            />
          </Show>
        </div>
      </SmartScrollArea>

      <Show when={showPromptNavigator() && rendered.turns.length > 1}>
        <PromptNavigator
          turns={rendered.turns}
          onJumpToIndex={(index) =>
            virtualizer.scrollToIndex(index, {
              align: 'start',
              behavior: isInstantMotion() ? 'auto' : 'smooth',
            })
          }
        />
      </Show>

      <Show when={showJumpToNew()}>
        <button
          type="button"
          class="ura-chat-jump-btn"
          aria-label={t('chat.timeline.newOutput')}
          data-tooltip={t('chat.timeline.newOutput')}
          onClick={() => {
            scrollToTail({ smooth: true });
            wasAtTail = true;
            setShowJumpToNew(false);
          }}
        >
          <ArrowDown class="w-4 h-4" aria-hidden="true" />
        </button>
      </Show>
      <GenUiQuotePopover
        request={activeQuoteRequest()}
        onClose={() => setActiveQuoteRequest(null)}
        onCommit={(ref) => props.onQuoteGenUiBlock?.(ref)}
      />
    </div>
  );
}
