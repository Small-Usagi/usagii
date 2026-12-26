import type { JSX } from '@solidjs/web';
import { For, Show } from 'solid-js';
import type { CatalogKey } from '../../../i18n/types';
import { IconButton } from '../../../primitives/controls/IconButton';
import { AiContentGenerator, ExpandParagraph, ListCollapse } from '../../../primitives/icon';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { ComposerPopover } from './ComposerPopover';

/** How much history the breakdown counts: the lean replay a new model gets, or the full history. */
export type ContextXRayMode = 'lean' | 'full';

/**
 * Token counts by category, as the engine measures them while it builds the prompt. Messages has
 * one count per replay mode, so the toggle can show what each mode would send.
 */
export interface ContextXRayCounts {
  readonly system: number;
  readonly tools: number;
  readonly files: number;
  readonly messages: { readonly lean: number; readonly full: number };
}

export interface ContextXRayPanelProps {
  readonly counts: ContextXRayCounts;
  /** The model's context window; the breakdown's denominator. */
  readonly contextWindow: number;
  readonly mode: ContextXRayMode;
  readonly onModeChange: (mode: ContextXRayMode) => void;
  /** Runs the same compaction as /compact. Left out, the button is hidden. */
  readonly onCompact?: () => void;
  readonly canCompact?: boolean;
  readonly compacting?: boolean;
  /** True while the counts are local estimates the provider hasn't confirmed yet. */
  readonly estimated?: boolean;
}

type CategoryId = 'system' | 'tools' | 'files' | 'messages';

const CATEGORIES: readonly { id: CategoryId; labelKey: CatalogKey }[] = [
  { id: 'system', labelKey: 'chat.composer.xray.system' },
  { id: 'tools', labelKey: 'chat.composer.xray.tools' },
  { id: 'files', labelKey: 'chat.composer.xray.files' },
  { id: 'messages', labelKey: 'chat.composer.xray.messages' },
];

const RING_RADIUS = 6;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

/** `68.5k`, `1.2M`, `950`: one decimal below 100k, whole thousands above. */
export function formatXRayTokens(tokens: number): string {
  const value = Math.max(0, Math.round(tokens));
  if (value >= 1_000_000) return `${trimZero((value / 1_000_000).toFixed(1))}M`;
  if (value >= 100_000) return `${Math.round(value / 1000)}k`;
  if (value >= 1000) return `${trimZero((value / 1000).toFixed(1))}k`;
  return String(value);
}

const trimZero = (text: string): string => text.replace(/\.0$/, '');

/** Each category's tokens for the mode shown, then the free space left in the window. */
export function xraySlices(
  counts: ContextXRayCounts,
  mode: ContextXRayMode,
  contextWindow: number,
): { readonly used: number; readonly free: number; readonly by: Record<CategoryId, number> } {
  const by: Record<CategoryId, number> = {
    system: Math.max(0, counts.system),
    tools: Math.max(0, counts.tools),
    files: Math.max(0, counts.files),
    messages: Math.max(0, counts.messages[mode]),
  };
  const used = by.system + by.tools + by.files + by.messages;
  return { used, free: Math.max(0, contextWindow - used), by };
}

/** Share of the window, rounded; anything above zero shows at least 1%. */
export function xrayPercent(tokens: number, contextWindow: number): number {
  if (contextWindow <= 0 || tokens <= 0) return 0;
  return Math.max(1, Math.round((tokens / contextWindow) * 100));
}

/**
 * @feature ContextXRayPanel
 * @invariants Counts come from the engine's own token count while it builds the prompt, never from
 * the provider's single input total; the toggle only changes which Messages count is shown and sent.
 * @consumers `ContextXRayPopover`, the component kit
 */
