/**
 * Settings → Usage: the accounts that report their usage, in the order of the rings in the sidebar. Only
 * registered usage sources are listed — values come from the source or say "No data yet"; order and visibility
 * are saved by the existing usage-rail store. Local cache savings are counted apart.
 */
import type { JSX } from '@solidjs/web';
import { applyUsageMeterOrder, resolveUsageMeterItems } from '@usagii/shared';
import { createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import { renderUsageProviderMark } from '../../features/usage/UsageProviderCard';
import type { CatalogKey, SupportedLocale } from '../../i18n/types';
import type { UsageRailSettingsStore } from '../../lib/usage-rail-settings';
import { Button, Switch, usePrimitiveTranslate } from '../../primitives';
import { IconButton } from '../../primitives/controls';
import { UsageMeter, UsageMeterBar, usageMeterTone } from '../../primitives/display';
import { DashedOutline } from '../../primitives/display/DashedOutline';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import { ChevronRight, GripVertical, RefreshCw, Sparkles, Zap } from '../../primitives/icon';
import type {
  ProviderUsageMeterEntry,
  UsageMeterRegistration,
  UsageMeterWindowSpec,
} from '../../registries';
import { createListDrag } from './shared/list-drag';
import { SettingsError } from './shared/SettingsError';
import { rowIcon } from './shared/SettingsRows';
import { ListSkeleton } from './shared/Skeletons';

export interface UsagePageProps {
  readonly store: UsageRailSettingsStore;
  readonly sources: () => readonly UsageMeterRegistration[];
  /** Asks the accounts for their usage again. */
  readonly onRefresh?: () => Promise<void>;
  readonly tokensSaved: () => number;
  readonly locale: SupportedLocale;
  readonly onOpenProviders?: () => void;
  readonly onOpenContext?: () => void;
}

function formatTokens(count: number, locale: SupportedLocale): string {
  return new Intl.NumberFormat(locale, {
    notation: 'compact',
    maximumFractionDigits: 1,
  }).format(Math.max(0, count));
}

/** Settings → Usage. */
export function UsagePage(props: UsagePageProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [refreshing, setRefreshing] = createSignal(false);
  let alive = true;
  onCleanup(() => {
    alive = false;
  });

  const entries = createMemo(() => resolveUsageMeterItems(props.sources(), props.store.settings()));
  const ids = createMemo(() => entries().map((entry) => entry.item.id));
  const drag = createListDrag(ids, (id, target) => {
    const order = ids();
    const to = order.indexOf(target);
    const rest = order.filter((other) => other !== id);
    rest.splice(to < 0 ? rest.length : to, 0, id);
    props.store.setOrder(applyUsageMeterOrder(props.store.settings(), rest).order);
  });

  const errorKey = (): CatalogKey | null => {
    const error = props.store.lastError();
    if (error === 'sync_failed') return 'usage.error.sync';
    if (error === 'write_failed') return 'usage.error.write';
    return null;
  };

  const refresh = async (): Promise<void> => {
    if (refreshing()) return;
    setRefreshing(true);
    try {
      await Promise.all([props.store.syncFromEngine(), props.onRefresh?.()]);
    } finally {
      if (alive) setRefreshing(false);
    }
  };

  const kindLabel = (source: UsageMeterRegistration): string =>
    source.sourceKind === 'credit' ? t('usage.kind.credit') : t('usage.kind.quota');

  return (
    <div class="ura-set-appearance">
      <div class="ura-set-sections ura-set-sections-single">
        <section class="ura-set-section" aria-labelledby="ura-set-h-usage">
          <div class="ura-set-section-head ura-set-role-head" data-setting-id="usage.accounts">
            <div>
              <h3 id="ura-set-h-usage" class="ura-set-section-title">
                {t('usage.accounts.title')}
              </h3>
              <Show when={ids().length > 0}>
                <p class="ura-set-section-note">{t('usage.accounts.note')}</p>
              </Show>
            </div>
            <Show when={ids().length > 0}>
              <IconButton
                variant="ghost"
                ariaLabel={t('usage.refresh')}
                dataTooltip={t('usage.refreshTip')}
                loading={refreshing()}
                disabled={!props.store.hydrated()}
                icon={<RefreshCw class="stroke-icon w-4 h-4" aria-hidden="true" />}
                onClick={() => void refresh()}
              />
            </Show>
          </div>
          <Show when={errorKey()}>
            {(key) => (
              <SettingsError
                message={t(key())}
                onRetry={key() === 'usage.error.sync' ? () => void refresh() : undefined}
              />
            )}
          </Show>
          <Show
            when={props.store.hydrated() || errorKey() !== null}
            fallback={<ListSkeleton count={2} />}
          >
            <Show
              when={ids().length > 0}
              fallback={
                <div class="ura-set-usage-empty">
                  <DashedOutline />
                  <p>{t('usage.empty')}</p>
                  <Button
                    variant="secondary"
                    disabled={!props.onOpenProviders}
                    onClick={() => props.onOpenProviders?.()}
                  >
                    {t('usage.openProviders')}
                  </Button>
                </div>
              }
            >
              <ol
                ref={drag.ref}
                class="ura-harness-list ura-set-harness-list"
                aria-label={t('usage.accounts.label')}
              >
                <For each={entries()} keyed={(entry) => entry.item.id}>
                  {(entry) => {
                    const source = (): UsageMeterRegistration => entry().item;
                    const kind = (): string => kindLabel(source());
                    return (
                      <li
                        class="ura-harness-item"
                        data-flip-item=""
                        data-setting-id={`usage.meter.${source().id}`}
                        data-dragging={drag.dragging() === source().id ? 'true' : undefined}
                      >
                        <div class="ura-harness-card">
                          <div class="ura-harness-row-head">
                            <button
                              type="button"
                              class="ura-harness-drag-handle"
                              aria-label={t('usage.moveAria', {
                                name: source().label,
                                kind: kind(),
                              })}
                              data-tooltip={t('usage.dragTip')}
                              onPointerDown={(event) => {
                                if (event.button !== 0) return;
                                event.preventDefault();
                                drag.start(source().id, event.clientY);
                              }}
                              onKeyDown={(event) => {
                                if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
                                event.preventDefault();
                                drag.step(source().id, event.key === 'ArrowUp' ? -1 : 1);
                              }}
                            >
                              <GripVertical class="stroke-icon w-4 h-4" aria-hidden="true" />
                            </button>
                            <span class="ura-set-usage-ring">
                              <Show
                                when={source().meter()}
                                fallback={
                                  <Sparkles class="stroke-icon w-4 h-4" aria-hidden="true" />
                                }
                              >
                                {(usage) => <Ring usage={usage()} />}
                              </Show>
                            </span>
                            <div class="ura-set-harness-copy">
                              <span class="ura-set-usage-name">{source().label}</span>
                              <span class="ura-set-harness-note">{kind()}</span>
                            </div>
                            <Show
                              when={source().meter()}
                              fallback={
                                <div class="ura-set-usage-limits">
                                  <span class="ura-set-harness-note">{t('usage.noData')}</span>
                                </div>
                              }
                            >
                              {(usage) => (
                                <div class="ura-set-usage-limits">
                                  <Limits usage={usage()} />
                                </div>
                              )}
                            </Show>
                            <div class="ura-harness-row-controls">
                              <Switch
                                ariaLabel={t('usage.showAria', {
                                  name: source().label,
                                  kind: kind(),
                                })}
                                checked={!entry().hidden}
                                disabled={!props.store.hydrated()}
                                onChange={(on) => props.store.setHidden(source().id, !on)}
                              />
                            </div>
                          </div>
                        </div>
                      </li>
                    );
                  }}
                </For>
              </ol>
            </Show>
          </Show>
        </section>

        <section class="ura-set-section" aria-labelledby="ura-set-h-usage-saved">
          <h3 id="ura-set-h-usage-saved" class="ura-set-section-title">
            {t('usage.savings.title')}
          </h3>
          <PropertyGroup label={t('usage.savings.title')}>
            <PropertyRow
              label={t('usage.savings.label')}
              description={t('usage.savings.info')}
              settingId="usage.cacheSavings"
              leading={rowIcon(Zap)}
            >
              <span class="ura-set-saved-total ura-set-usage-saved">
                {formatTokens(props.tokensSaved(), props.locale)}
              </span>
              <Button
                variant="secondary"
                ariaLabel={t('usage.savings.detailsAria')}
                trailingIcon={<ChevronRight class="stroke-icon w-4 h-4" aria-hidden="true" />}
                disabled={!props.onOpenContext}
                onClick={() => props.onOpenContext?.()}
              >
                {t('usage.savings.details')}
              </Button>
            </PropertyRow>
          </PropertyGroup>
        </section>
      </div>
    </div>
  );
}

function Ring(props: { readonly usage: ProviderUsageMeterEntry }): JSX.Element {
  return (
    <UsageMeter
      billing={props.usage.billing}
      shortPctLeft={props.usage.shortLimit?.pctLeft ?? null}
      weeklyPctLeft={props.usage.weeklyLimit?.pctLeft}
      creditPctLeft={props.usage.creditBalance?.pctLeft}
      monthlyPctLeft={props.usage.monthlyLimit?.pctLeft}
      overflowEnabled={props.usage.overflowEnabled}
      center={renderUsageProviderMark(props.usage.providerId, 'meter')}
    />
  );
}

function Limits(props: { readonly usage: ProviderUsageMeterEntry }): JSX.Element {
  const t = usePrimitiveTranslate();
  const windows = (): UsageMeterWindowSpec[] =>
    [
      props.usage.shortLimit,
      props.usage.weeklyLimit,
      props.usage.creditBalance,
      props.usage.monthlyLimit,
      ...(props.usage.modelLimits ?? []),
    ].filter((window): window is UsageMeterWindowSpec => window !== undefined);
  return (
    <>
      <Show when={props.usage.balance}>
        {(balance) => (
          <div class="ura-set-usage-limit">
            <span>{t('shell.usage.credit')}</span>
            <strong>{balance()}</strong>
          </div>
        )}
      </Show>
      <For each={windows()}>
        {(window) => (
          <div class="ura-set-usage-limit">
            <span>{window.label ?? ''}</span>
            <strong data-tone={usageMeterTone(window.pctLeft)}>
              {t('usage.percentLeft', { pct: window.pctLeft })}
            </strong>
            <UsageMeterBar pctLeft={window.pctLeft} tone={usageMeterTone(window.pctLeft)} />
            <span class="ura-set-usage-reset">{window.resetLabel}</span>
          </div>
        )}
      </For>
    </>
  );
}
