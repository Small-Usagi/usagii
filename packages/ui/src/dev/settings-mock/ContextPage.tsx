/**
 * Context & Cache redesign mock: every option of the app's `ContextCachePanel`, in plainer words. The rows are shared
 * with the Project page, which overrides them. New here: the threshold can also be a share of the model's window (the
 * engine's `autoCompactThreshold`, which the app never offered), and the compaction model can run in any harness (the
 * engine only calls OpenAI-style APIs today). Cache numbers are made up. Seed: `&cache=empty`.
 */
import type { JSX } from '@solidjs/web';
import { createSignal, createStore, For, Show } from 'solid-js';
import { SegmentedControl, Switch } from '../../components/primitives';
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
import { AnchorTabs } from './AnchorTabs';
import { firstHarnessModel, HarnessModelField, harnessModelLabel } from './HarnessModelField';
import type { HarnessMockApi } from './harness-mock';
import { MOCK_PARAMS } from './mock-state';
import type { MockProvider, ProviderMockApi } from './provider-mock';
import { type RowGlyph, rowIcon } from './row-icon';

export interface ContextValues {
  autoCompact: boolean;
  /** Up to 100 is a percentage of the model's context window; anything above is a number of tokens. */
  compactAt: number;
  /** `off`, `auto`, or a `HarnessModelField` choice. */
  summaryModel: string;
  switchMode: 'lean' | 'full';
  /** Tokens. */
  switchLimit: number;
  shortenOutput: boolean;
  collapseChecks: boolean;
}

export const DEFAULT_CONTEXT: ContextValues = {
  autoCompact: true,
  compactAt: 80,
  summaryModel: 'off',
  switchMode: 'lean',
  switchLimit: 12_000,
  shortenOutput: true,
  collapseChecks: true,
};

const SWITCH_MODES = [
  { value: 'lean', label: 'Lean summary' },
  { value: 'full', label: 'Full history' },
] as const;

const MODEL_MODES = [
  { value: 'off', label: 'None' },
  { value: 'auto', label: 'Auto' },
  { value: 'model', label: 'Choose' },
] as const;

const LIMIT_TYPES = [
  { value: 'percent', label: 'Context window' },
  { value: 'tokens', label: 'Tokens' },
] as const;

/** Bounds from `contextSettingsSchema`. */
const THRESHOLD = {
  percent: {
    label: 'Context window limit',
    description: "Compact once this much of the model's context window is full.",
    min: 10,
    max: 100,
    step: 5,
    unit: '%',
    initial: 80,
  },
  tokens: {
    label: 'Token limit',
    description: 'Compact once a chat reaches this many tokens.',
    min: 10_000,
    max: 250_000,
    step: 5_000,
    unit: 'tokens',
    initial: 45_000,
  },
};
const unitOf = (threshold: number) => (threshold > 100 ? 'tokens' : 'percent');

/** The engine's cache namespaces. Model lists save requests, not tokens. */
const SAVINGS = [
  { id: 'compaction', label: 'Compacting chats', entries: 9, tokens: 1_482_000 },
  { id: 'handoff_pruning', label: 'Provider switches', entries: 23, tokens: 391_000 },
  { id: 'git_diff', label: 'Git diffs', entries: 168, tokens: 46_200 },
  { id: 'models_catalog', label: 'Model lists', entries: 6, tokens: 0 },
];
const CHECKPOINTS = 9;
const ALL_ENTRIES = SAVINGS.reduce((sum, entry) => sum + entry.entries, 0);
const ALL_SAVED = SAVINGS.reduce((sum, entry) => sum + entry.tokens, 0);

export const formatTokens = (count: number): string =>
  new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(count);

/** Lives in the mock root, so values survive switching sections and the Project page can read them. */
export function createContextMock() {
  const [values, setValues] = createStore<ContextValues>({ ...DEFAULT_CONTEXT });
  const [cleared, setCleared] = createSignal(MOCK_PARAMS.get('cache') === 'empty');
  return {
    values,
    set: <K extends keyof ContextValues>(key: K, value: ContextValues[K]) =>
      setValues((draft) => {
        draft[key] = value;
      }),
    cleared,
    clear: () => setCleared(true),
  };
}

