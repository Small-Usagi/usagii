import type { JSX } from '@solidjs/web';
import { createSignal, createUniqueId } from 'solid-js';
import type { ChatSession } from '../../../lib/chat-session';
import { latestContextUsage } from '../../../lib/context-rows';
import type { ContextSession } from '../../../lib/context-session';
import type { OrderedDraftState } from '../../../lib/ordered-draft';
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

/** Last resort when neither a turn nor the selected model's catalog entry gives a window. */
const DEFAULT_CONTEXT_WINDOW = 200_000;

/** Catalog windows are labels such as "200K", "1M" or "65536"; anything else is unknown. */
function parseContextWindowLabel(label: string | undefined): number | undefined {
  const match = /^(\d+(?:\.\d+)?)\s*([km]?)$/i.exec((label ?? '').replace(/,/g, '').trim());
  if (!match) return undefined;
  const unit = { k: 1_000, m: 1_000_000 }[match[2]?.toLowerCase() ?? ''] ?? 1;
  const count = Math.round(Number(match[1]) * unit);
  return count > 0 ? count : undefined;
}

export interface ComposerContextMeterProps {
  readonly session: ChatSession;
  readonly contextSession?: ContextSession;
  /** The message being typed, counted into Messages. */
  readonly draft?: Pick<OrderedDraftState, 'parts'>;
  /** Opens the Context Items pane; offered only when the engine can prune single items. */
  readonly onOpenInspector?: (() => void) | undefined;
  /** The selected model's catalog window label (e.g. "1M"), used until a turn reports one. */
  readonly modelContextWindow?: () => string | undefined;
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
  const contextWindow = () =>
    usage()?.contextWindow ??
    parseContextWindowLabel(props.modelContextWindow?.()) ??
    DEFAULT_CONTEXT_WINDOW;
  const counts = (): ContextXRayCounts => {
    const recorded = usage();
    const draft = roughTokens(
      (props.draft?.parts ?? []).reduce(
        (n, part) => n + (part.kind === 'text' ? part.text.length : 0),
        0,
      ),
    );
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
  const canOpenInspector = () => props.onOpenInspector && props.contextSession?.items;
  const openInspector = (): void => {
    setOpen(false);
    props.onOpenInspector?.();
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
        onOpenInspector={canOpenInspector() ? openInspector : undefined}
        canCompact={props.session.activeThreadId() !== null}
        compacting={Boolean(props.contextSession?.compacting())}
        estimated={usage()?.estimated ?? true}
      />
    </>
  );
}
