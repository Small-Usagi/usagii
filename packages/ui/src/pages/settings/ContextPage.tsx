/**
 * Settings → Context & Cache: long-chat compacting (threshold as a share of the model window or a token count,
 * summary model from any harness or a direct provider, off/auto), provider-switch handoff, tool-output filters, and
 * the local cache with real savings and a hold-to-clear action. Uses the existing ContextSession.
 */
import type { JSX } from '@solidjs/web';
import type { HarnessModelChoice, ProviderRecord } from '@usagii/shared';
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import { SegmentedControl, Switch, usePrimitiveTranslate } from '../../components/primitives';
import type { CatalogKey } from '../../i18n/types';
import type { ContextSession } from '../../lib/context-session';
import { HoldToConfirmButton, NumberStepper } from '../../primitives/controls';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import {
  ArrowDataTransferVertical,
  FileText,
  Gauge,
  ListChecks,
  ListCollapse,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Zap,
} from '../../primitives/icon';
import { Collapse } from '../../primitives/motion';
import { SectionTabs } from '../../primitives/tabs';
import {
  firstHarnessModel,
  HarnessModelField,
  harnessModelLabel,
  useHarnessModels,
} from './shared/HarnessModelField';
import { rowIcon } from './shared/SettingsRows';

const TABS = [
  { id: 'chats', label: 'contextPage.tabs.chats' },
  { id: 'switching', label: 'contextPage.tabs.switching' },
  { id: 'output', label: 'contextPage.tabs.output' },
  { id: 'cache', label: 'contextPage.tabs.cache' },
] as const;

const sectionId = (id: string): string => `ura-set-context-${id}`;

const KNOWN_NAMESPACES: Readonly<Record<string, CatalogKey>> = {
  compaction: 'contextPage.namespace.compaction',
  handoff_pruning: 'contextPage.namespace.handoff_pruning',
  git_diff: 'contextPage.namespace.git_diff',
  models_catalog: 'contextPage.namespace.models_catalog',
};

function formatTokens(count: number): string {
  try {
    return new Intl.NumberFormat(undefined, {
      notation: 'compact',
      maximumFractionDigits: 1,
    }).format(Math.max(0, count));
  } catch {
    return String(Math.round(count));
  }
}

const isLocalProvider = (provider: ProviderRecord): boolean =>
  provider.accessMode === 'local' ||
  /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(\/|$)/i.test(provider.baseUrl);

function summarises(provider: ProviderRecord): boolean {
  return (
    provider.enabled &&
    provider.apiStyle === 'openai' &&
    provider.models.length > 0 &&
    (isLocalProvider(provider) || provider.hasKey)
  );
}

function automaticProvider(providers: readonly ProviderRecord[]): ProviderRecord | undefined {
  const usable = providers.filter(summarises);
  return (
    usable.find((provider) => isLocalProvider(provider)) ??
    usable.find((provider) => provider.providerId === 'openrouter') ??
    usable.find((provider) => provider.kind === 'custom')
  );
}

export interface ContextPageProps {
  readonly session: ContextSession;
  readonly providers?: () => readonly ProviderRecord[];
}