export type ContextMockApi = ReturnType<typeof createContextMock>;

export const contextTokensSaved = (api: ContextMockApi): number => (api.cleared() ? 0 : ALL_SAVED);

/** What `auto` can call directly: a server on this device, or a provider with an API key. */
const canSummarise = (provider: MockProvider): boolean =>
  provider.on &&
  provider.apiStyle === 'openai' &&
  provider.models.length > 0 &&
  (provider.kind === 'local' || provider.hasKey);

/** The order the engine's `auto` tries them in. */
const automaticProvider = (providers: readonly MockProvider[]): MockProvider | undefined => {
  const usable = providers.filter(canSummarise);
  return (
    usable.find((provider) => provider.kind === 'local') ??
    usable.find((provider) => provider.vendorId === 'openrouter') ??
    usable.find((provider) => provider.kind === 'custom')
  );
};

/** How a row shows one value, for display next to a project's override. */
export function contextValueLabel(
  key: keyof ContextValues,
  value: ContextValues[keyof ContextValues],
  harnesses: HarnessMockApi,
): string {
  if (typeof value === 'boolean') return value ? 'On' : 'Off';
  if (key === 'compactAt') return Number(value) > 100 ? String(value) : `${value}%`;
  if (key === 'switchLimit') return String(value);
  if (key === 'switchMode') return value === 'lean' ? 'Lean summary' : 'Full history';
  if (value === 'off') return 'None';
  if (value === 'auto') return 'Auto';
  return harnessModelLabel(harnesses, String(value)) ?? 'Not available';
}

export interface ContextRowsProps {
  readonly part: 'chats' | 'switching' | 'output';
  readonly providers: ProviderMockApi;
  readonly harnesses: HarnessMockApi;
  readonly idPrefix: string;
  readonly value: <K extends keyof ContextValues>(key: K) => ContextValues[K];
  readonly set: <K extends keyof ContextValues>(key: K, value: ContextValues[K]) => void;
  /** A project's way back to the app value. Without it, the number fields offer the default instead. */
  readonly back?: (key: keyof ContextValues, label: string) => JSX.Element;
}

