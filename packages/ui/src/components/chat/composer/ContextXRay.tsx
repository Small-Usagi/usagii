import type { JSX } from '@solidjs/web';
import { For, Show } from 'solid-js';
import type { CatalogKey } from '../../../i18n/types';
import { PillButton, StackedProgressBar, type StackedProgressSegment } from '../../../primitives';
import { IconButton } from '../../../primitives/controls/IconButton';
import {
  AiContentGenerator,
  ExpandParagraph,
  ListCollapse,
  PieChart,
} from '../../../primitives/icon';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { ComposerContextRing } from './ComposerContextRing';
import { ComposerPopover } from './ComposerPopover';

/** The cross-provider replay setting: a Summary recap, or the Full history. */
export type ContextReplayMode = 'lean' | 'full';

/** Token counts by category, as the engine measures them while it builds the prompt. */
export interface ContextXRayCounts {
  readonly system: number;
  readonly tools: number;
  readonly files: number;
  readonly messages: number;
}

export interface ContextXRayPanelProps {
  readonly counts: ContextXRayCounts;
  /** The model's context window; the breakdown's denominator. */
  readonly contextWindow: number;
  /** The Summary or Full history replay setting, the same one as in Context & cache settings. */
  readonly replayMode: ContextReplayMode;
  readonly onReplayModeChange: (mode: ContextReplayMode) => void;
  /** Runs the same compaction as /compact. Left out, the button is hidden. */
  readonly onCompact?: () => void;
  readonly canCompact?: boolean;
  readonly compacting?: boolean;
  /** Opens the list of every item. Left out, the button is hidden. */
  readonly onOpenInspector?: (() => void) | undefined;
  /** True while the counts are local estimates the provider hasn't confirmed yet. */
  readonly estimated?: boolean;
}

type CategoryId = keyof ContextXRayCounts;

/** What the context is made of, in order, with the colour each part has everywhere. */
export const XRAY_CATEGORIES: readonly { id: CategoryId; labelKey: CatalogKey; color: string }[] = [
  { id: 'system', labelKey: 'chat.composer.xray.system', color: 'var(--ura-cmp-violet)' },
  { id: 'tools', labelKey: 'chat.composer.xray.tools', color: 'var(--ura-cmp-amber)' },
  { id: 'files', labelKey: 'chat.composer.xray.files', color: 'var(--ura-cmp-sky)' },
  { id: 'messages', labelKey: 'chat.composer.xray.messages', color: 'var(--ura-cmp-emerald)' },
];

/** The composer ring's own size, so the card's ring matches the one it opened from. */
export const CONTEXT_RING_CIRCUMFERENCE = 50.27;

/** `68.5k`, `1.2M`, `950`: one decimal below 100k, whole thousands above. */
export function formatXRayTokens(tokens: number): string {
  const value = Math.max(0, Math.round(tokens));
  if (value >= 1_000_000) return `${trimZero((value / 1_000_000).toFixed(1))}M`;
  if (value >= 100_000) return `${Math.round(value / 1000)}k`;
  if (value >= 1000) return `${trimZero((value / 1000).toFixed(1))}k`;
  return String(value);
}

const trimZero = (text: string): string => text.replace(/\.0$/, '');

/** The tokens used across every category, and the space left in the window. */
export function xrayTotals(
  counts: ContextXRayCounts,
  contextWindow: number,
): { readonly used: number; readonly free: number } {
  const used = XRAY_CATEGORIES.reduce((sum, { id }) => sum + Math.max(0, counts[id]), 0);
  return { used, free: Math.max(0, contextWindow - used) };
}

/** Share of the window, rounded; anything above zero shows at least 1%. */
export function xrayPercent(tokens: number, contextWindow: number): number {
  if (contextWindow <= 0 || tokens <= 0) return 0;
  return Math.max(1, Math.round((tokens / contextWindow) * 100));
}

/**
 * @feature ContextXRayPanel
 * @invariants Counts come from the engine's own token count while it builds the prompt, never from
 * the provider's single input total. The toggle flips the Summary / Full history replay setting and
 * changes no count. Built from `StackedProgressBar`, `ComposerContextRing`, `PillButton` and `IconButton`.
 * @consumers `ContextXRayPopover`, the component kit
 */
