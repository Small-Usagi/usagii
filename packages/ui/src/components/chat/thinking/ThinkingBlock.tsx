import type { JSX } from '@solidjs/web';
import type { PendingApprovalItem, ToolOutputRef } from '@usagii/shared';
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  Match,
  Show,
  Switch,
} from 'solid-js';
import type { HydratedActivity, HydratedPlanEntry } from '../../../lib/chat-session';
import { cn } from '../../../lib/cn';
import { Button } from '../../../primitives/controls/Button';
import {
  BrainIcon,
  Check,
  ChevronRight,
  File,
  FileTypeIcon,
  Globe,
  Pencil,
  ShieldAlert,
  Terminal,
  Wrench,
} from '../../../primitives/icon';
import {
  Collapse,
  OrbitalIconSpinner,
  ShimmerText,
  StreamingText,
} from '../../../primitives/motion';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { useChatDetail } from '../chat-detail';
import { SettingsChangeView, settingsChangeTitle } from '../SettingsChangeView';
import { CommandDetail, ToolCard } from './ToolCard';
import {
  groupActivityRuns,
  groupThoughtChapters,
  mapThinkingSteps,
  mergeLiveThought,
  type ThinkingChapter,
  type ThinkingStep,
  visibleThinkingChips,
} from './thinking-steps';

export type ThinkingApprovalDecision = 'allow_once' | 'allow_tool_in_thread' | 'reject_once';

interface ThinkingBlockProps {
  readonly live: boolean;
  readonly activity: readonly HydratedActivity[];
  readonly plan: readonly HydratedPlanEntry[];
  readonly thoughtText: string;
  readonly startedAt?: number;
  readonly duration?: number;
  readonly pendingApprovals?: readonly PendingApprovalItem[];
  readonly onRespondApproval?: (requestId: string, decision: ThinkingApprovalDecision) => void;
  /** Permission "Ask every time": no answer is remembered, so none is offered. */
  readonly asksEveryTime?: boolean;
  readonly onOpenFile?: (path: string) => void;
  readonly onFetchToolOutput?: (ref: ToolOutputRef) => Promise<string | undefined>;
}

function formatStepDuration(ms: number): string {
  return `${Math.max(0.1, ms / 1000).toFixed(1)}s`;
}

/** One block of the turn: a run of activity, plus the plan or approvals it hosts. */
interface TurnBlock {
  readonly kind: 'thought' | 'tool';
  readonly steps: readonly ThinkingStep[];
  readonly active: boolean;
  readonly startedAt?: number;
  readonly endedAt?: number;
  readonly duration?: number;
  readonly approvals: readonly PendingApprovalItem[];
}

const NO_APPROVALS: readonly PendingApprovalItem[] = [];

/** Draws a turn's thinking and tool calls as separate blocks, in the order they happened. */
export function ThinkingBlock(props: ThinkingBlockProps): JSX.Element {
  const blocks = createMemo((): readonly TurnBlock[] => {
    const activity = mergeLiveThought(props.activity, props.thoughtText);
    const approvals = props.pendingApprovals ?? NO_APPROVALS;
    const runs = groupActivityRuns(activity);
    const running = (status: string) =>
      runs.findLastIndex((run) =>
        run.items.some((item) => item.kind === 'tool' && item.status === status),
      );
    const inProgress = running('in_progress');
    const activeToolRun = inProgress >= 0 ? inProgress : running('pending');

    // The plan sits with the newest thinking.
    const planIndex = runs.findLastIndex((run) => run.kind === 'thought');
    // An approval goes to the newest tool block, or starts one when its tool call is not listed yet.
    const lastToolRun = runs.findLastIndex((run) => run.kind === 'tool');
    const unlisted = approvals.some(
      (approval) =>
        !activity.some((item) => item.kind === 'tool' && item.toolCallId === approval.toolCallId),
    );
    const approvalIndex =
      approvals.length === 0
        ? -1
        : lastToolRun < 0 || (unlisted && lastToolRun !== runs.length - 1)
          ? runs.length
          : lastToolRun;

    const out = runs.map((run, index): TurnBlock => {
      const newest = index === runs.length - 1;
      const active =
        props.live &&
        (run.kind === 'tool' ? index === activeToolRun : newest && approvals.length === 0);
      return {
        kind: run.kind,
        steps: mapThinkingSteps(run.items, index === planIndex ? props.plan : [], active),
        active: active || index === approvalIndex,
        startedAt:
          index === 0 && run.kind === 'thought'
            ? (props.startedAt ?? run.startedAt)
            : run.startedAt,
        endedAt: run.endedAt,
        duration: runs.length === 1 && !props.live ? props.duration : undefined,
        approvals: index === approvalIndex ? approvals : NO_APPROVALS,
      };
    });
    if (planIndex < 0 && props.plan.length > 0) {
      out.push({
        kind: 'thought',
        steps: mapThinkingSteps([], props.plan, false),
        active: false,
        approvals: NO_APPROVALS,
      });
    }
    if (approvalIndex >= 0 && approvalIndex === runs.length) {
      out.push({ kind: 'tool', steps: [], active: true, approvals });
    }
    if (out.length === 0) {
      out.push({
        kind: 'thought',
        steps: [],
        active: props.live,
        startedAt: props.startedAt,
        duration: props.duration,
        approvals: NO_APPROVALS,
      });
    }
    return out;
  });

  return (
    <div
      class="ura-thinking-stack"
      data-live={props.live}
      aria-busy={props.live ? 'true' : undefined}
    >
      {/* By position: blocks are only ever added at the end, so each keeps its open state. */}
      <For keyed={false} each={blocks()}>
        {(block) => (
          <Show when={block().kind === 'tool'} fallback={<ThoughtDisclosure block={block()} />}>
            <ToolCallsCard
              block={block()}
              onRespondApproval={props.onRespondApproval}
              asksEveryTime={props.asksEveryTime}
              onOpenFile={props.onOpenFile}
              onFetchToolOutput={props.onFetchToolOutput}
            />
          </Show>
        )}
      </For>
    </div>
  );
}

