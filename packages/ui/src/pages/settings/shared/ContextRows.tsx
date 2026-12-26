/** The context settings an app and a project share: long chats, switching providers, tool output. */
import type { JSX } from '@solidjs/web';
import type { ContextSettings, HarnessModelChoice, ProviderRecord } from '@usagii/shared';
import { createMemo, createSignal, Show } from 'solid-js';
import type { CatalogKey } from '../../../i18n/types';
import { NumberStepper } from '../../../primitives/controls';
import { SegmentedControl } from '../../../primitives/controls/SegmentedControl';
import { Switch } from '../../../primitives/controls/Switch';
import { PropertyRow } from '../../../primitives/form';
import {
  ArrowDataTransferVertical,
  FileText,
  Gauge,
  ListChecks,
  ListCollapse,
  SlidersHorizontal,
  Sparkles,
} from '../../../primitives/icon';
import { Collapse } from '../../../primitives/motion';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import {
  firstHarnessModel,
  HarnessModelField,
  type HarnessModels,
  harnessModelLabel,
  useHarnessModels,
} from './HarnessModelField';
import { rowIcon } from './SettingsRows';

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

/** One choice of these rows; the kind and the amount of the limit belong together. */
export type ContextField =
  | 'backgroundCompactionEnabled'
  | 'compactLimit'
  | 'compactionModel'
  | 'switchReplayMode'
  | 'switchBudgetTokens'
  | 'autoSpillToolOutputs'
  | 'collapsePassingChecks';

const DEFAULT_TOKENS = 45_000;
const usesShare = (settings: ContextSettings): boolean =>
  settings.autoCompactThreshold !== undefined ||
  settings.compactionThresholdTokens === DEFAULT_TOKENS;
const sharePercent = (settings: ContextSettings): number =>
  Math.round((settings.autoCompactThreshold ?? 0.8) * 100);

const modelChoiceOf = (settings: ContextSettings): HarnessModelChoice | null => {
  const value = settings.compactionModel;
  if (typeof value !== 'object') return null;
  return {
    harnessId: value.harnessId ?? '',
    providerId: value.providerId === 'default' ? null : value.providerId,
    modelId: value.modelId === 'default' ? null : value.modelId,
    effort: value.effort ?? 'default',
  };
};

/** One value in words, as "App: 80%" shows it. */
export function contextValueLabel(
  t: ReturnType<typeof usePrimitiveTranslate>,
  source: HarnessModels,
  settings: ContextSettings,
  field: ContextField,
): string {
  switch (field) {
    case 'compactLimit':
      return usesShare(settings)
        ? `${sharePercent(settings)}%`
        : `${settings.compactionThresholdTokens.toLocaleString()} ${t('contextPage.compactAt.unitTokens')}`;
    case 'compactionModel': {
      const choice = modelChoiceOf(settings);
      if (choice) return harnessModelLabel(source, choice) ?? t('contextPage.summaryModel.model');
      return t(
        settings.compactionModel === 'off'
          ? 'contextPage.summaryModel.off'
          : 'contextPage.summaryModel.auto',
      );
    }
    case 'switchReplayMode':
      return t(
        settings.switchReplayMode === 'lean'
          ? 'contextPage.switchMode.lean'
          : 'contextPage.switchMode.full',
      );
    case 'switchBudgetTokens':
      return `${settings.switchBudgetTokens.toLocaleString()} ${t('contextPage.switchLimit.unit')}`;
    default:
      return t(settings[field] === false ? 'settingsShared.off' : 'settingsShared.on');
  }
}

export interface ContextRowsProps {
  readonly part: 'chats' | 'switching' | 'output';
  readonly settings: ContextSettings;
  readonly busy?: boolean;
  readonly providers?: () => readonly ProviderRecord[];
  readonly save: (patch: Partial<ContextSettings>) => void;
  /** Start of every row's setting id; `context` when left out. */
  readonly idPrefix?: string;
  /** The way back to the app's value, for a project that changed this one. */
  readonly back?: (field: ContextField, label: string) => JSX.Element;
}