export function ContextXRayPanel(props: ContextXRayPanelProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const totals = () => xrayTotals(props.counts, props.contextWindow);
  const usedPct = () => xrayPercent(totals().used, props.contextWindow);
  const over = () => Math.max(0, totals().used - props.contextWindow);
  const share = (tokens: number): number =>
    props.contextWindow > 0 ? (tokens / props.contextWindow) * 100 : 0;
  const modeName = (mode: ContextReplayMode): string =>
    mode === 'lean' ? t('context.switchMode.lean') : t('context.switchMode.full');
  const nextMode = (): ContextReplayMode => (props.replayMode === 'lean' ? 'full' : 'lean');
  const toggleLabel = () => t('chat.composer.xray.replay', { mode: modeName(props.replayMode) });
  const compactLabel = () =>
    props.compacting ? t('chat.composer.xray.compacting') : t('chat.composer.xray.compact');
  return (
    <div class="ura-xray">
      <div class="ura-xray-head">
        <div class="ura-xray-total">
          <span class="ura-xray-used">{formatXRayTokens(totals().used)}</span>
          <span class="ura-xray-limit">
            {t('chat.composer.xray.ofLimit', { limit: formatXRayTokens(props.contextWindow) })}
          </span>
        </div>
        <Show when={props.onOpenInspector}>
          <PillButton
            size="xs"
            class="shrink-0"
            leadingIcon={<PieChart class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />}
            onClick={() => props.onOpenInspector?.()}
          >
            {t('chat.composer.xray.items')}
          </PillButton>
        </Show>
      </div>
      <StackedProgressBar
        ariaLabel={t('chat.composer.xray.usedPct', { pct: usedPct() })}
        segments={XRAY_CATEGORIES.map(
          ({ id, color }): StackedProgressSegment => ({
            id,
            color,
            value: share(Math.max(0, props.counts[id])),
          }),
        )}
      />
      <ul class="ura-xray-rows">
        <For each={XRAY_CATEGORIES}>
          {({ id, labelKey, color }, index) => (
            <li class="ura-xray-row" style={{ '--ura-xray-i': index(), '--ura-xray-color': color }}>
              <span class="ura-xray-dot" aria-hidden="true" />
              <span class="ura-xray-name">{t(labelKey)}</span>
              <span class="ura-xray-tokens">{formatXRayTokens(props.counts[id])}</span>
              <span class="ura-xray-pct">
                {xrayPercent(props.counts[id], props.contextWindow)}%
              </span>
            </li>
          )}
        </For>
        <li
          class="ura-xray-row"
          data-free="true"
          style={{ '--ura-xray-i': XRAY_CATEGORIES.length }}
        >
          <span class="ura-xray-dot" aria-hidden="true" />
          <span class="ura-xray-name">
            {over() > 0 ? t('chat.composer.xray.over') : t('chat.composer.xray.free')}
          </span>
          <span class="ura-xray-tokens">
            {formatXRayTokens(over() > 0 ? over() : totals().free)}
          </span>
          <span class="ura-xray-pct">
            {xrayPercent(over() > 0 ? over() : totals().free, props.contextWindow)}%
          </span>
        </li>
      </ul>
      <div class="ura-xray-foot">
        <div class="ura-xray-meter">
          <ComposerContextRing
            bare
            label={t('chat.composer.xray.usedPct', { pct: usedPct() })}
            circumference={CONTEXT_RING_CIRCUMFERENCE}
            dashOffset={CONTEXT_RING_CIRCUMFERENCE * (1 - Math.min(100, usedPct()) / 100)}
          />
          <span>{t('chat.composer.xray.usedPct', { pct: usedPct() })}</span>
          <Show when={props.estimated}>
            <span class="ura-xray-estimated">{t('chat.composer.xray.estimated')}</span>
          </Show>
        </div>
        <div class="ura-xray-actions">
          <Show when={props.onCompact}>
            <IconButton
              size="xs"
              ariaLabel={compactLabel()}
              dataTooltip={compactLabel()}
              disabled={props.canCompact === false || props.compacting}
              loading={props.compacting}
              icon={<AiContentGenerator class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />}
              onClick={() => props.onCompact?.()}
            />
          </Show>
          <IconButton
            size="xs"
            ariaLabel={toggleLabel()}
            dataTooltip={toggleLabel()}
            active={props.replayMode === 'full'}
            icon={
              props.replayMode === 'lean' ? (
                <ListCollapse class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />
              ) : (
                <ExpandParagraph class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />
              )
            }
            onClick={() => props.onReplayModeChange(nextMode())}
          />
        </div>
      </div>
    </div>
  );
}

export interface ContextXRayPopoverProps extends ContextXRayPanelProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly anchor?: () => HTMLElement | undefined;
  readonly id?: string;
  readonly align?: 'start' | 'end';
  readonly placement?: 'up' | 'down';
}

/** The breakdown in a popover that blooms out of the composer's context ring. */
export function ContextXRayPopover(props: ContextXRayPopoverProps): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <ComposerPopover
      open={props.open}
      onClose={props.onClose}
      anchor={props.anchor}
      id={props.id}
      align={props.align ?? 'start'}
      placement={props.placement ?? 'up'}
      role="dialog"
      label={t('chat.composer.xray.label')}
      class="ura-cmp-xray-pop"
      focusFirst={(surface) => surface.querySelector<HTMLElement>('button:not(:disabled)')?.focus()}
    >
      <ContextXRayPanel {...props} />
    </ComposerPopover>
  );
}