/** What a block does by itself: closed (compact), open while it works (normal), open (verbose). */
function opensByItself(
  level: ReturnType<ReturnType<typeof useChatDetail>>['chatDetail'],
  active: boolean,
): boolean {
  return level === 'verbose' || (level === 'normal' && active);
}

/** Ticks while a block is active, then keeps its final time. */
function createBlockClock(block: () => TurnBlock) {
  const [now, setNow] = createSignal(Date.now());
  const [frozenElapsed, setFrozenElapsed] = createSignal<number>();
  createEffect(
    () => ({ active: block().active, started: block().startedAt }),
    ({ active, started }) => {
      if (!active || started === undefined) return undefined;
      const sample = () => {
        const current = Date.now();
        setNow(current);
        setFrozenElapsed(Math.max(0, current - started));
      };
      sample();
      const timer = setInterval(sample, 1000);
      return () => clearInterval(timer);
    },
  );
  const seconds = createMemo(() => {
    const { active, startedAt, endedAt, duration } = block();
    if (active) {
      return startedAt === undefined
        ? undefined
        : Math.floor(Math.max(0, now() - startedAt) / 1000);
    }
    const ms =
      duration ??
      (startedAt !== undefined && endedAt !== undefined && endedAt > startedAt
        ? endedAt - startedAt
        : frozenElapsed());
    return ms === undefined ? undefined : Math.max(1, Math.round(ms / 1000));
  });
  return { now, seconds };
}

function ThoughtDisclosure(props: { readonly block: TurnBlock }): JSX.Element {
  const t = usePrimitiveTranslate();
  const id = createUniqueId();
  const detail = useChatDetail();
  const [override, setOverride] = createSignal<boolean>();
  const [showFullTrail, setShowFullTrail] = createSignal(false);
  const { seconds } = createBlockClock(() => props.block);

  const thoughtSteps = () => props.block.steps;
  const thoughtChapters = createMemo(() => groupThoughtChapters(thoughtSteps()));
  const thoughtActive = createMemo(() => props.block.active);
  const canCapTrail = createMemo(
    () => !thoughtActive() && detail().chatDetail !== 'verbose' && thoughtSteps().length > 4,
  );
  const expanded = () => override() ?? opensByItself(detail().chatDetail, thoughtActive());

  const firstThoughtPreview = createMemo(() => {
    const first = thoughtSteps().find((s) => s.kind === 'thought');
    const raw = first?.detail ?? first?.text ?? '';
    return raw.replace(/\s+/g, ' ').trim();
  });
  const labelText = () => t(thoughtActive() ? 'chat.thinking.live' : 'chat.thinking.done');

  return (
    <div
      class="ura-thinking"
      data-live={thoughtActive() ? 'true' : 'false'}
      data-expanded={expanded() ? 'true' : 'false'}
    >
      <button
        type="button"
        class="ura-thinking-header"
        aria-expanded={expanded() ? 'true' : 'false'}
        aria-controls={id}
        onClick={() => setOverride(!expanded())}
      >
        <OrbitalIconSpinner active={thoughtActive()}>
          <BrainIcon class="ura-thinking-icon stroke-icon size-3.5 shrink-0" aria-hidden="true" />
        </OrbitalIconSpinner>
        <span
          class="ura-thinking-label ura-shimmer-text"
          data-text={labelText()}
          data-shimmer={thoughtActive() ? 'true' : undefined}
        >
          {labelText()}
        </span>
        <Show when={seconds() !== undefined}>
          <span class="ura-thinking-time">
            {t('chat.thinking.seconds', { seconds: seconds() ?? 0 })}
          </span>
        </Show>
        <Show when={!expanded() && firstThoughtPreview()}>
          {(preview) => <span class="ura-thinking-preview">{preview()}</span>}
        </Show>
        <ChevronRight class="ura-thinking-chevron size-4 shrink-0" aria-hidden="true" />
      </button>
      <Collapse id={id} open={expanded()}>
        <Show when={thoughtSteps().length > 0}>
          <div class="flow-root">
            <div
              class="ura-thinking-trail-wrap smart-scroll"
              data-capped={canCapTrail() && !showFullTrail() ? 'true' : 'false'}
            >
              <ol class="ura-thinking-steps">
                {/* By position: chapters only grow, and a new row would replay its text from the start. */}
                <For keyed={false} each={thoughtChapters()}>
                  {(chapter) => <ThinkingChapterRow chapter={chapter()} live={thoughtActive()} />}
                </For>
              </ol>
            </div>
            <Show when={canCapTrail()}>
              <button
                type="button"
                class="ura-thinking-quiet ura-thinking-trail-toggle"
                aria-expanded={showFullTrail() ? 'true' : 'false'}
                onClick={() => setShowFullTrail((prev) => !prev)}
              >
                {t(showFullTrail() ? 'chat.thinking.hideRaw' : 'chat.thinking.showRaw')}
              </button>
            </Show>
          </div>
        </Show>
      </Collapse>
    </div>
  );
}