/** Settings → Context & Cache. */
export function ContextPage(props: ContextPageProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const source = useHarnessModels();
  const session = props.session;
  const s = () => session.settings();
  const stats = () => session.stats();
  const busy = () => session.busy();
  const kept = { percent: 80, tokens: 50_000 };
  const [picked, setPicked] = createSignal<HarnessModelChoice | null>(null);

  createEffect(
    () => undefined,
    () => {
      void session.load();
    },
  );

  const save = (patch: Parameters<ContextSession['updateSettings']>[0]): void => {
    void session.updateSettings(patch);
  };

  const modelMode = (): 'off' | 'auto' | 'model' => {
    const value = s().compactionModel;
    return value === 'off' || value === 'auto' ? value : 'model';
  };
  const modelChoice = (): HarnessModelChoice | null => {
    const value = s().compactionModel;
    if (typeof value !== 'object') return null;
    return {
      harnessId: value.harnessId ?? '',
      providerId: value.providerId === 'default' ? null : value.providerId,
      modelId: value.modelId === 'default' ? null : value.modelId,
      effort: value.effort ?? 'default',
    };
  };
  const shownChoice = (): HarnessModelChoice | null => {
    if (modelMode() !== 'model') return picked() ?? firstHarnessModel(source);
    return modelChoice();
  };
  const modelGone = (): boolean => {
    if (modelMode() !== 'model') return false;
    const choice = modelChoice();
    if (!choice?.harnessId) return true;
    return harnessModelLabel(source, choice) === undefined;
  };
  const modelNote = (): string => {
    if (modelGone()) return t('contextPage.summaryModel.gone');
    if (modelMode() === 'off') return t('contextPage.summaryModel.off.info');
    if (modelMode() === 'model') return t('contextPage.summaryModel.model.info');
    const provider = automaticProvider(props.providers?.() ?? []);
    return provider
      ? t('contextPage.summaryModel.auto.info', { provider: provider.displayName })
      : t('contextPage.summaryModel.auto.none');
  };
  const pickModel = (choice: HarnessModelChoice): void => {
    setPicked(choice);
    save({
      compactionModel: {
        providerId: choice.providerId ?? 'default',
        modelId: choice.modelId ?? 'default',
        harnessId: choice.harnessId,
        effort: choice.effort,
      },
    });
  };

  const limitType = (): 'percent' | 'tokens' => {
    if (s().autoCompactThreshold !== undefined) return 'percent';
    return s().compactionThresholdTokens === 45_000 ? 'percent' : 'tokens';
  };
  const compactAt = (): number =>
    limitType() === 'percent'
      ? Math.round((s().autoCompactThreshold ?? 0.8) * 100)
      : s().compactionThresholdTokens;
  const limit = createMemo(() =>
    limitType() === 'percent'
      ? {
          labelKey: 'contextPage.compactAt.percent.label' as CatalogKey,
          infoKey: 'contextPage.compactAt.percent.info' as CatalogKey,
          min: 10,
          max: 100,
          step: 5,
          unitKey: 'contextPage.compactAt.unitPercent' as CatalogKey,
          defaultValue: 80,
        }
      : {
          labelKey: 'contextPage.compactAt.tokens.label' as CatalogKey,
          infoKey: 'contextPage.compactAt.tokens.info' as CatalogKey,
          min: 10_000,
          max: 250_000,
          step: 5_000,
          unitKey: 'contextPage.compactAt.unitTokens' as CatalogKey,
          defaultValue: 45_000,
        },
  );
  const setLimitType = (type: 'percent' | 'tokens'): void => {
    if (type === limitType()) return;
    kept[limitType()] = compactAt();
    if (type === 'percent') save({ autoCompactThreshold: kept.percent / 100 });
    else save({ compactionThresholdTokens: kept.tokens, autoCompactThreshold: undefined });
  };
  const setCompactAt = (value: number): void => {
    if (limitType() === 'percent') save({ autoCompactThreshold: value / 100 });
    else save({ compactionThresholdTokens: value });
  };

  const namespaces = createMemo(() => {
    const rows = stats().byNamespace;
    const max = Math.max(1, ...rows.map((row) => row.tokensSaved));
    return rows.map((row) => ({
      ...row,
      share: `${Math.round((row.tokensSaved / max) * 100)}%`,
    }));
  });

  const savingDescription = (): string =>
    stats().totalTokensSaved > 0
      ? t('contextPage.savings.info.entries', {
          entries: stats().totalEntries,
          checkpoints: stats().compactionCheckpoints,
        })
      : t('contextPage.savings.info.empty', { checkpoints: stats().compactionCheckpoints });

  const toggle = (
    key: 'backgroundCompactionEnabled' | 'autoSpillToolOutputs' | 'collapsePassingChecks',
    labelKey: CatalogKey,
    infoKey: CatalogKey,
    glyph: Parameters<typeof rowIcon>[0],
  ): JSX.Element => (
    <PropertyRow
      label={t(labelKey)}
      description={t(infoKey)}
      settingId={`context.${key}`}
      leading={rowIcon(glyph)}
    >
      <Switch
        ariaLabel={t(labelKey)}
        checked={s()[key] !== false}
        disabled={busy()}
        onChange={(on) => save({ [key]: on })}
      />
    </PropertyRow>
  );

  return (
    <div class="ura-set-appearance">
      <SectionTabs
        ariaLabel={t('contextPage.tabs.label')}
        tabs={TABS.map((tab) => ({ id: tab.id, label: t(tab.label) }))}
        sectionId={sectionId}
      />
      <div class="ura-set-sections ura-set-sections-single">
        <Show when={session.errorCode()}>
          <p class="ura-set-error-text" role="status">
            {t('contextPage.error.load')}
          </p>
        </Show>

        <section
          id={sectionId('chats')}
          class="ura-set-section"
          aria-labelledby="ura-set-h-context-chats"
        >
          <h3 id="ura-set-h-context-chats" class="ura-set-section-title">
            {t('contextPage.chats.title')}
          </h3>
          <PropertyGroup label={t('contextPage.chats.title')}>
            {toggle(
              'backgroundCompactionEnabled',
              'contextPage.autoCompact.label',
              'contextPage.autoCompact.info',
              ListCollapse,
            )}
            <PropertyRow
              label={t('contextPage.compactBy.label')}
              description={t('contextPage.compactBy.info')}
              settingId="context.compactBy"
              leading={rowIcon(ArrowDataTransferVertical)}
              disabled={s().backgroundCompactionEnabled === false}
            >
              <SegmentedControl<'percent' | 'tokens'>
                ariaLabel={t('contextPage.compactBy.label')}
                value={limitType()}
                disabled={busy() || s().backgroundCompactionEnabled === false}
                options={[
                  { value: 'percent', label: t('contextPage.limit.percent') },
                  { value: 'tokens', label: t('contextPage.limit.tokens') },
                ]}
                onChange={(next) => setLimitType(next)}
              />
            </PropertyRow>
            <PropertyRow
              label={t(limit().labelKey)}
              description={t(limit().infoKey)}
              settingId="context.compactAt"
              leading={rowIcon(Gauge)}
              disabled={s().backgroundCompactionEnabled === false}
            >
              <NumberStepper
                ariaLabel={t(limit().labelKey)}
                value={compactAt()}
                min={limit().min}
                max={limit().max}
                step={limit().step}
                unit={t(limit().unitKey)}
                defaultValue={limit().defaultValue}
                disabled={busy() || s().backgroundCompactionEnabled === false}
                onChange={(value) => setCompactAt(value)}
              />
            </PropertyRow>
            <PropertyRow
              label={t('contextPage.summaryModel.label')}
              description={
                <span role="status" class={modelGone() ? 'ura-set-error-text' : undefined}>
                  {modelNote()}
                </span>
              }
              settingId="context.summaryModel"
              leading={rowIcon(Sparkles)}
            >
              <SegmentedControl<'off' | 'auto' | 'model'>
                ariaLabel={t('contextPage.summaryModel.label')}
                value={modelMode()}
                disabled={busy()}
                options={[
                  { value: 'off', label: t('contextPage.summaryModel.off') },
                  { value: 'auto', label: t('contextPage.summaryModel.auto') },
                  { value: 'model', label: t('contextPage.summaryModel.model') },
                ]}
                onChange={(mode) => {
                  if (mode === 'model') {
                    const first = firstHarnessModel(source);
                    if (first) pickModel(first);
                  } else {
                    save({ compactionModel: mode });
                  }
                }}
              />
            </PropertyRow>
            <Collapse open={modelMode() === 'model'} fade class="ura-set-allo-options">
              <PropertyRow
                label={t('contextPage.model.label')}
                description={t('contextPage.model.info')}
                settingId="context.summaryModel.choice"
              >
                <HarnessModelField
                  value={shownChoice()}
                  disabled={busy()}
                  onChange={(choice) => pickModel(choice)}
                />
              </PropertyRow>
            </Collapse>
          </PropertyGroup>
        </section>

        <section
          id={sectionId('switching')}
          class="ura-set-section"
          aria-labelledby="ura-set-h-context-switching"
        >
          <h3 id="ura-set-h-context-switching" class="ura-set-section-title">
            {t('contextPage.switching.title')}
          </h3>
          <PropertyGroup label={t('contextPage.switching.title')}>
            <PropertyRow
              label={t('contextPage.switchMode.label')}
              description={t(
                s().switchReplayMode === 'lean'
                  ? 'contextPage.switchMode.lean.info'
                  : 'contextPage.switchMode.full.info',
              )}
              settingId="context.switchMode"
              leading={rowIcon(ArrowDataTransferVertical)}
            >
              <SegmentedControl<'lean' | 'full'>
                ariaLabel={t('contextPage.switchMode.label')}
                value={s().switchReplayMode}
                disabled={busy()}
                options={[
                  { value: 'lean', label: t('contextPage.switchMode.lean') },
                  { value: 'full', label: t('contextPage.switchMode.full') },
                ]}
                onChange={(mode) => save({ switchReplayMode: mode })}
              />
            </PropertyRow>
            <PropertyRow
              label={t('contextPage.switchLimit.label')}
              description={t('contextPage.switchLimit.info')}
              settingId="context.switchLimit"
              leading={rowIcon(SlidersHorizontal)}
            >
              <NumberStepper
                ariaLabel={t('contextPage.switchLimit.label')}
                value={s().switchBudgetTokens}
                min={2_000}
                max={64_000}
                step={1_000}
                unit={t('contextPage.switchLimit.unit')}
                defaultValue={12_000}
                disabled={busy()}
                onChange={(value) => save({ switchBudgetTokens: value })}
              />
            </PropertyRow>
          </PropertyGroup>
        </section>

        <section
          id={sectionId('output')}
          class="ura-set-section"
          aria-labelledby="ura-set-h-context-output"
        >
          <h3 id="ura-set-h-context-output" class="ura-set-section-title">
            {t('contextPage.output.title')}
          </h3>
          <PropertyGroup label={t('contextPage.output.title')}>
            {toggle(
              'autoSpillToolOutputs',
              'contextPage.shortenOutput.label',
              'contextPage.shortenOutput.info',
              FileText,
            )}
            {toggle(
              'collapsePassingChecks',
              'contextPage.collapseChecks.label',
              'contextPage.collapseChecks.info',
              ListChecks,
            )}
          </PropertyGroup>
        </section>

        <section
          id={sectionId('cache')}
          class="ura-set-section"
          aria-labelledby="ura-set-h-context-cache"
        >
          <h3 id="ura-set-h-context-cache" class="ura-set-section-title">
            {t('contextPage.cache.title')}
          </h3>
          <PropertyGroup label={t('contextPage.cache.title')}>
            <PropertyRow
              label={t('contextPage.savings.label')}
              description={savingDescription()}
              settingId="context.savings"
              leading={rowIcon(Zap)}
            >
              <span class="ura-set-saved-total">{formatTokens(stats().totalTokensSaved)}</span>
            </PropertyRow>
            <Collapse open={stats().totalTokensSaved > 0} fade class="ura-set-saved-block">
              <dl class="ura-set-saved">
                <For each={namespaces()}>
                  {(entry) => (
                    <>
                      <dt>
                        {KNOWN_NAMESPACES[entry.namespace]
                          ? t(KNOWN_NAMESPACES[entry.namespace] as CatalogKey)
                          : entry.namespace}
                      </dt>
                      <dd aria-hidden="true">
                        <span style={{ '--sm-share': entry.share }} />
                      </dd>
                      <dd class="ura-set-saved-entries">
                        {t('contextPage.savings.entries', { entries: entry.entries })}
                      </dd>
                      <dd>{formatTokens(entry.tokensSaved)}</dd>
                    </>
                  )}
                </For>
              </dl>
            </Collapse>
            <PropertyRow
              label={t('contextPage.clear.label')}
              description={t('contextPage.clear.info')}
              settingId="context.clear"
              leading={rowIcon(Trash2)}
              disabled={stats().totalTokensSaved === 0 && stats().totalEntries === 0}
            >
              <HoldToConfirmButton
                variant="secondary"
                label={t('contextPage.clear.hold')}
                holdingLabel={t('contextPage.holding')}
                confirmedLabel={t('contextPage.clear.done')}
                resetAfterMs={1200}
                disabled={busy() || (stats().totalTokensSaved === 0 && stats().totalEntries === 0)}
                onConfirm={() => void session.clearCache()}
              />
            </PropertyRow>
          </PropertyGroup>
        </section>
      </div>
    </div>
  );
}
