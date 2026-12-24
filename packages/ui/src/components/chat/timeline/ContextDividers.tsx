import type { JSX } from '@solidjs/web';
import { createSignal, createUniqueId, For, onCleanup, Show } from 'solid-js';
import type {
  CompactionInProgress,
  HydratedCompaction,
  HydratedContextHandoff,
  HydratedTurn,
} from '../../../lib/chat-session';
import { PillButton } from '../../../primitives/controls/PillButton';
import { ArrowRight, Check, Copy, FileText, ListCollapse } from '../../../primitives/icon';
import { MarkdownStream } from '../../../primitives/markdown/MarkdownStream';
import { ShimmerText } from '../../../primitives/motion';
import { usePrimitiveTranslate } from '../../primitives/shared';
import { HarnessIcon } from '../composer/harness-icons';

/** The handoff the engine recorded when the thread moved to another harness. */
/** One smooth wave long enough for any timeline width: quadratic arcs joined with `T`, so each joint keeps its
 * tangent and the line never breaks into separate dashes the way tiled gradients did. */
const WAVE_PERIOD = 12;
const WAVE_PATH = (() => {
  let d = `M0 4 Q${WAVE_PERIOD / 4} 1.5 ${WAVE_PERIOD / 2} 4`;
  for (let x = WAVE_PERIOD; x <= 2400; x += WAVE_PERIOD / 2) d += ` T${x} 4`;
  return d;
})();

/** The wavy line on either side of the harness divider; the start side is drawn from the label outward. */
function DividerWave(props: { readonly side: 'start' | 'end' }): JSX.Element {
  return (
    <span aria-hidden="true" class="ura-timeline-divider-wave" data-side={props.side}>
      <svg class="ura-timeline-divider-wave-svg" height="8" aria-hidden="true">
        <path d={WAVE_PATH} />
      </svg>
    </span>
  );
}

export type TurnContextHandoff = HydratedContextHandoff;

/** A compaction checkpoint whose cut sits at the end of this turn. */
export type TurnCompaction = HydratedCompaction;

