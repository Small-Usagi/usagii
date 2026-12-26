import type { JSX } from '@solidjs/web';
import { createSignal, createUniqueId } from 'solid-js';
import type { ChatSession } from '../../../lib/chat-session';
import { latestContextUsage } from '../../../lib/context-rows';
import type { ContextSession } from '../../../lib/context-session';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { ComposerContextRing } from './ComposerContextRing';
import {
  CONTEXT_RING_CIRCUMFERENCE,
  type ContextReplayMode,
  type ContextXRayCounts,
  ContextXRayPopover,
  formatXRayTokens,
  xrayPercent,
  xrayTotals,
} from './ContextXRay';

/** Used when no turn has reported its model's window yet. */
const DEFAULT_CONTEXT_WINDOW = 200_000;

export interface ComposerContextMeterProps {
  readonly session: ChatSession;
  readonly contextSession?: ContextSession;
  /** Characters typed in the draft so far, counted into Messages. */
  readonly draftChars: () => number;
}

/** Rough tokens for text the engine hasn't counted yet (about four characters a token). */
const roughTokens = (chars: number): number => Math.round(chars / 4);

/**
 * @feature ComposerContextMeter
 * @invariants The ring and its card read the newest turn's `context_usage` (the engine's own count
 * by category, rescaled to the provider's total once it reports one) plus the draft. With no
 * recorded usage, Messages falls back to a rough count of the chat's text and the card says
 * Estimated. The toggle writes the same Summary / Full history setting as Context & cache settings.
 * @consumers `Composer`
 */
export function ComposerContextMeter(props: ComposerContextMeterProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [open, setOpen] = createSignal(false);
  const popoverId = `ura-composer-context-xray-${createUniqueId()}`;
  let ring: HTMLElement | undefined;
  const usage = () => latestContextUsage(props.session.activeThread()?.turns ?? []);
  const contextWindow = () => usage()?.contextWindow ?? DEFAULT_CONTEXT_WINDOW;
  const counts = (): ContextXRayCounts => {
    const recorded = usage();
    const draft = roughTokens(props.draftChars());
    if (recorded) {
      return { ...recorded, messages: recorded.messages + draft };
    }
    let chars = 0;
    for (const turn of props.session.activeThread()?.turns ?? []) {
      chars += turn.prompt.length + turn.assistantText.length + turn.thoughtText.length;
    }
    return { system: 0, tools: 0, files: 0, messages: roughTokens(chars) + draft };
  };
  const used = () => xrayTotals(counts(), contextWindow()).used;
  const pct = () => xrayPercent(used(), contextWindow());
  const label = () =>
    t('chat.composer.contextLabel', {
      used: formatXRayTokens(used()),
      limit: formatXRayTokens(contextWindow()),
      pct: pct(),
    });
  const replayMode = (): ContextReplayMode =>
    props.session.switchReplayOverride() ??
    props.contextSession?.settings().switchReplayMode ??
    'lean';
  const setReplayMode = (mode: ContextReplayMode): void => {
    if (props.contextSession) {
      props.session.setSwitchReplayOverride(null);
      void props.contextSession.updateSettings({ switchReplayMode: mode });
    } else {
      props.session.setSwitchReplayOverride(mode);
    }
  };
  const compact = (): void => {
    const threadId = props.session.activeThreadId();
    if (threadId) void props.contextSession?.compactThread(threadId);
  };
  return (
    <>
      <ComposerContextRing
        ref={(el) => (ring = el)}
        label={label()}
        circumference={CONTEXT_RING_CIRCUMFERENCE}
        dashOffset={CONTEXT_RING_CIRCUMFERENCE * (1 - Math.min(100, pct()) / 100)}
        expanded={open()}
        controls={popoverId}
        onClick={() => setOpen((now) => !now)}
      />
      <ContextXRayPopover
        id={popoverId}
        open={open()}
        onClose={() => setOpen(false)}
        anchor={() => ring}
        counts={counts()}
        contextWindow={contextWindow()}
        replayMode={replayMode()}
        onReplayModeChange={setReplayMode}
        {...(props.contextSession ? { onCompact: compact } : {})}
        canCompact={props.session.activeThreadId() !== null}
        compacting={Boolean(props.contextSession?.compacting())}
        estimated={usage()?.estimated ?? true}
      />
    </>
  );
}
