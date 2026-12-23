/**
 * A model choice as a settings field: the composer's own model picker (harness tabs, provider groups, effort).
 *
 *     const source = useHarnessModels();
 *     <HarnessModelField value={role().model} onChange={(model) => save({ model })} />
 *     harnessModelLabel(source, role().model)   // "GPT-5.6, Codex", or undefined once it can't run any more
 *     firstHarnessModel(source)                 // a sensible start value: the first usable harness, default model
 *
 * Store the value with `harnessModelChoiceSchema` from `@usagii/shared`. `AppShell` provides the data; in tests wrap
 * with `<HarnessModelsContext value={{ session, models }}>`.
 */
import type { HarnessModelChoice } from '@usagii/shared';
import { createContext, createMemo, createSignal, useContext } from 'solid-js';
import type { ComposerModelSource } from '../../../components/chat/Composer';
import {
  EFFORT_LEVEL_IDS,
  effortIdAt,
  effortIndexOf,
} from '../../../components/chat/composer/effort-levels';
import { HarnessIcon } from '../../../components/chat/composer/harness-icons';
import { ModelEffortCapsule } from '../../../components/chat/composer/ModelEffortCapsule';
import { usePrimitiveTranslate } from '../../../components/primitives';
import type { ChatSession } from '../../../lib/chat-session';
import {
  type CatalogModel,
  catalogWithHarnessDefault,
  type HarnessTab,
  harnessTabs,
  visibleHarnessTabs,
} from '../../../lib/model-catalog';

/** Picker row for the harness's own default model; saved as `modelId: null`. */
const DEFAULT_MODEL = '__harness-default__';

/** The same reactive data the composer picks from. */
export interface HarnessModels {
  readonly session: Pick<
    ChatSession,
    'harnesses' | 'harnessPicker' | 'isLocalFavorite' | 'setLocalFavorite'
  >;
  readonly models: ComposerModelSource;
}

export const HarnessModelsContext = createContext<HarnessModels | null>(null);

/** The harnesses and models of the running app. Call it in a component body. */
export function useHarnessModels(): HarnessModels {
  const source = useContext(HarnessModelsContext);
  if (!source) throw new Error('useHarnessModels: no HarnessModelsContext above this component');
  return source;
}

function catalogOf(source: HarnessModels, tab: HarnessTab, defaultLabel: string): CatalogModel[] {
  return catalogWithHarnessDefault({
    tab,
    harnesses: source.session.harnesses(),
    models: source.models.registry?.() ?? [],
    providers: source.models.providers?.() ?? [],
    planAccess: source.models.planAccess?.() ?? [],
    defaultModelId: DEFAULT_MODEL,
    defaultLabel,
    isLocalFavorite: (id, target) => source.session.isLocalFavorite(id, target),
  });
}

function tabsOf(source: HarnessModels): HarnessTab[] {
  const harnesses = source.session.harnesses();
  return harnessTabs(harnesses)
    .filter((tab) => tab.route === 'acp')
    .map((tab) =>
      harnesses.some((entry) => entry.harnessId === tab.id && entry.endpointOnly)
        ? { ...tab, available: catalogOf(source, tab, '').length > 0 }
        : tab,
    );
}

/** The row a choice points at. `modelId: null` is the row the harness marks as its default. */
const findModel = (catalog: readonly CatalogModel[], choice: HarnessModelChoice) =>
  catalog.find((model) =>
    choice.modelId === null
      ? model.default === true
      : model.modelId === choice.modelId && (model.providerId ?? null) === choice.providerId,
  );

/** The first harness of the picker that can run now, on its default model. `null` when none can. */
export function firstHarnessModel(source: HarnessModels): HarnessModelChoice | null {
  const tab = visibleHarnessTabs(tabsOf(source), source.session.harnessPicker(), '')[0];
  return tab ? { harnessId: tab.id, providerId: null, modelId: null, effort: 'default' } : null;
}

/** "Model, Harness" (only the harness for its default model), or `undefined` when the choice can't run. */
export function harnessModelLabel(
  source: HarnessModels,
  choice: HarnessModelChoice,
): string | undefined {
  const tab = tabsOf(source).find((entry) => entry.id === choice.harnessId);
  if (!tab?.available || source.session.harnessPicker().hidden.includes(tab.id)) return undefined;
  if (choice.modelId === null) return tab.name;
  const model = findModel(catalogOf(source, tab, ''), choice);
  return model && `${model.displayName}, ${tab.name}`;
}

