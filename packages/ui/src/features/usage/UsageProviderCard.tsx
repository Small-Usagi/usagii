import type { JSX } from '@solidjs/web';
import { createMemo, For, Show } from 'solid-js';
import { Button } from '../../components/primitives/Button';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import {
  getProviderIcon,
  providerColorIconUrl,
  providerIconTint,
  providerIconUrl,
} from '../../lib/provider-icon-catalog';
import {
  isUsageMeterOverflowActive,
  UsageMeterBar,
  UsageMeterIcon,
  UsageMeterSparkbar,
  usageMeterTone,
} from '../../primitives/display/UsageMeter';
import { Sparkles } from '../../primitives/icon';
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
  /** Shows "Customize meters…" at the foot of the card when provided. */
  readonly onCustomize?: () => void;
}

/**
 * The breakdown card for one provider's usage: brand row with its billing kind, a bar per window
 * (5-hour, weekly or credit, monthly, single models) with reset time and tone-colored percent, the pay-as-you-go
 * note once overflow is active, and session / month spend with a 7-day trend for unbounded APIs.
 * Shown in the rail's GlassPopover by `UsageLimitRings`; renders no surface of its own.
 */
export function UsageProviderCard(props: UsageProviderCardProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const overflow = createMemo(() => isUsageEntryOverflowActive(props.entry));
  const primaryLimit = createMemo<UsageMeterWindowSpec | undefined>(() =>
    props.entry.billing === 'credit'
      ? (props.entry.creditBalance ?? props.entry.weeklyLimit)
      : props.entry.weeklyLimit,
  );
  const kindLabel = createMemo<string>(() => {
    if (props.entry.billing === 'unbounded') return t('shell.usage.apiSpend');
    if (overflow()) return t('shell.usage.overflowActive');
    if (props.entry.billing === 'credit') return t('shell.usage.prepaidCredit');
    return t('shell.usage.subscription');
  });

  const renderMeterRow = (label: string, row: UsageMeterWindowSpec): JSX.Element => {
    const pct = clampDisplayPct(row.pctLeft);
    const tone = usageMeterTone(pct);
    return (
      <div class="flex flex-col gap-1">
        <div class="ura-usage-row-head">
          <span class="text-caption font-label text-fg-secondary truncate">{label}</span>
          <span class="text-caption font-code text-fg-muted">{row.resetLabel}</span>
          <span class="ura-usage-row-pct text-caption font-code font-heading" data-tone={tone}>
            {`${pct}%`}
          </span>
        </div>
        <UsageMeterBar pctLeft={pct} tone={tone} />
      </div>
    );
  };

  return (
    <div class="ura-usage-popover">
      <div class="ura-usage-pop-head">
        <div class="ura-usage-pop-brand">
          <span class="ura-usage-pop-well">
            {renderUsageProviderMark(props.entry.providerId, 'well')}
          </span>
          <span class="text-body font-heading text-fg-primary truncate">{props.entry.label}</span>
        </div>
        <span
          class="ura-usage-pop-kind"
          data-overflow={props.entry.billing === 'unbounded' || overflow() ? 'true' : 'false'}
        >
          {kindLabel()}
        </span>
      </div>

      <Show when={props.entry.billing !== 'unbounded'}>
        <div class="flex flex-col gap-3">
          <Show when={props.entry.balance}>
            {(balance) => (
              <div class="ura-usage-row-head">
                <span class="text-caption font-label text-fg-secondary truncate">
                  {t('shell.usage.credit')}
                </span>
                <span class="text-caption font-code font-heading text-fg-primary">{balance()}</span>
              </div>
            )}
          </Show>
          <Show when={props.entry.shortLimit}>
            {(shortRow) =>
              renderMeterRow(shortRow().label ?? t('shell.usage.fiveHour'), shortRow())
            }
          </Show>
          <Show when={primaryLimit()}>
            {(primaryRow) =>
              renderMeterRow(
                primaryRow().label ??
                  (props.entry.billing === 'credit'
                    ? t('shell.usage.credit')
                    : t('shell.usage.weekly')),
                primaryRow(),
              )
            }
          </Show>
          <Show when={props.entry.monthlyLimit}>
            {(monthlyRow) =>
              renderMeterRow(monthlyRow().label ?? t('shell.usage.monthly'), monthlyRow())
            }
          </Show>
          <For each={props.entry.modelLimits ?? []}>
            {(row) => renderMeterRow(row.label ?? '', row)}
          </For>
        </div>
      </Show>

      <Show when={props.entry.billing !== 'unbounded' && overflow()}>
        <div class="ura-usage-overflow-banner text-caption">
          <span>{t('shell.usage.overflowNote')}</span>
          <Show when={props.entry.overflowSpend}>
            {(spend) => <span class="font-code font-heading text-status-info-fg">{spend()}</span>}
          </Show>
        </div>
      </Show>

      <Show when={props.entry.billing === 'unbounded'}>
        <div class="flex flex-col gap-2">
          <div class="ura-usage-spend-pair">
            <div class="ura-usage-spend-cell">
              <span class="text-caption text-fg-muted">{t('shell.usage.sessionSpend')}</span>
              <span class="text-body font-code font-heading text-fg-primary">
                {props.entry.sessionSpend ?? '—'}
              </span>
            </div>
            <div class="ura-usage-spend-cell">
              <span class="text-caption text-fg-muted">{t('shell.usage.monthSpend')}</span>
              <span class="text-body font-code font-heading text-fg-primary">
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

      <Show when={props.onCustomize}>
        {(onCustomize) => (
          <div class="ura-usage-pop-foot ura-divider-t pt-2 flex items-center">
            <Button variant="ghost" size="xs" radius="row" onClick={() => onCustomize()()}>
              {t('shell.usage.customize')}
            </Button>
          </div>
        )}
      </Show>
    </div>
  );
}
