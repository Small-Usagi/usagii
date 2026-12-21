import type { JSX } from '@solidjs/web';
import { createSignal, createUniqueId, For, onCleanup, Show } from 'solid-js';
import type {
  CompactionInProgress,
  HydratedCompaction,
  HydratedContextHandoff,
  HydratedTurn,
} from '../../../lib/chat-session';
import { ArrowRight, Check, Copy, FileText, ListCollapse } from '../../../primitives/icon';
import { MarkdownStream } from '../../../primitives/markdown/MarkdownStream';
import { ShimmerText } from '../../../primitives/motion';
import { usePrimitiveTranslate } from '../../primitives/shared';
import { HarnessIcon } from '../composer/harness-icons';

/** The handoff the engine recorded when the thread moved to another harness. */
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
      <span aria-hidden="true" class="ura-timeline-divider-wave" data-side="start" />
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
      <span aria-hidden="true" class="ura-timeline-divider-wave" data-side="end" />
    </div>
  );
}

export interface CompactionDividerProps {
  readonly compaction: TurnCompaction;
  /** Opens the compacted context in the side panel. Without it the line shows no Summary button. */
  readonly onOpenSummary?: (compaction: TurnCompaction) => void;
  /** The side panel is showing this compaction's summary. */
  readonly summaryActive?: boolean;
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
  const source = t(summarySourceKey(compaction), { model });
  const tokens = t('chat.divider.compacted.tokensMeta', {
    from: formatDividerTokens(compaction.sourceTokens),
    to: formatDividerTokens(compaction.keptTokens),
  });
  const who = compaction.manual === true ? t('chat.divider.compacted.byYou') : '';
  return [source, tokens, who].filter(Boolean);
}

/**
 * One dashed line below the last turn that a compaction summarised: `Context compacted`, and a
 * Summary button that opens the checkpoint document in the side panel.
 */
export function CompactionDivider(props: CompactionDividerProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const canOpen = () =>
    props.onOpenSummary !== undefined && (props.compaction.summaryMd ?? '').length > 0;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset would add a border and a legend
    <div
      role="group"
      class="ura-timeline-divider"
      data-timeline-divider="compaction"
      aria-label={t('chat.divider.compacted.title')}
    >
      <span aria-hidden="true" class="ura-timeline-divider-rule" data-side="start" />
      <div class="ura-timeline-divider-body" data-layout="row">
        <span class="ura-timeline-divider-route">
          <ListCollapse class="ura-timeline-divider-glyph" aria-hidden="true" />
          <span class="ura-timeline-divider-title">{t('chat.divider.compacted.title')}</span>
        </span>
        <Show when={canOpen()}>
          <button
            type="button"
            class="ura-timeline-divider-action"
            data-active={props.summaryActive === true ? 'true' : 'false'}
            aria-label={t('chat.divider.compacted.openSummary')}
            aria-pressed={props.summaryActive === true ? 'true' : 'false'}
            onClick={() => props.onOpenSummary?.(props.compaction)}
          >
            <FileText class="ura-timeline-divider-action-icon" aria-hidden="true" />
            <span>{t('chat.divider.compacted.summary')}</span>
          </button>
        </Show>
      </div>
      <span aria-hidden="true" class="ura-timeline-divider-rule" data-side="end" />
    </div>
  );
}

export interface CompactionSummaryDocProps {
  /** The compaction to show; `null` shows the empty state. */
  readonly compaction: TurnCompaction | null;
}

/**
 * The compacted context the model now reads instead of the summarised turns, for the side panel:
 * a title, who wrote it, a Copy button, and the summary itself.
 */
export function CompactionSummaryDoc(props: CompactionSummaryDocProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const docId = `ura-compaction-${createUniqueId()}`;
  const summary = () => props.compaction?.summaryMd ?? '';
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
      when={props.compaction}
      fallback={
        <div class="ura-compaction-summary ura-compaction-summary-empty">
          <FileText class="ura-compaction-summary-empty-icon" aria-hidden="true" />
          <p>{t('chat.compactionSummary.empty')}</p>
        </div>
      }
    >
      {(compaction) => (
        <section class="ura-compaction-summary" aria-label={t('chat.divider.compacted.docTitle')}>
          <header class="ura-compaction-summary-head">
            <span class="ura-compaction-summary-title">
              <FileText class="ura-compaction-summary-icon" aria-hidden="true" />
              {t('chat.divider.compacted.docTitle')}
            </span>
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
            <span class="sr-only" role="status" aria-live="polite">
              {copied() ? t('chat.divider.compacted.copied') : ''}
            </span>
          </header>
          <p class="ura-compaction-summary-meta">
            <For each={summaryMeta(t, compaction())}>{(line) => <span>{line}</span>}</For>
          </p>
          <div class="ura-compaction-summary-body">
            <MarkdownStream
              turnId={docId}
              content={summary()}
              isStreaming={false}
              class="ura-chat-markdown"
            />
          </div>
          <Show when={compaction().summaryTruncated === true}>
            <p class="ura-compaction-summary-foot">{t('chat.divider.compacted.truncated')}</p>
          </Show>
        </section>
      )}
    </Show>
  );
}

export interface CompactingBlockProps {
  readonly compaction: CompactionInProgress;
  /** Clock for the elapsed time; tests pass a fixed one. */
  readonly now?: () => number;
}

/** Live row at the end of the chat while the thread's context is being compacted. */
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
      <span aria-hidden="true" class="ura-timeline-divider-rule" data-side="end" data-live="true" />
    </div>
  );
}