/** One section's worth of setting rows. */
export function ContextRows(props: ContextRowsProps) {
  const id = (key: keyof ContextValues) => `${props.idPrefix}.${key}`;
  const model = () => props.value('summaryModel');
  const modelMode = () => (model() === 'off' || model() === 'auto' ? model() : 'model');
  // Remembers the pick while the row is on Off or Auto.
  const [picked, setPicked] = createSignal<string>();
  const shownModel = () =>
    modelMode() === 'model' ? model() : (picked() ?? firstHarnessModel(props.harnesses));
  const modelGone = () =>
    modelMode() === 'model' && harnessModelLabel(props.harnesses, model()) === undefined;
  const modelNote = (): string => {
    if (modelGone()) return "That model isn't available, so summaries are made without one.";
    if (model() === 'off') return 'Summaries are built from the chat without a model.';
    if (modelMode() === 'model') return 'This model writes the summaries.';
    const provider = automaticProvider(props.providers.mine());
    return provider
      ? `Uses ${provider.name} right now. Local models come first, then API keys.`
      : 'Nothing to use yet. Add a local server or an OpenRouter key.';
  };
  const pickModel = (value: string) => {
    setPicked(value);
    props.set('summaryModel', value);
  };

  const limitType = () => unitOf(props.value('compactAt'));
  const threshold = () => THRESHOLD[limitType()];
  // Trying the other type and coming back keeps the number that was there.
  const kept = { percent: THRESHOLD.percent.initial, tokens: THRESHOLD.tokens.initial };
  const setLimitType = (unit: keyof typeof THRESHOLD) => {
    if (unit === limitType()) return;
    const now = props.value('compactAt');
    kept[unitOf(now)] = now;
    props.set('compactAt', kept[unit]);
  };

  const toggle = (
    key: 'autoCompact' | 'shortenOutput' | 'collapseChecks',
    label: string,
    description: string,
    glyph: RowGlyph,
  ) => (
    <PropertyRow
      label={label}
      description={description}
      settingId={id(key)}
      leading={rowIcon(glyph)}
    >
      {props.back?.(key, label)}
      <Switch ariaLabel={label} checked={props.value(key)} onChange={(on) => props.set(key, on)} />
    </PropertyRow>
  );

  return (
    <>
      <Show when={props.part === 'chats'}>
        {toggle(
          'autoCompact',
          'Compact in the background',
          'Summarises older messages after a reply, once a chat gets long.',
          ListCollapse,
        )}
        <PropertyRow
          label="Compact based on"
          description="What decides that a chat is long enough."
          settingId={`${props.idPrefix}.compactBy`}
          leading={rowIcon(ArrowDataTransferVertical)}
          disabled={!props.value('autoCompact')}
        >
          <SegmentedControl
            ariaLabel="Compact based on"
            value={limitType()}
            options={LIMIT_TYPES}
            disabled={!props.value('autoCompact')}
            onChange={setLimitType}
          />
        </PropertyRow>
        <PropertyRow
          label={threshold().label}
          description={threshold().description}
          settingId={id('compactAt')}
          leading={rowIcon(Gauge)}
          disabled={!props.value('autoCompact')}
        >
          {props.back?.('compactAt', threshold().label)}
          <NumberStepper
            ariaLabel={threshold().label}
            value={props.value('compactAt')}
            min={threshold().min}
            max={threshold().max}
            step={threshold().step}
            unit={threshold().unit}
            defaultValue={props.back ? undefined : threshold().initial}
            disabled={!props.value('autoCompact')}
            onChange={(value) => props.set('compactAt', value)}
          />
        </PropertyRow>
        {/* Stays available with automatic compacting off: compacting a chat by hand uses it too. */}
        <PropertyRow
          label="Summary model"
          description={
            <span role="status" class={modelGone() ? 'ura-set-error-text' : undefined}>
              {modelNote()}
            </span>
          }
          settingId={id('summaryModel')}
          leading={rowIcon(Sparkles)}
        >
          {props.back?.('summaryModel', 'Summary model')}
          <SegmentedControl
            ariaLabel="Summary model"
            value={modelMode()}
            options={MODEL_MODES}
            onChange={(mode) =>
              mode === 'model' ? pickModel(shownModel()) : props.set('summaryModel', mode)
            }
          />
        </PropertyRow>
        <Collapse open={modelMode() === 'model'} fade class="ura-set-allo-options">
          <PropertyRow
            label="Model"
            description="Any harness works, even one this chat doesn't use."
            settingId={`${id('summaryModel')}.choice`}
          >
            <HarnessModelField
              harnesses={props.harnesses}
              value={shownModel()}
              onChange={pickModel}
            />
          </PropertyRow>
        </Collapse>
      </Show>

      <Show when={props.part === 'switching'}>
        <PropertyRow
          label="Chat handoff"
          description={
            props.value('switchMode') === 'lean'
              ? 'The new model gets a summary plus the latest messages.'
              : 'The new model gets the messages themselves, newest first, up to the limit.'
          }
          settingId={id('switchMode')}
          leading={rowIcon(ArrowDataTransferVertical)}
        >
          {props.back?.('switchMode', 'Chat handoff')}
          <SegmentedControl
            ariaLabel="Chat handoff"
            value={props.value('switchMode')}
            options={SWITCH_MODES}
            onChange={(value) => props.set('switchMode', value)}
          />
        </PropertyRow>
        <PropertyRow
          label="Handoff limit"
          description="The most a handoff may send. Higher keeps more detail but costs more."
          settingId={id('switchLimit')}
          leading={rowIcon(SlidersHorizontal)}
        >
          {props.back?.('switchLimit', 'Handoff limit')}
          <NumberStepper
            ariaLabel="Handoff limit"
            value={props.value('switchLimit')}
            min={2000}
            max={64_000}
            step={1000}
            unit="tokens"
            defaultValue={props.back ? undefined : DEFAULT_CONTEXT.switchLimit}
            onChange={(value) => props.set('switchLimit', value)}
          />
        </PropertyRow>
      </Show>

      <Show when={props.part === 'output'}>
        {toggle(
          'shortenOutput',
          'Shorten long output',
          'Over 3,000 tokens, agents get a preview and can search the rest.',
          FileText,
        )}
        {toggle(
          'collapseChecks',
          'Collapse passing checks',
          'A test or build that passes becomes one line. Failures are never collapsed.',
          ListChecks,
        )}
      </Show>
    </>
  );
}