/** `48.2k` above a thousand, the plain count below. */
export function formatDividerTokens(tokens: number): string {
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(1)}k`;
  return String(Math.max(0, Math.round(tokens)));
}

/** Harness identity used to decide whether two turns ran on different harnesses. */
function harnessKey(turn: Pick<HydratedTurn, 'route' | 'harnessId'>): string {
  return turn.route === 'acp' ? `acp:${turn.harnessId ?? ''}` : turn.route;
}

/**
 * The switch to draw above `turn`, when it ran on another harness than the turn before it.
 * The engine records the handoff on the earlier turn, so its context note comes from there.
 */
export function harnessSwitchBetween(
  previous: HydratedTurn | undefined,
  turn: HydratedTurn,
): {
  readonly fromId: string;
  readonly toId: string;
  readonly handoff?: TurnContextHandoff;
} | null {
  if (!previous) return null;
  if (harnessKey(previous) === harnessKey(turn)) return null;
  const handoff = previous.contextHandoff;
  return {
    fromId: previous.harnessId ?? previous.route,
    toId: turn.harnessId ?? turn.route,
    ...(handoff ? { handoff } : {}),
  };
}

export interface HarnessSwitchDividerProps {
  readonly fromId: string;
  readonly fromLabel: string;
  readonly toId: string;
  readonly toLabel: string;
  /** What happened to the chat's context; absent when the engine recorded no handoff. */
  readonly handoff?: TurnContextHandoff;
}

/**
 * Wavy separator above the first turn after a harness switch: `A → B`, then one line on what the
 * new harness received of the chat.
 */
export function HarnessSwitchDivider(props: HarnessSwitchDividerProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const note = (): string => {
    const handoff = props.handoff;
    switch (handoff?.strategy) {
      case 'cache-prefix-reuse':
        return handoff.savedTokensEstimate > 0
          ? t('chat.divider.harness.context.cacheSaved', {
              tokens: formatDividerTokens(handoff.savedTokensEstimate),
            })
          : t('chat.divider.harness.context.cache');
      case 'lean-snapshot-replay':
        return t('chat.divider.harness.context.lean', {
          tokens: formatDividerTokens(handoff.snapshotTokens),
        });
      case 'warm-session-delta':
        return t('chat.divider.harness.context.warm');
      default:
        return t('chat.divider.harness.context.replayed');
    }
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: an <hr> cannot hold the divider's label
    <div
      role="separator"
      class="ura-timeline-divider"
      data-timeline-divider="harness"
      data-handoff-strategy={props.handoff?.strategy ?? 'unknown'}
      aria-label={t('chat.divider.harness.aria', {
        from: props.fromLabel,
        to: props.toLabel,
        note: note(),
      })}
    >
      <DividerWave side="start" />
      <div aria-hidden="true" class="ura-timeline-divider-body">
        <span class="ura-timeline-divider-route">
          <span class="ura-chat-harness ura-timeline-divider-harness" data-harness={props.fromId}>
            <HarnessIcon id={props.fromId} />
            {props.fromLabel}
          </span>
          <ArrowRight class="ura-timeline-divider-arrow" />
          <span class="ura-chat-harness ura-timeline-divider-harness" data-harness={props.toId}>
            <HarnessIcon id={props.toId} />
            {props.toLabel}
          </span>
        </span>
        <span class="ura-timeline-divider-note">{note()}</span>
      </div>
      <DividerWave side="end" />
    </div>
  );
}

/** What the compaction side panel shows: a summary cut at a turn, or the one being written. */
export type CompactionSummaryTarget =
  | { readonly kind: 'turn'; readonly turnId: string }
  | { readonly kind: 'live' };

export interface CompactionDividerProps {
  readonly compaction: TurnCompaction;
  /** Opens the compacted context in the side panel. Without it the line shows no Summary button. */
  readonly onOpenSummary?: (compaction: TurnCompaction) => void;
  /** The side panel is showing this compaction's summary. */
  readonly summaryActive?: boolean;
}

/** The Summary pill under a compaction line: opens the compacted context in the side panel. */
function SummaryPill(props: {
  readonly active: boolean;
  readonly live?: boolean;
  readonly onOpen: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <div class="ura-timeline-compaction-action" data-live={props.live === true ? 'true' : 'false'}>
      <PillButton
        size="xs"
        variant={props.active ? 'secondary' : 'ghost'}
        ariaLabel={t(
          props.live === true
            ? 'chat.divider.compacted.openLiveSummary'
            : 'chat.divider.compacted.openSummary',
        )}
        ariaPressed={props.active}
        leadingIcon={<FileText class="ura-timeline-compaction-action-icon" aria-hidden="true" />}
        onClick={props.onOpen}
      >
        {t('chat.divider.compacted.summary')}
      </PillButton>
    </div>
  );
}

/** `0:42` under an hour, `1:02:05` past it. */
export function formatCompactingElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

/** Plain-words line for who wrote the summary. */
function summarySourceKey(
  compaction: TurnCompaction,
): 'chat.divider.compacted.source.model' | 'chat.divider.compacted.source.snapshot' {
  return compaction.stage === 'stage2'
    ? 'chat.divider.compacted.source.model'
    : 'chat.divider.compacted.source.snapshot';
}

/** `provider:model` → `model`, for the summary panel's meta line. */
function shortModelName(modelUsed: string | undefined): string {
  if (!modelUsed || modelUsed === 'deterministic-snapshot') return '';
  const i = modelUsed.indexOf(':');
  return i >= 0 ? modelUsed.slice(i + 1) : modelUsed;
}

/** `Summarised by …` and `You started it`, for the summary document's meta line. */
function summaryMeta(
  t: ReturnType<typeof usePrimitiveTranslate>,
  compaction: TurnCompaction,
): readonly string[] {
  const model = shortModelName(compaction.modelUsed);
  const failed = shortModelName(compaction.failedModel);
  const source = failed
    ? t('chat.divider.compacted.source.failed', { model: failed })
    : t(summarySourceKey(compaction), { model });
  const tokens = t('chat.divider.compacted.tokensMeta', {
    from: formatDividerTokens(compaction.sourceTokens),
    to: formatDividerTokens(compaction.keptTokens),
  });
  const who = compaction.manual === true ? t('chat.divider.compacted.byYou') : '';
  return [source, tokens, who].filter(Boolean);
}

/**
 * A dashed line below the last turn that a compaction summarised, `Context compacted`, with a
 * Summary pill under it that opens the checkpoint document in the side panel.
 */
export function CompactionDivider(props: CompactionDividerProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const canOpen = () =>
    props.onOpenSummary !== undefined && (props.compaction.summaryMd ?? '').length > 0;
  return (
    <div class="ura-timeline-compaction">
      {/* biome-ignore lint/a11y/useSemanticElements: an <hr> cannot hold the divider's label */}
      <div
        role="separator"
        class="ura-timeline-divider"
        data-timeline-divider="compaction"
        aria-label={t('chat.divider.compacted.title')}
      >
        <span aria-hidden="true" class="ura-timeline-divider-rule" data-side="start" />
        <div aria-hidden="true" class="ura-timeline-divider-body">
          <span class="ura-timeline-divider-route">
            <ListCollapse class="ura-timeline-divider-glyph" />
            <span class="ura-timeline-divider-title">{t('chat.divider.compacted.title')}</span>
          </span>
        </div>
        <span aria-hidden="true" class="ura-timeline-divider-rule" data-side="end" />
      </div>
      <Show when={canOpen()}>
        <SummaryPill
          active={props.summaryActive === true}
          onOpen={() => props.onOpenSummary?.(props.compaction)}
        />
      </Show>
    </div>
  );
}

export interface CompactionSummaryDocProps {
  /** The finished compaction to show. */
  readonly compaction: TurnCompaction | null;
  /** The compaction being written now; wins over `compaction`. */
  readonly live?: CompactionInProgress | null;
}

/**
 * The compacted context the model reads instead of the summarised turns, for the side panel:
 * a title, who wrote it, a Copy button, and the summary itself. While compaction runs it shows
 * the summary as the model writes it.
 */
export function CompactionSummaryDoc(props: CompactionSummaryDocProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const docId = `ura-compaction-${createUniqueId()}`;
  const live = () => props.live ?? null;
  const summary = () => live()?.summaryMd ?? props.compaction?.summaryMd ?? '';
  const [copied, setCopied] = createSignal(false);
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(copiedTimer));
  const copy = () => {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return;
    void navigator.clipboard.writeText(summary()).then(
      () => {
        setCopied(true);
        clearTimeout(copiedTimer);
        copiedTimer = setTimeout(() => setCopied(false), 1800);
      },
      () => undefined,
    );
  };
  return (
    <Show
      when={live() !== null || props.compaction !== null}
      fallback={
        <div class="ura-compaction-summary ura-compaction-summary-empty">
          <FileText class="ura-compaction-summary-empty-icon" aria-hidden="true" />
          <p>{t('chat.compactionSummary.empty')}</p>
        </div>
      }
    >
      <section
        class="ura-compaction-summary"
        data-live={live() ? 'true' : 'false'}
        aria-label={t('chat.divider.compacted.docTitle')}
        aria-busy={live() ? 'true' : undefined}
      >
        <header class="ura-compaction-summary-head">
          <span class="ura-compaction-summary-title">
            <FileText class="ura-compaction-summary-icon" aria-hidden="true" />
            {t('chat.divider.compacted.docTitle')}
          </span>
          <Show when={summary().length > 0}>
            <button
              type="button"
              class="ura-compaction-summary-copy"
              aria-label={t('chat.divider.compacted.copy')}
              data-tooltip={t('chat.divider.compacted.copy')}
              data-copied={copied() ? 'true' : 'false'}
              onClick={copy}
            >
              <Show when={copied()} fallback={<Copy aria-hidden="true" />}>
                <Check aria-hidden="true" />
              </Show>
            </button>
          </Show>
          <span class="sr-only" role="status" aria-live="polite">
            {copied() ? t('chat.divider.compacted.copied') : ''}
          </span>
        </header>
        <p class="ura-compaction-summary-meta">
          <Show
            when={live()}
            fallback={
              <For each={props.compaction ? summaryMeta(t, props.compaction) : []}>
                {(line) => <span>{line}</span>}
              </For>
            }
          >
            <ShimmerText active>
              <span>{t('chat.compactionSummary.writing')}</span>
            </ShimmerText>
          </Show>
        </p>
        <div class="ura-compaction-summary-body">
          <Show
            when={summary().length > 0}
            fallback={
              <p class="ura-compaction-summary-wait">{t('chat.compactionSummary.waiting')}</p>
            }
          >
            <MarkdownStream
              turnId={docId}
              content={summary()}
              isStreaming={live() !== null}
              class="ura-chat-markdown"
            />
          </Show>
        </div>
        <Show when={!live() && props.compaction?.summaryTruncated === true}>
          <p class="ura-compaction-summary-foot">{t('chat.divider.compacted.truncated')}</p>
        </Show>
      </section>
    </Show>
  );
}

export interface CompactingBlockProps {
  readonly compaction: CompactionInProgress;
  /** Opens the summary being written in the side panel. Without it the row shows no Summary pill. */
  readonly onOpenSummary?: () => void;
  /** The side panel is showing this live summary. */
  readonly summaryActive?: boolean;
  /** Clock for the elapsed time; tests pass a fixed one. */
  readonly now?: () => number;
}

/**
 * Live row at the end of the chat while the thread's context is being compacted, with the same
 * Summary pill as the finished line, so the summary can be watched as it is written.
 */
export function CompactingBlock(props: CompactingBlockProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const clock = () => (props.now ?? Date.now)();
  const [now, setNow] = createSignal(clock());
  const timer = setInterval(() => setNow(clock()), 1000);
  onCleanup(() => clearInterval(timer));
  const elapsed = () => formatCompactingElapsed(now() - props.compaction.startedAt);
  const reason = () =>
    props.compaction.manual ? t('chat.compacting.reason.manual') : t('chat.compacting.reason.auto');
  return (
    <div class="ura-timeline-compaction">
      <div
        role="status"
        aria-live="polite"
        class="ura-timeline-divider ura-timeline-compacting"
        data-timeline-divider="compacting"
        data-manual={props.compaction.manual ? 'true' : 'false'}
      >
        <span
          aria-hidden="true"
          class="ura-timeline-divider-rule"
          data-side="start"
          data-live="true"
        />
        <div class="ura-timeline-divider-body" data-layout="row">
          <span class="ura-timeline-divider-route">
            <ListCollapse
              class="ura-timeline-divider-glyph ura-timeline-compacting-glyph"
              aria-hidden="true"
            />
            <ShimmerText active>
              <span class="ura-timeline-divider-title">{t('chat.compacting.title')}</span>
            </ShimmerText>
          </span>
          <span class="ura-timeline-divider-tokens" aria-hidden="true">
            {elapsed()}
          </span>
          <span class="sr-only">{reason()}</span>
        </div>
        <span
          aria-hidden="true"
          class="ura-timeline-divider-rule"
          data-side="end"
          data-live="true"
        />
      </div>
      <Show when={props.onOpenSummary}>
        {(open) => (
          <SummaryPill active={props.summaryActive === true} live onOpen={() => open()()} />
        )}
      </Show>
    </div>
  );
}