function ToolCallsCard(props: {
  readonly block: TurnBlock;
  readonly onRespondApproval?: ThinkingBlockProps['onRespondApproval'];
  readonly asksEveryTime?: boolean;
  readonly onOpenFile?: ThinkingBlockProps['onOpenFile'];
  readonly onFetchToolOutput?: ThinkingBlockProps['onFetchToolOutput'];
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const detail = useChatDetail();
  const [toolsOverride, setToolsOverride] = createSignal<boolean>();
  const { now, seconds } = createBlockClock(() => props.block);

  const allToolSteps = () => props.block.steps;
  const pendingApprovals = () => props.block.approvals;
  const toolsById = createMemo(() => new Map(allToolSteps().map((step) => [step.id, step])));
  const toolStepIds = createMemo(() => [...toolsById().keys()]);
  const toolCallCount = createMemo(() =>
    allToolSteps().reduce((count, step) => count + (step.toolCallCount ?? 0), 0),
  );
  const allDistinctKinds = createMemo(() => [...new Set(allToolSteps().map((step) => step.kind))]);
  const visibleToolKinds = createMemo(() => allDistinctKinds().slice(0, 3));
  const overflowToolKinds = createMemo(() => Math.max(0, allDistinctKinds().length - 3));
  const anyToolActive = createMemo(() => props.block.active);
  const toolsExpanded = () =>
    toolsOverride() ??
    (pendingApprovals().length > 0 || opensByItself(detail().chatDetail, anyToolActive()));

  // A brand-new pending approval must reveal the approval controls even when the
  // user had manually collapsed the tool card. Remember which approvals we have
  // already surfaced so re-renders with the same IDs never re-expand the card
  // against the user's choice, and prune IDs for approvals that have resolved so
  // future approvals (including a reused ID) behave cleanly.
  const seenApprovalIds = new Set<string>();
  createEffect(
    () => pendingApprovals().map((item) => item.requestId),
    (requestIds) => {
      const currentIds = new Set(requestIds);
      for (const id of seenApprovalIds) {
        if (!currentIds.has(id)) seenApprovalIds.delete(id);
      }
      let hasNewApproval = false;
      for (const id of currentIds) {
        if (!seenApprovalIds.has(id)) {
          seenApprovalIds.add(id);
          hasNewApproval = true;
        }
      }
      if (hasNewApproval) setToolsOverride(undefined);
    },
  );

  const toolsSummaryLabel = () => {
    if (pendingApprovals().length > 0) return t('chat.timeline.status.approval');
    const count = toolCallCount();
    if (anyToolActive()) {
      return count === 1
        ? t('chat.thinking.usingOneTool')
        : t('chat.thinking.usingTools', { count });
    }
    return count === 1 ? t('chat.thinking.usedOneTool') : t('chat.thinking.usedTools', { count });
  };

  return (
    <ToolCard
      icon={
        // One icon, so every label starts in the same column.
        <ToolKindIcon
          kind={visibleToolKinds().length === 1 ? (visibleToolKinds()[0] ?? 'other') : 'other'}
          class="size-3 shrink-0"
        />
      }
      label={toolsSummaryLabel()}
      note={
        <Show when={visibleToolKinds().length > 1}>
          <span class="ura-tool-kinds" aria-hidden="true">
            <For each={visibleToolKinds()}>
              {(kind) => <ToolKindIcon kind={kind} class="size-3 shrink-0" />}
            </For>
            <Show when={overflowToolKinds() > 0}>
              <span>+{overflowToolKinds()}</span>
            </Show>
          </span>
        </Show>
      }
      active={anyToolActive()}
      seconds={seconds()}
      status={<Check class="size-3 text-status-success-fg shrink-0" aria-hidden="true" />}
      open={toolsExpanded()}
      onToggle={() => setToolsOverride(!toolsExpanded())}
    >
      <Show when={toolStepIds().length > 0}>
        <ol class="ura-tool-group-list">
          <For each={toolStepIds()}>
            {(key) => (
              <Show when={toolsById().get(key)}>
                {(step) => (
                  <BorderlessToolRow
                    step={step()}
                    live={props.block.active}
                    now={now()}
                    onOpenFile={props.onOpenFile}
                    onFetchToolOutput={props.onFetchToolOutput}
                  />
                )}
              </Show>
            )}
          </For>
        </ol>
      </Show>

      <Show when={pendingApprovals().length > 0}>
        <section class="ura-tool-approvals" aria-label={t('chat.timeline.approvalHeading')}>
          <For each={pendingApprovals()}>
            {(item) => (
              <div data-pending-approval={item.requestId} class="ura-tool-approval-row">
                <div class="ura-tool-approval-info">
                  <ShieldAlert class="size-4 shrink-0 text-safety-warning-fg" aria-hidden="true" />
                  <span
                    class={cn(
                      'ura-tool-approval-title smart-scroll',
                      item.toolKind === 'execute' && 'font-code',
                    )}
                  >
                    {item.change ? settingsChangeTitle(t, item.change) : item.title}
                  </span>
                </div>
                <Show when={item.change}>
                  {(change) => <SettingsChangeView change={change()} />}
                </Show>
                <div class="ura-tool-approval-actions">
                  <Button
                    variant="destructive"
                    size="xs"
                    onClick={() => props.onRespondApproval?.(item.requestId, 'reject_once')}
                  >
                    {t('chat.timeline.approvalReject')}
                  </Button>
                  <Show when={!item.change && !props.asksEveryTime}>
                    <Button
                      variant="secondary"
                      size="xs"
                      onClick={() =>
                        props.onRespondApproval?.(item.requestId, 'allow_tool_in_thread')
                      }
                    >
                      {t('chat.timeline.approvalAllowThread')}
                    </Button>
                  </Show>
                  <Button
                    variant="primary"
                    size="xs"
                    onClick={() => props.onRespondApproval?.(item.requestId, 'allow_once')}
                  >
                    {t('chat.timeline.approvalAllowOnce')}
                  </Button>
                </div>
              </div>
            )}
          </For>
        </section>
      </Show>
    </ToolCard>
  );
}

function ToolKindIcon(props: { kind: ThinkingStep['kind']; class?: string }): JSX.Element {
  const cls = () => props.class ?? 'size-3 shrink-0';
  return (
    <Switch fallback={<Wrench class={cls()} aria-hidden="true" />}>
      <Match when={props.kind === 'search'}>
        <Globe class={cls()} aria-hidden="true" />
      </Match>
      <Match when={props.kind === 'read'}>
        <File class={cls()} aria-hidden="true" />
      </Match>
      <Match when={props.kind === 'edit'}>
        <Pencil class={cls()} aria-hidden="true" />
      </Match>
      <Match when={props.kind === 'execute'}>
        <Terminal class={cls()} aria-hidden="true" />
      </Match>
    </Switch>
  );
}

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  const trimDecimal = (value: number): string => String(Number.parseFloat(value.toFixed(1)));
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${trimDecimal(bytes / 1024)} KB`;
  return `${trimDecimal(bytes / (1024 * 1024))} MB`;
}

function utf8ByteLength(text: string): number {
  try {
    return new TextEncoder().encode(text).length;
  } catch {
    return text.length;
  }
}

interface RefFullOutputState {
  readonly open: boolean;
  readonly loading: boolean;
  readonly fetched?: string;
  readonly failed: boolean;
  readonly errorMessage?: string;
}

const DEFAULT_REF_STATE: RefFullOutputState = { open: false, loading: false, failed: false };

/**
 * Quiet ghost toggles under a tool row's summary `<pre>` that lazily reveal
 * full outputs in second `<pre>`s (variant A). An inline `fullOutput` that
 * differs from `summary` renders immediately; each entry of `outputRefs`
 * (falling back to the singular `outputRef`) gets its own toggle, fetched via
 * `onFetchToolOutput` only on click, cached per digest, and toggled
 * independently. Blocks stack in ref order after the summary `<pre>`.
 */
function FullOutputBlock(props: {
  readonly step: ThinkingStep;
  readonly onFetchToolOutput?: (ref: ToolOutputRef) => Promise<string | undefined>;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const preId = createUniqueId();
  const [inlineOpen, setInlineOpen] = createSignal(false);
  const [refStates, setRefStates] = createSignal<Readonly<Record<string, RefFullOutputState>>>({});

  const refs = (): readonly ToolOutputRef[] => {
    const step = props.step;
    const list = step.outputRefs?.length ? step.outputRefs : step.outputRef ? [step.outputRef] : [];
    const seen = new Set<string>();
    const deduped: ToolOutputRef[] = [];
    for (const ref of list) {
      if (seen.has(ref.digest)) continue;
      seen.add(ref.digest);
      deduped.push(ref);
    }
    return deduped;
  };

  const hasInlineFullOutput = (): boolean => {
    const step = props.step;
    return Boolean(step.fullOutput) && step.fullOutput !== step.summary;
  };
  const hasFullOutput = (): boolean => hasInlineFullOutput() || refs().length > 0;

  // Reset the revealed/cache state whenever the step identity or blob refs
  // change (a new inline output supersedes the previous refs and vice versa).
  let lastResetKey: string | undefined;
  createEffect(
    () => JSON.stringify([props.step.id, refs().map((ref) => ref.digest)]),
    (key) => {
      if (lastResetKey === key) return;
      lastResetKey = key;
      setInlineOpen(false);
      setRefStates({});
    },
  );

  const refState = (ref: ToolOutputRef): RefFullOutputState =>
    refStates()[ref.digest] ?? DEFAULT_REF_STATE;
  const patchRefState = (digest: string, patch: Partial<RefFullOutputState>): void => {
    setRefStates((prev) => ({
      ...prev,
      [digest]: { ...(prev[digest] ?? DEFAULT_REF_STATE), ...patch },
    }));
  };
  const isCurrentRef = (stepId: string, digest: string): boolean =>
    props.step.id === stepId && refs().some((ref) => ref.digest === digest);

  const handleRefToggle = async (ref: ToolOutputRef): Promise<void> => {
    const state = refState(ref);
    if (state.loading) return;
    if (state.open) {
      patchRefState(ref.digest, { open: false });
      return;
    }
    if (state.fetched !== undefined) {
      patchRefState(ref.digest, { open: true });
      return;
    }
    const stepId = props.step.id;
    const digest = ref.digest;
    // A retry click clears the previous failure before fetching again.
    patchRefState(digest, { failed: false, errorMessage: undefined });
    const fetcher = props.onFetchToolOutput;
    if (!fetcher) {
      console.error(`Failed to load full tool output for digest ${digest}: no fetcher available`);
      if (isCurrentRef(stepId, digest)) patchRefState(digest, { failed: true });
      return;
    }
    patchRefState(digest, { loading: true });
    try {
      const text = await fetcher(ref);
      // The ref changed (or row was reset) while fetching: drop the stale result.
      if (!isCurrentRef(stepId, digest)) return;
      if (text === undefined) {
        console.error(`Failed to load full tool output for digest ${digest}`);
        patchRefState(digest, { failed: true, errorMessage: undefined });
        return;
      }
      patchRefState(digest, {
        fetched: text,
        open: true,
        failed: false,
        errorMessage: undefined,
      });
    } catch (error) {
      console.error('Failed to load full tool output', error);
      if (isCurrentRef(stepId, digest)) {
        patchRefState(digest, {
          failed: true,
          errorMessage: error instanceof Error ? error.message : String(error),
        });
      }
    } finally {
      if (isCurrentRef(stepId, digest)) patchRefState(digest, { loading: false });
    }
  };

  const inlineLabel = (): string => {
    const base = t(inlineOpen() ? 'chat.thinking.hideFullOutput' : 'chat.thinking.showFullOutput');
    const size = props.step.fullOutput ? formatByteSize(utf8ByteLength(props.step.fullOutput)) : '';
    return size ? `${base} · ${size}` : base;
  };

  return (
    <Show when={hasFullOutput()}>
      <Show when={hasInlineFullOutput()}>
        <Button
          variant="ghost"
          size="xs"
          ariaExpanded={inlineOpen()}
          ariaControls={preId}
          onClick={() => {
            setInlineOpen((prev) => !prev);
          }}
        >
          <span>{inlineLabel()}</span>
        </Button>
        <Show when={inlineOpen() && props.step.fullOutput !== undefined}>
          <pre
            id={preId}
            class="ura-tool-output-pre m-0 max-w-full whitespace-pre-wrap break-words font-code text-caption text-fg-secondary"
          >
            {props.step.fullOutput}
          </pre>
        </Show>
      </Show>
      <For each={refs()}>
        {(ref) => {
          const state = () => refState(ref);
          const refPreId = `${preId}-${ref.digest.replace(/[^A-Za-z0-9_-]/g, '-')}`;
          const label = (): string => {
            const current = state();
            if (current.loading) return t('chat.thinking.loadingFullOutput');
            if (current.failed) return t('chat.thinking.fullOutputFailed');
            const base = t(
              current.open ? 'chat.thinking.hideFullOutput' : 'chat.thinking.showFullOutput',
            );
            const size = formatByteSize(ref.byteLength);
            return size ? `${base} · ${size}` : base;
          };
          return (
            <>
              <Button
                variant="ghost"
                size="xs"
                ariaExpanded={state().open}
                ariaControls={refPreId}
                disabled={state().loading}
                title={state().failed && state().errorMessage ? state().errorMessage : undefined}
                onClick={() => {
                  void handleRefToggle(ref);
                }}
              >
                <ShimmerText active={state().loading}>{label()}</ShimmerText>
              </Button>
              <Show when={state().open && state().fetched !== undefined}>
                <pre
                  id={refPreId}
                  class="ura-tool-output-pre m-0 max-w-full whitespace-pre-wrap break-words font-code text-caption text-fg-secondary"
                >
                  {state().fetched}
                </pre>
              </Show>
            </>
          );
        }}
      </For>
    </Show>
  );
}

function BorderlessToolRow(props: {
  readonly step: ThinkingStep;
  readonly live: boolean;
  /** Ticks once a second while the turn is live. */
  readonly now: number;
  readonly onOpenFile?: (path: string) => void;
  readonly onFetchToolOutput?: (ref: ToolOutputRef) => Promise<string | undefined>;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const detail = useChatDetail();
  const [openOverride, setOpenOverride] = createSignal<boolean>();
  const open = () => openOverride() ?? detail().chatDetail === 'verbose';
  const [allChips, setAllChips] = createSignal(false);
  const chips = createMemo(() => visibleThinkingChips(props.step.chips, allChips()));
  const isSingleFileRead = () =>
    props.step.kind === 'read' && props.step.count === 1 && Boolean(props.step.chips[0]?.label);
  const showChips = () => chips().chips.length > 0 && !isSingleFileRead();

  const titleParts = createMemo(
    (): {
      verb: string;
      target?: string;
      filePath?: string;
    } => {
      const item = props.step;
      const active = item.state === 'current';
      if (item.kind === 'read') {
        if (item.count === 1 && item.chips[0]?.label) {
          return {
            verb: t(active ? 'chat.thinking.verbReading' : 'chat.thinking.verbRead'),
            target: item.chips[0].label,
            filePath: item.filePath ?? item.chips[0].detail,
          };
        }
        if (item.count !== undefined) {
          return {
            verb: t(active ? 'chat.thinking.verbReading' : 'chat.thinking.verbRead'),
            target: t('chat.thinking.fileCount', { count: item.count }),
          };
        }
        return {
          verb: t(active ? 'chat.thinking.verbReading' : 'chat.thinking.verbRead'),
          target: item.text,
        };
      }
      if (item.kind === 'edit') {
        return {
          verb: t(active ? 'chat.thinking.verbEditing' : 'chat.thinking.verbEdited'),
          target: item.value ?? item.text,
          filePath: item.filePath,
        };
      }
      if (item.kind === 'search') {
        return {
          verb: t(active ? 'chat.thinking.verbSearching' : 'chat.thinking.verbSearched'),
          target: item.value ?? item.text,
        };
      }
      if (item.kind === 'execute') {
        const raw = item.description || item.value || item.text || '';
        const cleaned = raw.replace(/^Run\s+/i, '');
        return {
          verb: t(active ? 'chat.thinking.verbRunning' : 'chat.thinking.verbRan'),
          target: cleaned || undefined,
        };
      }
      return { verb: item.text ?? item.kind };
    },
  );

  const heading = () => {
    const p = titleParts();
    return p.target ? `${p.verb} ${p.target}` : p.verb;
  };
  const showInlineCommand = () =>
    props.step.kind === 'execute' &&
    Boolean(props.step.description) &&
    Boolean(props.step.value) &&
    !props.step.description?.includes(props.step.value ?? '');
  const hasDetail = () =>
    Boolean(props.step.detail) ||
    Boolean(props.step.summary) ||
    Boolean(props.step.fullOutput) ||
    Boolean(props.step.outputRef) ||
    Boolean(props.step.outputRefs?.length) ||
    (props.step.kind === 'execute' &&
      (Boolean(props.step.value) ||
        Boolean(props.step.description) ||
        props.step.exitCode !== undefined)) ||
    showChips() ||
    // A grouped read keeps its title-only fallback text, which the detail panel shows below.
    ((props.step.kind === 'search' || props.step.kind === 'read') &&
      props.step.text !== heading() &&
      Boolean(props.step.text));

  // Whole seconds while it runs; the exact time, with a decimal, once it is done.
  const durationLabel = () => {
    const { startedAt, durationMs, state } = props.step;
    if (props.live && state === 'current' && startedAt !== undefined) {
      return `${Math.max(0, Math.floor((props.now - startedAt) / 1000))}s`;
    }
    return durationMs === undefined ? undefined : formatStepDuration(durationMs);
  };

  const openFileTarget = (path: string, event: MouseEvent | KeyboardEvent) => {
    event.stopPropagation();
    props.onOpenFile?.(path);
  };

  return (
    <li class="ura-tool-row" data-state={props.step.state}>
      <button
        type="button"
        class="ura-tool-row-btn"
        data-expandable={hasDetail() ? 'true' : 'false'}
        aria-expanded={hasDetail() ? (open() ? 'true' : 'false') : undefined}
        onClick={() => {
          if (hasDetail()) setOpenOverride(!open());
        }}
      >
        <span class="ura-tool-row-left">
          <span class="ura-tool-row-icon">
            <ToolKindIcon kind={props.step.kind} class="size-4 shrink-0 text-fg-muted" />
          </span>
          <Show
            when={showInlineCommand()}
            fallback={
              <span
                class="ura-tool-row-title ura-shimmer-text"
                title={heading()}
                data-shimmer={props.step.state === 'current' ? 'true' : undefined}
              >
                <span class="ura-tool-row-verb">{titleParts().verb}</span>
                <Show when={titleParts().target}>
                  {(target) => (
                    <Show
                      when={props.step.kind === 'execute'}
                      fallback={
                        <Show
                          when={titleParts().filePath && props.onOpenFile}
                          fallback={
                            <span class="ura-tool-row-target">
                              <Show when={titleParts().filePath}>
                                {(fp) => <FileTypeIcon path={fp()} />}
                              </Show>
                              <span>{target()}</span>
                            </span>
                          }
                        >
                          {/* biome-ignore lint/a11y/useFocusableInteractive: Solid 2.0 uses lowercase tabindex */}
                          {/* biome-ignore lint/a11y/useSemanticElements: opens the file in the app's viewer, not a URL, so there is no href */}
                          <span
                            role="link"
                            tabindex={0}
                            class="ura-tool-row-file-link"
                            title={titleParts().filePath}
                            onClick={(e) => {
                              const p = titleParts().filePath;
                              if (p) openFileTarget(p, e);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                const p = titleParts().filePath;
                                if (p) openFileTarget(p, e);
                              }
                            }}
                          >
                            <Show when={titleParts().filePath}>
                              {(fp) => <FileTypeIcon path={fp()} />}
                            </Show>
                            <span>{target()}</span>
                          </span>
                        </Show>
                      }
                    >
                      <code class="ura-tool-cmd-pill">
                        <span class="ura-tool-cmd-prompt" aria-hidden="true">
                          $
                        </span>
                        <span class="truncate">{target()}</span>
                      </code>
                    </Show>
                  )}
                </Show>
              </span>
            }
          >
            <span
              class="ura-tool-row-title-group"
              title={`${props.step.description} — ${props.step.value}`}
            >
              <span class="ura-tool-row-desc">{props.step.description}</span>
              <code class="ura-tool-row-cmd-inline font-code">{props.step.value}</code>
            </span>
          </Show>
        </span>
        <span class="ura-tool-row-right">
          <Show when={props.step.exitCode !== undefined && props.step.exitCode !== 0}>
            <span class="ura-tool-exit-chip font-ui tabular-nums" data-ok="false">
              {t('chat.thinking.exitChip', { code: props.step.exitCode ?? 0 })}
            </span>
          </Show>
          <Show when={durationLabel()}>
            {(label) => <span class="ura-tool-dur-label font-ui tabular-nums">{label()}</span>}
          </Show>
          <span class="ura-tool-status-slot">
            <Show
              when={props.live && props.step.state === 'current'}
              fallback={
                <Show
                  when={props.step.failed}
                  fallback={
                    <>
                      <Check class="size-3 text-status-success-fg shrink-0" aria-hidden="true" />
                      <span class="sr-only">{t('chat.thinking.planCompleted')}</span>
                    </>
                  }
                >
                  <Show when={props.step.exitCode === undefined || props.step.exitCode === 0}>
                    <ShieldAlert
                      class="size-3 text-safety-warning-fg shrink-0"
                      aria-hidden="true"
                    />
                  </Show>
                  <span class="sr-only">{t('chat.thinking.failed')}</span>
                </Show>
              }
            >
              <span class="ura-tool-spinner" aria-hidden="true" />
            </Show>
          </span>
          {/* Kept when the row cannot open, so times and ticks line up. */}
          <span class="ura-tool-chevron-slot">
            <Show when={hasDetail()}>
              <ChevronRight
                class="ura-tool-row-chevron size-3 shrink-0 text-fg-muted"
                aria-hidden="true"
              />
            </Show>
          </span>
        </span>
      </button>
      <Show when={hasDetail()}>
        <Collapse open={open()} spring="expand">
          <div class="ura-tool-row-detail">
            <Show when={props.step.kind === 'execute'}>
              <CommandDetail
                command={props.step.value}
                output={props.step.summary}
                exitCode={props.step.exitCode}
              >
                <FullOutputBlock step={props.step} onFetchToolOutput={props.onFetchToolOutput} />
              </CommandDetail>
            </Show>
            <Show when={props.step.kind !== 'execute' && props.step.summary}>
              {(summary) => (
                <pre class="ura-tool-output-pre m-0 max-w-full whitespace-pre-wrap break-words font-code text-caption text-fg-secondary">
                  {summary()}
                </pre>
              )}
            </Show>
            <Show when={props.step.kind !== 'execute'}>
              <FullOutputBlock step={props.step} onFetchToolOutput={props.onFetchToolOutput} />
            </Show>
            <Show when={props.step.detail}>
              {(detail) => <div class="ura-thinking-detail">{detail()}</div>}
            </Show>
            <Show
              when={
                (props.step.kind === 'search' || props.step.kind === 'read') &&
                props.step.text !== heading() &&
                props.step.text
              }
            >
              {(text) => <div class="ura-thinking-detail">{text()}</div>}
            </Show>
            <Show when={showChips()}>
              <div class="ura-thinking-chips">
                <For each={chips().chips}>
                  {(chip) => (
                    // biome-ignore lint/a11y/noStaticElementInteractions: the chip takes role="link" and tabindex whenever it opens a file
                    <span
                      class={
                        props.step.kind !== 'search' && props.onOpenFile
                          ? 'ura-thinking-chip ura-tool-row-file-link'
                          : 'ura-thinking-chip'
                      }
                      role={props.step.kind !== 'search' && props.onOpenFile ? 'link' : undefined}
                      tabindex={props.step.kind !== 'search' && props.onOpenFile ? 0 : undefined}
                      title={chip.detail}
                      onClick={(e) => {
                        if (props.step.kind !== 'search' && props.onOpenFile && chip.detail) {
                          openFileTarget(chip.detail, e);
                        }
                      }}
                      onKeyDown={(e) => {
                        if (
                          props.step.kind !== 'search' &&
                          props.onOpenFile &&
                          chip.detail &&
                          (e.key === 'Enter' || e.key === ' ')
                        ) {
                          e.preventDefault();
                          openFileTarget(chip.detail, e);
                        }
                      }}
                    >
                      <Show
                        when={props.step.kind === 'search'}
                        fallback={<FileTypeIcon path={chip.detail || chip.label} />}
                      >
                        <Globe class="size-3 shrink-0" aria-hidden="true" />
                      </Show>
                      <span class="truncate">{chip.label}</span>
                    </span>
                  )}
                </For>
                <Show when={allChips() || chips().more > 0}>
                  <button
                    type="button"
                    class="ura-thinking-quiet"
                    aria-expanded={allChips() ? 'true' : 'false'}
                    onClick={() => setAllChips(!allChips())}
                  >
                    {allChips()
                      ? t('chat.thinking.fewer')
                      : t('chat.thinking.more', { count: chips().more })}
                  </button>
                </Show>
              </div>
            </Show>
          </div>
        </Collapse>
      </Show>
    </li>
  );
}

function ThinkingChapterRow(props: {
  readonly chapter: ThinkingChapter;
  readonly live: boolean;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const planStatus = (step: ThinkingStep): string | undefined => {
    if (step.kind !== 'plan') return undefined;
    if (step.value === 'completed') return t('chat.thinking.planCompleted');
    if (step.value === 'in_progress') return t('chat.thinking.planInProgress');
    return t('chat.thinking.planPending');
  };

  return (
    <li
      class="ura-thinking-step"
      data-state={props.chapter.state}
      aria-current={props.chapter.state === 'current' ? 'step' : undefined}
    >
      <span class="ura-thinking-marker" aria-hidden="true">
        <span class="ura-thinking-dot" />
      </span>
      <div class="ura-thinking-step-content">
        <Show when={props.chapter.title}>
          {(title) => (
            <span
              class="ura-thinking-step-title ura-shimmer-text"
              data-shimmer={props.live && props.chapter.state === 'current' ? 'true' : undefined}
            >
              {title()}
            </span>
          )}
        </Show>
        <For keyed={false} each={props.chapter.steps}>
          {(step) => {
            const body = () =>
              step().kind === 'thought' && step().detail ? step().detail : step().text;
            const chips = () => visibleThinkingChips(step().chips, false);
            const status = () => planStatus(step());
            return (
              <div class="ura-thinking-chapter-item">
                <Show when={body()}>
                  {(text) => (
                    <div class="ura-thinking-thought-body">
                      <StreamingText
                        text={text()}
                        live={props.live && step().state === 'current'}
                      />
                    </div>
                  )}
                </Show>
                <Show when={status()}>
                  {(label) => <span class="ura-thinking-detail">{label()}</span>}
                </Show>
                <Show when={chips().chips.length > 0}>
                  <div class="ura-thinking-chips">
                    <For each={chips().chips}>
                      {(chip) => (
                        <span class="ura-thinking-chip" title={chip.detail}>
                          <FileTypeIcon path={chip.detail || chip.label} class="size-3 shrink-0" />
                          <span class="truncate">{chip.label}</span>
                        </span>
                      )}
                    </For>
                  </div>
                </Show>
              </div>
            );
          }}
        </For>
      </div>
    </li>
  );
}
