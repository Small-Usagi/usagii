/**
 * A model choice as a settings field: the composer's own model picker (harness tabs, provider groups, reasoning levels),
 * the way the Subagents page uses it, over the mock's harnesses and providers. A choice is one string,
 * `<harnessId>|<providerId>|<modelId>|<effort>`, with empty provider and model for the harness's default model.
 */
import { createMemo, createSignal } from 'solid-js';
import {
  EFFORT_LEVEL_IDS,
  type EffortLevelId,
  effortIdAt,
} from '../../components/chat/composer/effort-levels';
import { HarnessIcon } from '../../components/chat/composer/harness-icons';
import { ModelEffortCapsule } from '../../components/chat/composer/ModelEffortCapsule';
import type { PickerModel } from '../../components/chat/composer/ModelPickerGroup';
import type { HarnessMockApi } from './harness-mock';

const DEFAULT_MODEL = 'Default model';
const DEFAULT_EFFORT = effortIdAt(0);

const parse = (value: string) => {
  const [harnessId = '', providerId = '', modelId = '', effort = DEFAULT_EFFORT] = value.split('|');
  return { harnessId, providerId, modelId, effort };
};

const usable = (harnesses: HarnessMockApi) =>
  harnesses.rows().filter((row) => row.installed && row.on);
const ready = (row: { state: string; usesKeys: boolean }) =>
  row.usesKeys || row.state === 'signed_in';

function modelsOf(harnesses: HarnessMockApi, harnessId: string): PickerModel[] {
  const row = harnesses.rows().find((entry) => entry.id === harnessId);
  return [
    { modelId: '', displayName: DEFAULT_MODEL, provider: row?.name ?? harnessId },
    ...(row?.picksModel ? harnesses.providersOf(harnessId) : []).flatMap((provider) =>
      provider.models
        .filter((model) => model.on && !model.imageModel)
        .map((model) => ({
          modelId: model.modelId,
          displayName: model.name,
          provider: provider.name,
          providerId: provider.id,
          ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
          efforts: EFFORT_LEVEL_IDS.filter((level) => model.reasoning.includes(level)),
        })),
    ),
  ];
}

/** The first harness that can run now, on its default model. */
export const firstHarnessModel = (harnesses: HarnessMockApi): string =>
  `${usable(harnesses).find(ready)?.id ?? ''}|||${DEFAULT_EFFORT}`;

/** What the app starts new sessions with: the first model a usable harness really offers. */
export function appModel(harnesses: HarnessMockApi): string {
  for (const row of usable(harnesses).filter(ready)) {
    const model = modelsOf(harnesses, row.id).find((entry) => entry.modelId !== '');
    if (model) return `${row.id}|${model.providerId ?? ''}|${model.modelId}|${DEFAULT_EFFORT}`;
  }
  return firstHarnessModel(harnesses);
}

/** What a choice is called, or `undefined` once its harness or model is gone. */
export function harnessModelLabel(harnesses: HarnessMockApi, value: string): string | undefined {
  const { harnessId, providerId, modelId } = parse(value);
  const row = usable(harnesses).find((entry) => entry.id === harnessId);
  if (!row || !ready(row)) return undefined;
  const model = modelsOf(harnesses, harnessId).find(
    (entry) => entry.modelId === modelId && (entry.providerId ?? '') === providerId,
  );
  return model && `${model.displayName}, ${row.name}`;
}

export function HarnessModelField(props: {
  readonly harnesses: HarnessMockApi;
  readonly value: string;
  /** `row` drops the border, for a list row that has its own. */
  readonly surface?: 'field' | 'row';
  readonly onChange: (value: string) => void;
}) {
  const [pickerOpen, setPickerOpen] = createSignal(false);
  const [effortOpen, setEffortOpen] = createSignal(false);
  const [browsed, setBrowsed] = createSignal<string>();
  const [favorites, setFavorites] = createSignal<ReadonlySet<string>>(new Set());

  const chosen = createMemo(() => parse(props.value));
  const tab = () => browsed() ?? chosen().harnessId;
  const key = (providerId: string | undefined, modelId: string) => `${providerId ?? ''}|${modelId}`;
  const models = createMemo(() =>
    modelsOf(props.harnesses, tab()).map((model) => ({
      ...model,
      favorite: favorites().has(key(model.providerId, model.modelId)),
    })),
  );
  const current = createMemo(() =>
    modelsOf(props.harnesses, chosen().harnessId).find(
      (model) =>
        model.modelId === chosen().modelId && (model.providerId ?? '') === chosen().providerId,
    ),
  );
  // A memo owns the icons: the picker reads this list inside its effects, where nothing may be created.
  const tabs = createMemo(() =>
    usable(props.harnesses).map((row) => ({
      id: row.id,
      name: row.name,
      icon: <HarnessIcon id={row.id} />,
      inUse: row.id === chosen().harnessId,
      ...(ready(row) ? {} : { unavailable: 'Signed out' }),
    })),
  );
  const pick = (harnessId: string, providerId: string, modelId: string, effort: string) =>
    props.onChange([harnessId, providerId, modelId, effort].join('|'));

  return (
    <ModelEffortCapsule
      surface={props.surface ?? 'field'}
      popoverPlacement="down"
      effortShortcut={false}
      harnesses={tabs()}
      activeHarnessId={tab()}
      onSelectTab={setBrowsed}
      models={models()}
      selectedModelId={tab() === chosen().harnessId ? chosen().modelId : undefined}
      selectedProviderId={
        tab() === chosen().harnessId ? chosen().providerId || undefined : undefined
      }
      onSelectModel={(harnessId, modelId, providerId) =>
        pick(harnessId, providerId ?? '', modelId, chosen().effort)
      }
      onToggleFavorite={(_harnessId, modelId, providerId) =>
        setFavorites((before) => {
          const next = new Set(before);
          if (!next.delete(key(providerId, modelId))) next.add(key(providerId, modelId));
          return next;
        })
      }
      onAddProvider={() => setPickerOpen(false)}
      modelName={current()?.displayName ?? 'Not available'}
      harnessLabel={
        props.harnesses.rows().find((row) => row.id === chosen().harnessId)?.name ?? undefined
      }
      effort={Math.max(0, EFFORT_LEVEL_IDS.indexOf(chosen().effort as EffortLevelId))}
      onEffortChange={(index) => {
        const { harnessId, providerId, modelId } = chosen();
        pick(harnessId, providerId, modelId, effortIdAt(index));
      }}
      effortDisabled={!current()?.efforts?.length}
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
