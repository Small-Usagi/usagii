import type { JSX } from '@solidjs/web';
import { createMemo, createSignal } from 'solid-js';
import type { ChatSession } from '../../lib/chat-session';
import {
  type CatalogModel,
  catalogWithHarnessDefault,
  type HarnessTab,
  harnessTabs,
  visibleHarnessTabs,
} from '../../lib/model-catalog';
import { syncFlush, withoutSyncFlush } from '../../lib/sync-signal';
import { usePrimitiveTranslate } from '../primitives/shared';
import type { ComposerModelSource } from './Composer';
import { EFFORT_LEVEL_IDS, effortIdAt, effortIndexOf } from './composer/effort-levels';
import { HarnessIcon } from './composer/harness-icons';
import { ModelEffortCapsule } from './composer/ModelEffortCapsule';
import type { PickerHarness } from './composer/ModelHarnessStrip';

/** Picker row for "let the harness use its own default"; sent as no modelId. */
const HARNESS_DEFAULT_MODEL = '__harness-default__';

export interface SideChatModelCapsuleProps {
  /** The main chat session whose composer selection the side composer inherits and edits. */
  readonly session: ChatSession;
  readonly models?: ComposerModelSource;
}

/**
 * The side chat's model + effort capsule: the composer's own `<ModelEffortCapsule />` wired with
 * the same catalog, tab and effort rules as the main composer, bound to the shared composer
 * selection that side-thread sends inherit.
 */
export function SideChatModelCapsule(props: SideChatModelCapsuleProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [pickerOpen, setPickerOpen] = createSignal(false);
  const [effortOpen, setEffortOpen] = createSignal(false);

  const currentTabId = (): string =>
    props.session.route() === 'acp'
      ? (props.session.selectedHarnessId() ?? '')
      : props.session.route();
  const [browsedTabId, setPickerTabId] = createSignal(currentTabId());
  const providers = () => props.models?.providers?.() ?? [];
  const catalogFor = (tab: HarnessTab | undefined): CatalogModel[] =>
    tab
      ? catalogWithHarnessDefault({
          tab,
          harnesses: props.session.harnesses(),
          models: props.models?.registry?.() ?? [],
          providers: providers(),
          defaultModelId: HARNESS_DEFAULT_MODEL,
          defaultLabel: t('chat.composer.model.default'),
          isLocalFavorite: (id, target) => props.session.isLocalFavorite(id, target),
        })
      : [];
  const tabs = createMemo<readonly HarnessTab[]>(() => {
    const harnesses = props.session.harnesses();
    return harnessTabs(harnesses).map((tab) =>
      harnesses.some((h) => h.harnessId === tab.harnessId && h.endpointOnly)
        ? { ...tab, available: catalogFor(tab).length > 0 }
        : tab,
    );
  });
  const visibleTabs = createMemo(() =>
    visibleHarnessTabs(tabs(), props.session.harnessPicker(), currentTabId()),
  );
  const pickerTabId = () =>
    visibleTabs().some((tab) => tab.id === browsedTabId()) ? browsedTabId() : currentTabId();
  const tabById = (id: string) => tabs().find((tab) => tab.id === id);
  const currentCatalog = createMemo(() => catalogFor(tabById(currentTabId())));
  const currentModelId = (): string | undefined =>
    props.session.modelId() ??
    currentCatalog().find((model) => model.default)?.modelId ??
    currentCatalog()[0]?.modelId;
  const currentModel = () =>
    currentCatalog().find(
      (model) =>
        model.modelId === currentModelId() &&
        (model.providerId ?? null) === props.session.providerId(),
    );
  const effortDisabled = () => currentModel()?.reasoningEffort === 'unsupported';
  const pickerModels = createMemo(() => {
    const tab = tabById(pickerTabId());
    if (!tab?.available) return [];
    return tab.id === currentTabId() ? currentCatalog() : catalogFor(tab);
  });
  const pickerRows = createMemo(() =>
    pickerModels().map((model) =>
      model.reasoningEffort === 'supported' ? { ...model, efforts: EFFORT_LEVEL_IDS } : model,
    ),
  );
  const pickerHarnesses = createMemo<readonly PickerHarness[]>(() =>
    visibleTabs().map((tab) => ({
      id: tab.id,
      name: tab.name,
      icon: <HarnessIcon id={tab.id} />,
      inUse: tab.id === currentTabId(),
      ...(tab.available ? {} : { unavailable: t('chat.composer.harnessUnavailable') }),
    })),
  );
  const selectModel = (tabId: string, modelId: string, providerId?: string): void => {
    const tab = tabById(tabId);
    if (!tab?.available) return;
    const normalizedModelId = modelId === HARNESS_DEFAULT_MODEL ? null : modelId;
    withoutSyncFlush(() => {
      if (tab.route !== props.session.route()) props.session.setRoute(tab.route);
      if (tab.route === 'acp' && tab.harnessId) props.session.setSelectedHarnessId(tab.harnessId);
      props.session.setModelSelection(
        { modelId: normalizedModelId, providerId },
        { route: tab.route, harnessId: tab.harnessId ?? null },
      );
      props.session.setDefaultNewSession?.({
        route: tab.route,
        harnessId: tab.route === 'acp' ? (tab.harnessId ?? null) : null,
        modelId: normalizedModelId,
        providerId: providerId ?? null,
      });
    });
    syncFlush();
    setPickerOpen(false);
  };
  const toggleFavorite = (tabId: string, modelId: string, providerId?: string): void => {
    const tab = tabById(tabId);
    if (!tab) return;
    const catalog = tab.id === pickerTabId() ? pickerModels() : catalogFor(tab);
    const model = catalog.find(
      (entry) => entry.modelId === modelId && entry.providerId === providerId,
    );
    if (!model) return;
    if (model.routeId && props.models?.toggleRegistryFavorite) {
      props.models.toggleRegistryFavorite(model.routeId);
      return;
    }
    props.session.setLocalFavorite(modelId, !model.favorite, {
      route: tab.route,
      harnessId: tab.harnessId ?? null,
    });
  };

  return (
    <ModelEffortCapsule
      harnesses={pickerHarnesses()}
      activeHarnessId={pickerTabId()}
      onSelectTab={setPickerTabId}
      models={pickerRows()}
      selectedModelId={pickerTabId() === currentTabId() ? currentModelId() : undefined}
      selectedProviderId={props.session.providerId() ?? undefined}
      onSelectModel={selectModel}
      onToggleFavorite={toggleFavorite}
      onAddProvider={() => {
        setPickerOpen(false);
        props.models?.onAddProvider?.();
      }}
      onOpenProviders={
        props.models?.onOpenProviders
          ? () => {
              setPickerOpen(false);
              props.models?.onOpenProviders?.();
            }
          : undefined
      }
      onOpenHarnesses={
        props.models?.onOpenHarnesses
          ? () => {
              setPickerOpen(false);
              props.models?.onOpenHarnesses?.();
            }
          : undefined
      }
      modelName={currentModel()?.displayName}
      effort={effortIndexOf(props.session.effort())}
      onEffortChange={(index) => props.session.setEffort(effortIdAt(index))}
      effortDisabled={effortDisabled()}
      pickerOpen={pickerOpen()}
      effortOpen={effortOpen()}
      setPickerOpen={(open) => {
        if (open) setPickerTabId(currentTabId());
        setPickerOpen(open);
      }}
      setEffortOpen={setEffortOpen}
    />
  );
}