export function HarnessModelField(props: {
  /** `null` shows "Select model"; the first pick sets it. */
  readonly value: HarnessModelChoice | null;
  readonly onChange: (value: HarnessModelChoice) => void;
  /** `row` drops the border, for a list row that has its own. */
  readonly surface?: 'field' | 'row';
  readonly disabled?: boolean;
}) {
  const t = usePrimitiveTranslate();
  const source = useHarnessModels();
  const [pickerOpen, setPickerOpen] = createSignal(false);
  const [effortOpen, setEffortOpen] = createSignal(false);
  const [browsed, setBrowsed] = createSignal<string>();

  const chosenId = () => props.value?.harnessId ?? '';
  const allTabs = createMemo(() => tabsOf(source));
  const tabs = createMemo(() =>
    visibleHarnessTabs(allTabs(), source.session.harnessPicker(), chosenId()),
  );
  const activeId = () => {
    const id = browsed() ?? chosenId();
    return tabs().some((tab) => tab.id === id) ? id : (tabs()[0]?.id ?? '');
  };
  const catalogFor = (id: string) => {
    const tab = allTabs().find((entry) => entry.id === id);
    return tab?.available ? catalogOf(source, tab, t('chat.composer.model.default')) : [];
  };
  const current = createMemo(() => {
    const value = props.value;
    return value ? findModel(catalogFor(value.harnessId), value) : undefined;
  });
  const rows = createMemo(() =>
    catalogFor(activeId()).map((model) =>
      model.reasoningEffort === 'supported' ? { ...model, efforts: EFFORT_LEVEL_IDS } : model,
    ),
  );
  // A memo owns the icons: the picker reads this list inside its effects, where nothing may be created.
  const pickerTabs = createMemo(() =>
    tabs().map((tab) => ({
      id: tab.id,
      name: tab.name,
      icon: <HarnessIcon id={tab.id} />,
      inUse: tab.id === chosenId(),
      ...(tab.available ? {} : { unavailable: t('chat.composer.harnessUnavailable') }),
    })),
  );
  const modelName = () => {
    if (!props.value) return undefined;
    return current()?.displayName ?? props.value.modelId ?? t('chat.composer.model.default');
  };
  // Picking a level in the model list reports the model and then the effort, before the new value came back.
  let picked: HarnessModelChoice | null = null;
  const change = (next: HarnessModelChoice) => {
    picked = next;
    queueMicrotask(() => {
      picked = null;
    });
    props.onChange(next);
  };
  const leaveTo = (go: (() => void) | undefined) =>
    go &&
    (() => {
      setPickerOpen(false);
      go();
    });

  return (
    <ModelEffortCapsule
      surface={props.surface ?? 'field'}
      popoverPlacement="down"
      effortShortcut={false}
      disabled={props.disabled}
      harnesses={pickerTabs()}
      activeHarnessId={activeId()}
      onSelectTab={setBrowsed}
      models={rows()}
      selectedModelId={activeId() === chosenId() ? current()?.modelId : undefined}
      selectedProviderId={activeId() === chosenId() ? current()?.providerId : undefined}
      onSelectModel={(harnessId, modelId, providerId) =>
        change({
          harnessId,
          providerId: providerId ?? null,
          modelId: modelId === DEFAULT_MODEL ? null : modelId,
          effort: props.value?.effort ?? 'default',
        })
      }
      onToggleFavorite={(harnessId, modelId, providerId) => {
        const model = catalogFor(harnessId).find(
          (entry) => entry.modelId === modelId && entry.providerId === providerId,
        );
        if (!model || modelId === DEFAULT_MODEL) return;
        if (model.routeId && source.models.toggleRegistryFavorite) {
          source.models.toggleRegistryFavorite(model.routeId);
        } else {
          source.session.setLocalFavorite(modelId, !model.favorite, { route: 'acp', harnessId });
        }
      }}
      onAddProvider={() => leaveTo(source.models.onAddProvider)?.()}
      onOpenProviders={leaveTo(source.models.onOpenProviders)}
      onOpenHarnesses={leaveTo(source.models.onOpenHarnesses)}
      modelName={modelName()}
      harnessLabel={
        props.value
          ? (allTabs().find((tab) => tab.id === chosenId())?.name ?? chosenId())
          : undefined
      }
      effort={effortIndexOf(props.value?.effort ?? 'default')}
      onEffortChange={(index) => {
        const base = picked ?? props.value;
        if (base) change({ ...base, effort: effortIdAt(index) });
      }}
      effortDisabled={!props.value || current()?.reasoningEffort === 'unsupported'}
      pickerOpen={pickerOpen()}
      effortOpen={effortOpen()}
      setPickerOpen={(open) => {
        if (open) setBrowsed(undefined);
        setPickerOpen(open);
      }}
      setEffortOpen={setEffortOpen}
    />
  );
}