export function ContextXRayPanel(props: ContextXRayPanelProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const slices = () => xraySlices(props.counts, props.mode, props.contextWindow);
  const scale = () => Math.max(props.contextWindow, slices().used, 1);
  const usedPct = () => xrayPercent(slices().used, props.contextWindow);
  const over = () => Math.max(0, slices().used - props.contextWindow);
  const nextMode = (): ContextXRayMode => (props.mode === 'lean' ? 'full' : 'lean');
  const toggleLabel = () =>
    props.mode === 'lean' ? t('chat.composer.xray.showFull') : t('chat.composer.xray.showLean');
  const ringOffsets = () => {
    let start = 0;
    return CATEGORIES.map(({ id }) => {
      const length = (slices().by[id] / scale()) * RING_CIRCUMFERENCE;
      const offset = start;
      start += length;
      return { id, length, offset };
    });
  };
  return (
    <div class="ura-xray" data-mode={props.mode}>
      <div class="ura-xray-head">
        <div class="ura-xray-total">
          <span class="ura-xray-used">{formatXRayTokens(slices().used)}</span>
          <span class="ura-xray-limit">
            {t('chat.composer.xray.ofLimit', { limit: formatXRayTokens(props.contextWindow) })}
          </span>
        </div>
        <Show when={props.estimated}>
          <span class="ura-xray-estimated">{t('chat.composer.xray.estimated')}</span>
        </Show>
      </div>
      <div class="ura-xray-bar" aria-hidden="true">
        <For each={CATEGORIES}>
          {({ id }) => (
            <span
              class="ura-xray-segment"
              data-category={id}
              style={{ 'flex-grow': slices().by[id] / scale() }}
            />
          )}
        </For>
        <span
          class="ura-xray-segment"
          data-category="free"
          style={{ 'flex-grow': slices().free / scale() }}
        />
      </div>
      <ul class="ura-xray-rows">
        <For each={CATEGORIES}>
          {({ id, labelKey }, index) => (
            <li class="ura-xray-row" data-category={id} style={{ '--ura-xray-i': index() }}>
              <span class="ura-xray-dot" aria-hidden="true" />
              <span class="ura-xray-name">
                {t(labelKey)}
                <Show when={id === 'messages'}>
                  <span class="ura-xray-mode">
                    {props.mode === 'lean'
                      ? t('chat.composer.xray.mode.lean')
                      : t('chat.composer.xray.mode.full')}
                  </span>
                </Show>
              </span>
              <span class="ura-xray-tokens">{formatXRayTokens(slices().by[id])}</span>
              <span class="ura-xray-pct">{xrayPercent(slices().by[id], props.contextWindow)}%</span>
            </li>
          )}
        </For>
        <li class="ura-xray-row" data-category="free" style={{ '--ura-xray-i': CATEGORIES.length }}>
          <span class="ura-xray-dot" aria-hidden="true" />
          <span class="ura-xray-name">
            {over() > 0 ? t('chat.composer.xray.over') : t('chat.composer.xray.free')}
          </span>
          <span class="ura-xray-tokens">
            {formatXRayTokens(over() > 0 ? over() : slices().free)}
          </span>
          <span class="ura-xray-pct">
            {xrayPercent(over() > 0 ? over() : slices().free, props.contextWindow)}%
          </span>
        </li>
      </ul>
      <div class="ura-xray-foot">
        <div class="ura-xray-meter">
          <svg viewBox="0 0 16 16" class="ura-xray-ring" aria-hidden="true">
            <circle cx="8" cy="8" r={RING_RADIUS} class="ura-xray-ring-track" />
            <For each={ringOffsets()}>
              {(arc) => (
                <circle
                  cx="8"
                  cy="8"
                  r={RING_RADIUS}
                  class="ura-xray-ring-arc"
                  data-category={arc.id}
                  stroke-dasharray={`${arc.length} ${RING_CIRCUMFERENCE}`}
                  stroke-dashoffset={String(-arc.offset)}
                  transform="rotate(-90 8 8)"
                />
              )}
            </For>
          </svg>
          <span class="ura-xray-used-pct">
            {t('chat.composer.xray.usedPct', { pct: usedPct() })}
          </span>
        </div>
        <div class="ura-xray-actions">
          <Show when={props.onCompact}>
            <IconButton
              size="sm"
              ariaLabel={
                props.compacting
                  ? t('chat.composer.xray.compacting')
                  : t('chat.composer.xray.compact')
              }
              dataTooltip={
                props.compacting
                  ? t('chat.composer.xray.compacting')
                  : t('chat.composer.xray.compact')
              }
              disabled={props.canCompact === false || props.compacting}
              loading={props.compacting}
              icon={<AiContentGenerator class="stroke-icon w-4 h-4" aria-hidden="true" />}
              onClick={() => props.onCompact?.()}
            />
          </Show>
          <IconButton
            size="sm"
            ariaLabel={toggleLabel()}
            dataTooltip={toggleLabel()}
            active={props.mode === 'full'}
            icon={
              props.mode === 'lean' ? (
                <ExpandParagraph class="stroke-icon w-4 h-4" aria-hidden="true" />
              ) : (
                <ListCollapse class="stroke-icon w-4 h-4" aria-hidden="true" />
              )
            }
            onClick={() => props.onModeChange(nextMode())}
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
