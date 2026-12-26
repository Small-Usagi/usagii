import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, createUniqueId, For, onCleanup, Show } from 'solid-js';
import type {
  CompactionInProgress,
  HydratedCompaction,
  HydratedContextHandoff,
  HydratedTurn,
} from '../../../lib/chat-session';
import { PillButton } from '../../../primitives/controls/PillButton';
import { DashedLine } from '../../../primitives/display/DashedOutline';
import {
  AiContentGenerator,
  ArrowRight,
  Check,
  ChevronRight,
  Columns2,
  Copy,
  FileText,
  User,
} from '../../../primitives/icon';
import { MarkdownStream } from '../../../primitives/markdown/MarkdownStream';
import { Collapse, ShimmerText } from '../../../primitives/motion';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { HarnessIcon } from '../composer/harness-icons';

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

/**
 * A plain line above the first turn of a shared session that was written in another profile than the
 * turn before it: `Continued in Work`.
 */
export function ProfileSwitchDivider(props: { readonly name: string | undefined }): JSX.Element {
  const t = usePrimitiveTranslate();
  const label = (): string =>
    t('chat.divider.profile', { profile: props.name ?? t('chat.divider.profile.other') });
  return (
    // biome-ignore lint/a11y/useSemanticElements: an <hr> cannot hold the divider's label
    <div
      role="separator"
      class="ura-timeline-divider"
      data-timeline-divider="profile"
      aria-label={label()}
    >
      <span aria-hidden="true" class="ura-timeline-divider-rule" data-side="start">
        <DashedLine from="end" />
      </span>
      <div aria-hidden="true" class="ura-timeline-divider-body">
        <span class="ura-timeline-divider-route">
          <User class="ura-timeline-divider-glyph" />
          <span class="ura-timeline-divider-title">{label()}</span>
        </span>
      </div>
      <span aria-hidden="true" class="ura-timeline-divider-rule" data-side="end">
        <DashedLine from="start" />
      </span>
    </div>
  );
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
  /** Opens the compacted context in the side panel; the open summary then offers it as an icon button. */
  readonly onOpenSummary?: (compaction: TurnCompaction) => void;
  /** The side panel is showing this compaction's summary. */
  readonly summaryActive?: boolean;
}

/** Copy to the clipboard, with a short-lived `copied` flag for the button's check mark. */
function createCopy(text: () => string): {
  readonly copied: () => boolean;
  readonly copy: () => void;
} {
  const [copied, setCopied] = createSignal(false);
  let alive = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => {
    alive = false;
    clearTimeout(timer);
  });
  const copy = () => {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return;
    void navigator.clipboard.writeText(text()).then(
      () => {
        if (!alive) return;
        setCopied(true);
        clearTimeout(timer);
        timer = setTimeout(() => setCopied(false), 1800);
      },
      () => undefined,
    );
  };
  return { copied, copy };
}

/**
 * The summary, opened in place under a compaction line: muted text in the line's centred column,
 * in a short area that follows the text while it streams (like the thinking block), with Copy and
 * Open beside the chat as icon buttons under it.
 */