const SECTIONS = [
  { part: 'chats', title: 'Long chats' },
  { part: 'switching', title: 'Switching providers' },
  { part: 'output', title: 'Tool output' },
] as const;

const TABS = [
  ...SECTIONS.map(({ part, title }) => ({ id: part, label: title })),
  { id: 'cache', label: 'Local cache' },
];

const sectionId = (id: string) => `ura-set-context-${id}`;

export function ContextPage(props: {
  readonly api: ContextMockApi;
  readonly providers: ProviderMockApi;
  readonly harnesses: HarnessMockApi;
}) {
  const total = () => contextTokensSaved(props.api);
  return (
    <div class="ura-set-appearance">
      <AnchorTabs ariaLabel="Context sections" tabs={TABS} sectionId={sectionId} />
      <div class="ura-set-sections ura-set-sections-single">
        <For each={SECTIONS}>
          {(section) => (
            <section
              id={sectionId(section.part)}
              class="ura-set-section"
              aria-labelledby={`ura-set-h-context-${section.part}`}
            >
              <h3 id={`ura-set-h-context-${section.part}`} class="ura-set-section-title">
                {section.title}
              </h3>
              <PropertyGroup label={section.title}>
                <ContextRows
                  part={section.part}
                  providers={props.providers}
                  harnesses={props.harnesses}
                  idPrefix="context"
                  value={(key) => props.api.values[key]}
                  set={props.api.set}
                />
              </PropertyGroup>
            </section>
          )}
        </For>

        <section
          id={sectionId('cache')}
          class="ura-set-section"
          aria-labelledby="ura-set-h-context-cache"
        >
          <h3 id="ura-set-h-context-cache" class="ura-set-section-title">
            Local cache
          </h3>
          <PropertyGroup label="Local cache">
            <PropertyRow
              label="Tokens saved"
              description={
                total() > 0
                  ? `${ALL_ENTRIES} cache entries and ${CHECKPOINTS} saved chat summaries on this device.`
                  : `The cache is empty. ${CHECKPOINTS} saved chat summaries on this device.`
              }
              settingId="context.savings"
              leading={rowIcon(Zap)}
            >
              <span class="ura-set-saved-total">{formatTokens(total())}</span>
            </PropertyRow>
            <Collapse open={total() > 0} fade class="ura-set-saved-block">
              <dl class="ura-set-saved">
                <For each={SAVINGS}>
                  {(entry) => (
                    <>
                      <dt>{entry.label}</dt>
                      <dd aria-hidden="true">
                        <span style={{ '--sm-share': `${(entry.tokens / ALL_SAVED) * 100}%` }} />
                      </dd>
                      <dd class="ura-set-saved-entries">{entry.entries} entries</dd>
                      <dd>{formatTokens(entry.tokens)}</dd>
                    </>
                  )}
                </For>
              </dl>
            </Collapse>
            <PropertyRow
              label="Clear cache"
              description="Also resets the count above. Chats and their summaries stay."
              settingId="context.clear"
              leading={rowIcon(Trash2)}
              disabled={total() === 0}
            >
              <HoldToConfirmButton
                variant="secondary"
                label="Hold to clear"
                holdingLabel="Keep holding"
                confirmedLabel="Cleared"
                resetAfterMs={1200}
                disabled={total() === 0}
                onConfirm={() => props.api.clear()}
              />
            </PropertyRow>
          </PropertyGroup>
        </section>
      </div>
    </div>
  );
}
