import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import type {
  HydratedCompaction,
  HydratedContextHandoff,
  HydratedTurn,
} from '../../../lib/chat-session';
import { ArrowRight, ListCollapse } from '../../../primitives/icon';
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
}

/** Dashed separator below the last turn that a compaction summarised. */
export function CompactionDivider(props: CompactionDividerProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const from = () => formatDividerTokens(props.compaction.sourceTokens);
  const to = () => formatDividerTokens(props.compaction.keptTokens);
  const pinned = () => props.compaction.pinnedTokens > 0;
  return (
    // biome-ignore lint/a11y/useSemanticElements: an <hr> cannot hold the divider's label
    <div
      role="separator"
      class="ura-timeline-divider"
      data-timeline-divider="compaction"
      aria-label={t('chat.divider.compacted.aria', { from: from(), to: to() })}
    >
      <span aria-hidden="true" class="ura-timeline-divider-rule" data-side="start" />
      <div aria-hidden="true" class="ura-timeline-divider-body">
        <span class="ura-timeline-divider-route">
          <ListCollapse class="ura-timeline-divider-glyph" />
          <span class="ura-timeline-divider-title">{t('chat.divider.compacted.title')}</span>
        </span>
        <span class="ura-timeline-divider-note">
          <span>{t('chat.divider.compacted.summarised')}</span>
          <span class="ura-timeline-divider-tokens">
            <span>{from()}</span>
            <ArrowRight class="ura-timeline-divider-arrow" />
            <span>{t('chat.divider.compacted.tokens', { tokens: to() })}</span>
          </span>
          <Show when={pinned()}>
            <span>{t('chat.divider.compacted.pinned')}</span>
          </Show>
        </span>
      </div>
      <span aria-hidden="true" class="ura-timeline-divider-rule" data-side="end" />
    </div>
  );
}