function CompactionSummaryInline(props: {
  readonly id: string;
  readonly summary: string;
  readonly streaming: boolean;
  readonly resetKey?: number | string;
  readonly meta?: readonly string[];
  readonly truncated?: boolean;
  readonly onOpenBeside?: () => void;
  readonly besideActive?: boolean;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const { copied, copy } = createCopy(() => props.summary);
  const [scrolledTop, setScrolledTop] = createSignal(false);
  let scroller: HTMLDivElement | undefined;
  let pinned = true;
  let lastResetKey: number | string | undefined;
  // Follow the stream while the reader stays at the bottom; scrolling up stops following.
  createEffect(
    () => ({
      len: props.summary.length,
      streaming: props.streaming,
      resetKey: props.resetKey,
    }),
    ({ len, streaming, resetKey }) => {
      if (resetKey !== lastResetKey || len === 0) {
        lastResetKey = resetKey;
        pinned = true;
      }
      if (streaming && pinned && scroller) {
        scroller.scrollTop = scroller.scrollHeight;
        setScrolledTop(scroller.scrollTop > 0);
      } else if (len === 0) {
        setScrolledTop(false);
      }
    },
  );
  return (
    <div
      id={props.id}
      class="ura-timeline-compaction-text"
      data-streaming={props.streaming ? 'true' : 'false'}
    >
      <div
        class="ura-timeline-compaction-scroll smart-scroll"
        data-scrolled-top={scrolledTop() ? 'true' : 'false'}
        ref={(el) => (scroller = el)}
        onScroll={(event) => {
          const el = event.currentTarget;
          pinned = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
          setScrolledTop(el.scrollTop > 0);
        }}
      >
        <Show
          when={props.summary.length > 0}
          fallback={
            <p class="ura-timeline-compaction-wait">{t('chat.compactionSummary.waiting')}</p>
          }
        >
          <MarkdownStream
            turnId={props.id}
            content={props.summary}
            isStreaming={props.streaming}
            class="ura-chat-markdown ura-timeline-compaction-md"
          />
        </Show>
      </div>
      <div class="ura-timeline-compaction-foot">
        <span class="ura-timeline-compaction-meta">
          <Show
            when={!props.streaming}
            fallback={
              <ShimmerText active>
                <span>{t('chat.compactionSummary.writing')}</span>
              </ShimmerText>
            }
          >
            <For each={props.meta ?? []}>{(line) => <span>{line}</span>}</For>
            <Show when={props.truncated}>
              <span>{t('chat.divider.compacted.truncatedShort')}</span>
            </Show>
          </Show>
        </span>
        <span class="ura-timeline-compaction-tools">
          <Show when={props.summary.length > 0}>
            <PillButton
              variant="ghost"
              size="xs"
              iconOnly
              ariaLabel={t('chat.divider.compacted.copy')}
              title={t('chat.divider.compacted.copy')}
              onClick={copy}
            >
              <Show when={copied()} fallback={<Copy class="w-3 h-3" aria-hidden="true" />}>
                <Check class="w-3 h-3" aria-hidden="true" />
              </Show>
            </PillButton>
          </Show>
          <Show when={props.onOpenBeside}>
            <PillButton
              variant={props.besideActive ? 'secondary' : 'ghost'}
              size="xs"
              iconOnly
              ariaLabel={t(
                props.streaming
                  ? 'chat.divider.compacted.openLiveSummary'
                  : 'chat.divider.compacted.openSummary',
              )}
              title={t(
                props.streaming
                  ? 'chat.divider.compacted.openLiveSummary'
                  : 'chat.divider.compacted.openSummary',
              )}
              ariaPressed={props.besideActive === true}
              onClick={() => props.onOpenBeside?.()}
            >
              <Columns2 class="w-3 h-3" aria-hidden="true" />
            </PillButton>
          </Show>
          <span class="sr-only" aria-live="polite">
            {copied() ? t('chat.divider.compacted.copied') : ''}
          </span>
        </span>
      </div>
    </div>
  );
}

/** The line's label as a toggle: the same glyph and words, with a chevron that turns when open. */
function CompactionToggle(props: {
  readonly controls: string;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly children: JSX.Element;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <button
      type="button"
      class="ura-timeline-divider-toggle"
      aria-expanded={props.open ? 'true' : 'false'}
      aria-controls={props.controls}
      title={t(
        props.open ? 'chat.divider.compacted.hideSummary' : 'chat.divider.compacted.showSummary',
      )}
      onClick={() => props.onToggle()}
    >
      {props.children}
      <ChevronRight class="ura-timeline-divider-chevron" aria-hidden="true" />
    </button>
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
 * A dashed line below the last turn that a compaction summarised, `Context compacted`. When the row
 * carries a summary, the label opens it in place under the line.
 */
export function CompactionDivider(props: CompactionDividerProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const id = `ura-compaction-text-${createUniqueId()}`;
  const [open, setOpen] = createSignal(false);
  const summary = () => props.compaction.summaryMd ?? '';
  const label = () => (
    <span class="ura-timeline-divider-route">
      <AiContentGenerator class="ura-timeline-divider-glyph" aria-hidden="true" />
      <span class="ura-timeline-divider-title">{t('chat.divider.compacted.title')}</span>
    </span>
  );
  return (
    <div class="ura-timeline-compaction" data-open={open() ? 'true' : 'false'}>
      <Show
        when={summary().length > 0}
        fallback={
          // biome-ignore lint/a11y/useSemanticElements: an <hr> cannot hold the divider's label
          <div
            role="separator"
            class="ura-timeline-divider"
            data-timeline-divider="compaction"
            aria-label={t('chat.divider.compacted.title')}
          >
            <span aria-hidden="true" class="ura-timeline-divider-rule" data-side="start">
              <DashedLine from="end" />
            </span>
            <div aria-hidden="true" class="ura-timeline-divider-body">
              {label()}
            </div>
            <span aria-hidden="true" class="ura-timeline-divider-rule" data-side="end">
              <DashedLine from="start" />
            </span>
          </div>
        }
      >
        <div class="ura-timeline-divider" data-timeline-divider="compaction">
          <span aria-hidden="true" class="ura-timeline-divider-rule" data-side="start">
            <DashedLine from="end" />
          </span>
          <div class="ura-timeline-divider-body">
            <CompactionToggle controls={id} open={open()} onToggle={() => setOpen((v) => !v)}>
              {label()}
            </CompactionToggle>
          </div>
          <span aria-hidden="true" class="ura-timeline-divider-rule" data-side="end">
            <DashedLine from="start" />
          </span>
        </div>
        <Collapse open={open()} lazy>
          <CompactionSummaryInline
            id={id}
            summary={summary()}
            streaming={false}
            meta={summaryMeta(t, props.compaction)}
            truncated={props.compaction.summaryTruncated === true}
            onOpenBeside={
              props.onOpenSummary ? () => props.onOpenSummary?.(props.compaction) : undefined
            }
            besideActive={props.summaryActive === true}
          />
        </Collapse>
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
  const { copied, copy } = createCopy(summary);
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
  /** Opens the summary being written in the side panel, as an icon button under the streaming text. */
  readonly onOpenSummary?: () => void;
  /** The side panel is showing this live summary. */
  readonly summaryActive?: boolean;
  /** Clock for the elapsed time; tests pass a fixed one. */
  readonly now?: () => number;
}

/**
 * Live row at the end of the chat while the thread's context is being compacted. Its label opens
 * the summary in place, streaming as the model writes it; it opens by itself when the first text
 * arrives, unless the reader has already opened or closed it.
 */
export function CompactingBlock(props: CompactingBlockProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const id = `ura-compacting-text-${createUniqueId()}`;
  const clock = () => (props.now ?? Date.now)();
  const [now, setNow] = createSignal(clock());
  const timer = setInterval(() => setNow(clock()), 1000);
  onCleanup(() => clearInterval(timer));
  // The reader's open or closed choice holds for one compaction only, keyed by when it started,
  // so another thread's compaction (or the next one) starts from the default again.
  const [choice, setChoice] = createSignal<{
    readonly startedAt: number;
    readonly open: boolean;
  } | null>(null);
  const summary = () => props.compaction.summaryMd ?? '';
  const open = () => {
    const c = choice();
    return c !== null && c.startedAt === props.compaction.startedAt ? c.open : summary().length > 0;
  };
  const elapsed = () => formatCompactingElapsed(now() - props.compaction.startedAt);
  const reason = () =>
    props.compaction.manual ? t('chat.compacting.reason.manual') : t('chat.compacting.reason.auto');
  return (
    <div class="ura-timeline-compaction" data-open={open() ? 'true' : 'false'}>
      <div
        class="ura-timeline-divider ura-timeline-compacting"
        data-timeline-divider="compacting"
        data-manual={props.compaction.manual ? 'true' : 'false'}
      >
        <span
          aria-hidden="true"
          class="ura-timeline-divider-rule"
          data-side="start"
          data-live="true"
        >
          <DashedLine from="end" marching />
        </span>
        <div class="ura-timeline-divider-body" data-layout="row">
          <CompactionToggle
            controls={id}
            open={open()}
            onToggle={() => setChoice({ startedAt: props.compaction.startedAt, open: !open() })}
          >
            <span class="ura-timeline-divider-route">
              <AiContentGenerator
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
          </CompactionToggle>
          <span class="sr-only" role="status" aria-live="polite">
            {t('chat.compacting.title')} {reason()}
          </span>
        </div>
        <span aria-hidden="true" class="ura-timeline-divider-rule" data-side="end" data-live="true">
          <DashedLine from="start" marching />
        </span>
      </div>
      <Collapse open={open()} lazy>
        <CompactionSummaryInline
          id={id}
          summary={summary()}
          streaming
          resetKey={props.compaction.startedAt}
          onOpenBeside={props.onOpenSummary}
          besideActive={props.summaryActive === true}
        />
      </Collapse>
    </div>
  );
}
