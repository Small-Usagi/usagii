import type { JSX } from '@solidjs/web';
import { createMemo, For, Show } from 'solid-js';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import {
  getProviderIcon,
  providerColorIconUrl,
  providerIconTint,
  providerIconUrl,
} from '../../lib/provider-icon-catalog';
import { IconButton } from '../../primitives/controls';
import { DashedOutline } from '../../primitives/display/DashedOutline';
import {
  isUsageMeterOverflowActive,
  UsageMeterBar,
  UsageMeterIcon,
  UsageMeterSparkbar,
  usageMeterTone,
} from '../../primitives/display/UsageMeter';
import { SlidersHorizontal, Sparkles } from '../../primitives/icon';
import type { ProviderUsageMeterEntry, UsageMeterWindowSpec } from '../../registries';

function clampDisplayPct(pct: number): number {
  if (!Number.isFinite(pct)) return 0;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

function resolveProviderMarkSpec(
  providerId: string,
): { readonly src: string; readonly mode: 'image' | 'mask'; readonly tint?: string } | null {
  const entry = getProviderIcon(providerId);
  if (!entry) return null;
  try {
    const colorSrc = providerColorIconUrl(entry);
    if (colorSrc) {
      return { src: colorSrc, mode: 'image' };
    }
    return { src: providerIconUrl(entry), mode: 'mask', tint: providerIconTint(entry) };
  } catch {
    return null;
  }
}

/** Provider mark for a usage ring center (`meter`) or the card's brand well (`well`). */
export function renderUsageProviderMark(
  providerId: string,
  placement: 'meter' | 'well',
): JSX.Element {
  const spec = resolveProviderMarkSpec(providerId);
  if (spec) {
    return (
      <UsageMeterIcon src={spec.src} mode={spec.mode} tint={spec.tint} placement={placement} />
    );
  }
  return <Sparkles class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />;
}

/** Whether this entry has run past its cap and is billing pay-as-you-go. */
export function isUsageEntryOverflowActive(entry: ProviderUsageMeterEntry): boolean {
  return isUsageMeterOverflowActive({
    billing: entry.billing,
    shortPctLeft: entry.shortLimit?.pctLeft ?? null,
    weeklyPctLeft: entry.weeklyLimit?.pctLeft,
    creditPctLeft:
      entry.billing === 'credit'
        ? (entry.creditBalance?.pctLeft ?? entry.weeklyLimit?.pctLeft)
        : undefined,
    monthlyPctLeft: entry.monthlyLimit?.pctLeft ?? null,
    overflowEnabled: entry.overflowEnabled,
  });
}

export interface UsageProviderCardProps {
  readonly entry: ProviderUsageMeterEntry;
  /** Shows the settings button in the head of the card when provided. */
  readonly onCustomize?: () => void;
}

/** One line of the card: a name and what is left. */
function Line(props: {
  readonly label: string;
  readonly value: string;
  readonly low?: boolean;
}): JSX.Element {
  return (
    <div class="ura-usage-row-head">
      <span class="text-fg-secondary">{props.label}</span>
      <span class="ura-usage-row-pct" data-low={props.low ? 'true' : undefined}>
        {props.value}
      </span>
    </div>
  );
}

function LimitRow(props: {
  readonly label: string;
  readonly limit: UsageMeterWindowSpec;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const pct = (): number => clampDisplayPct(props.limit.pctLeft);
  const tone = () => usageMeterTone(pct());
  return (
    <div class="ura-usage-row">
      <Line
        label={props.label}
        value={t('usage.percentLeft', { pct: pct() })}
        low={tone() === 'error'}
      />
      <UsageMeterBar pctLeft={pct()} tone={tone()} />
      <Show when={props.limit.resetLabel}>
        {(reset) => <span class="ura-usage-row-reset">{reset()}</span>}
      </Show>
    </div>
  );
}

/**
 * The breakdown card for one provider's usage: its name with a button to the usage settings, then per limit
 * (5-hour, weekly or credit, monthly, single models) what is left, a bar and the reset time. Only a low limit
 * colors its number. Pay-as-you-go is named in the head, with session / month spend and a 7-day trend.
 * Shown in the rail's GlassPopover by `UsageLimitRings`, which brings the surface and its inset.
 */
export function UsageProviderCard(props: UsageProviderCardProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const overflow = createMemo(() => isUsageEntryOverflowActive(props.entry));
  const primaryLimit = createMemo<UsageMeterWindowSpec | undefined>(() =>
    props.entry.billing === 'credit'
      ? (props.entry.creditBalance ?? props.entry.weeklyLimit)
      : props.entry.weeklyLimit,
  );
  const kind = createMemo<string | undefined>(() =>
    props.entry.billing === 'unbounded'
      ? t('shell.usage.apiSpend')
      : overflow()
        ? t('shell.usage.overflowActive')
        : undefined,
  );

  return (
    <div class="ura-usage-popover">
      <div class="ura-usage-pop-head">
        {renderUsageProviderMark(props.entry.providerId, 'well')}
        <span class="ura-usage-pop-name">{props.entry.label}</span>
        <Show when={kind()}>{(label) => <span class="ura-usage-pop-kind">{label()}</span>}</Show>
        <Show when={props.onCustomize}>
          <IconButton
            size="xs"
            ariaLabel={t('shell.usage.customize')}
            dataTooltip={t('shell.usage.customize')}
            icon={<SlidersHorizontal class="stroke-icon w-3 h-3" aria-hidden="true" />}
            onClick={() => props.onCustomize?.()}
          />
        </Show>
      </div>

      <Show when={props.entry.balance}>
        {(balance) => <Line label={t('shell.usage.credit')} value={balance()} />}
      </Show>
      <Show when={props.entry.billing !== 'unbounded'}>
        <Show when={props.entry.shortLimit}>
          {(limit) => (
            <LimitRow label={limit().label ?? t('shell.usage.fiveHour')} limit={limit()} />
          )}
        </Show>
        <Show when={primaryLimit()}>
          {(limit) => (
            <LimitRow
              label={
                limit().label ??
                (props.entry.billing === 'credit'
                  ? t('shell.usage.credit')
                  : t('shell.usage.weekly'))
              }
              limit={limit()}
            />
          )}
        </Show>
        <Show when={props.entry.monthlyLimit}>
          {(limit) => (
            <LimitRow label={limit().label ?? t('shell.usage.monthly')} limit={limit()} />
          )}
        </Show>
        <For each={props.entry.modelLimits ?? []}>
          {(limit) => <LimitRow label={limit.label ?? ''} limit={limit} />}
        </For>
      </Show>

      <Show when={props.entry.billing !== 'unbounded' && overflow()}>
        <div class="ura-usage-overflow-banner text-caption">
          <DashedOutline />
          <span>{t('shell.usage.overflowNote')}</span>
          <Show when={props.entry.overflowSpend}>
            {(spend) => <span class="font-heading text-status-info-fg">{spend()}</span>}
          </Show>
        </div>
      </Show>

      <Show when={props.entry.billing === 'unbounded'}>
        <div class="flex flex-col gap-2">
          <div class="ura-usage-spend-pair">
            <div class="ura-usage-spend-cell">
              <span class="text-caption text-fg-muted">{t('shell.usage.sessionSpend')}</span>
              <span class="text-body font-heading text-fg-primary">
                {props.entry.sessionSpend ?? '—'}
              </span>
            </div>
            <div class="ura-usage-spend-cell">
              <span class="text-caption text-fg-muted">{t('shell.usage.monthSpend')}</span>
              <span class="text-body font-heading text-fg-primary">
                {props.entry.monthSpend ?? '—'}
              </span>
            </div>
          </div>
          <Show when={props.entry.sevenDaySpend}>
            {(series) => (
              <Show when={series().length > 0}>
                <div class="flex flex-col gap-1">
                  <span class="text-caption text-fg-muted">{t('shell.usage.sevenDayTrend')}</span>
                  <UsageMeterSparkbar values={series()} tone="info" />
                </div>
              </Show>
            )}
          </Show>
        </div>
      </Show>
    </div>
  );
}