export function ContextRows(props: ContextRowsProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const source = useHarnessModels();
  const s = () => props.settings;
  const busy = () => props.busy === true;
  const save = (patch: Partial<ContextSettings>): void => props.save(patch);
  const prefix = () => props.idPrefix ?? 'context';
  const back = (field: ContextField, label: string): JSX.Element => props.back?.(field, label);
  const kept = { percent: 80, tokens: 50_000 };
  const [picked, setPicked] = createSignal<HarnessModelChoice | null>(null);

  const modelMode = (): 'off' | 'auto' | 'model' => {
    const value = s().compactionModel;
    return value === 'off' || value === 'auto' ? value : 'model';
  };
  const modelChoice = (): HarnessModelChoice | null => modelChoiceOf(s());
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

  const limitType = (): 'percent' | 'tokens' => (usesShare(s()) ? 'percent' : 'tokens');
  // 45,000 tokens is stored as "nothing chosen", so a chosen 45,000 is kept one token off and shown rounded.
  const compactAt = (): number =>
    limitType() === 'percent'
      ? sharePercent(s())
      : Math.round(s().compactionThresholdTokens / 100) * 100;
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
    else {
      save({ compactionThresholdTokens: value === DEFAULT_TOKENS ? value + 1 : value });
    }
  };

  const toggle = (
    key: 'backgroundCompactionEnabled' | 'autoSpillToolOutputs' | 'collapsePassingChecks',
    labelKey: CatalogKey,
    infoKey: CatalogKey,
    glyph: Parameters<typeof rowIcon>[0],
  ): JSX.Element => (
    <PropertyRow
      label={t(labelKey)}
      description={t(infoKey)}
      settingId={`${prefix()}.${key}`}
      leading={rowIcon(glyph)}
    >
      {back(key, t(labelKey))}
      <Switch
        ariaLabel={t(labelKey)}
        checked={s()[key] !== false}
        disabled={busy()}
        onChange={(on) => save({ [key]: on })}
      />
    </PropertyRow>
  );

  return (
    <>
      <Show when={props.part === 'chats'}>
        {toggle(
          'backgroundCompactionEnabled',
          'contextPage.autoCompact.label',
          'contextPage.autoCompact.info',
          ListCollapse,
        )}
        <PropertyRow
          label={t('contextPage.compactBy.label')}
          description={t('contextPage.compactBy.info')}
          settingId={`${prefix()}.compactBy`}
          leading={rowIcon(ArrowDataTransferVertical)}
          disabled={s().backgroundCompactionEnabled === false}
        >
          {back('compactLimit', t('contextPage.compactBy.label'))}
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
          settingId={`${prefix()}.compactAt`}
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
          settingId={`${prefix()}.summaryModel`}
          leading={rowIcon(Sparkles)}
        >
          {back('compactionModel', t('contextPage.summaryModel.label'))}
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
            settingId={`${prefix()}.summaryModel.choice`}
          >
            <HarnessModelField
              value={shownChoice()}
              disabled={busy()}
              onChange={(choice) => pickModel(choice)}
            />
          </PropertyRow>
        </Collapse>
      </Show>
      <Show when={props.part === 'switching'}>
        <PropertyRow
          label={t('contextPage.switchMode.label')}
          description={t(
            s().switchReplayMode === 'lean'
              ? 'contextPage.switchMode.lean.info'
              : 'contextPage.switchMode.full.info',
          )}
          settingId={`${prefix()}.switchMode`}
          leading={rowIcon(ArrowDataTransferVertical)}
        >
          {back('switchReplayMode', t('contextPage.switchMode.label'))}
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
          settingId={`${prefix()}.switchLimit`}
          leading={rowIcon(SlidersHorizontal)}
        >
          {back('switchBudgetTokens', t('contextPage.switchLimit.label'))}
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
      </Show>
      <Show when={props.part === 'output'}>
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
      </Show>
    </>
  );
}
