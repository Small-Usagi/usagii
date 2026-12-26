/**
 * Models of one provider: switch them on and off, find new ones, and add or edit one by hand (fields in pairs,
 * reasoning levels, modalities, two switches). Models that come with a plan are listed without controls.
 */
import type { JSX } from '@solidjs/web';
import { endpointModelSchema, type ModelModality } from '@usagii/shared';
import {
  createEffect,
  createMemo,
  createSignal,
  createStore,
  createUniqueId,
  For,
  Show,
  untrack,
} from 'solid-js';
import type { CatalogKey } from '../../../i18n/types';
import type { ProviderSession } from '../../../lib/provider-session';
import { Button } from '../../../primitives/controls/Button';
import { Input } from '../../../primitives/controls/Input';
import { Switch } from '../../../primitives/controls/Switch';
import { DashedOutline } from '../../../primitives/display/DashedOutline';
import {
  Brain,
  DownloadTray,
  FileText,
  Image as ImageIcon,
  Pencil,
  Plus,
  Trash2,
  Type as TypeIcon,
  Video,
  Volume2,
  Wrench,
} from '../../../primitives/icon';
import { Collapse, createFlipList } from '../../../primitives/motion';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { endpointError, ReasoningChipInput } from '../../CustomEndpoints';
import { type RowGlyph, SearchField } from '../shared/SettingsRows';
import {
  type Account,
  type AccountModel,
  accountModels,
  modelsEditable,
  modelsKnown,
  parseTokens,
  toEndpointModel,
  tokenText,
} from './provider-data';

const KINDS: readonly {
  readonly id: ModelModality;
  readonly label: CatalogKey;
  readonly icon: RowGlyph;
}[] = [
  { id: 'text', label: 'providers.model.modalityText', icon: TypeIcon },
  { id: 'image', label: 'providers.model.modalityImage', icon: ImageIcon },
  { id: 'audio', label: 'providers.model.modalityAudio', icon: Volume2 },
  { id: 'video', label: 'providers.model.modalityVideo', icon: Video },
  { id: 'pdf', label: 'providers.model.modalityPdf', icon: FileText },
];

/** Gateways list hundreds of models; this many are drawn at a time. */
const PAGE = 40;

const NEW_MODEL: AccountModel = {
  modelId: '',
  name: '',
  on: true,
  contextWindow: null,
  maxOutput: null,
  reasoning: [],
  reads: ['text'],
  creates: ['text'],
  tools: true,
  imageModel: false,
  fromPlan: false,
};

export function ModelSection(props: {
  readonly id: string;
  readonly session: ProviderSession;
  readonly account: Account;
  /** In the user's list; before that there is nothing to show. */
  readonly added: boolean;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [query, setQuery] = createSignal('');
  const [shown, setShown] = createSignal(PAGE);
  const [adding, setAdding] = createSignal(false);
  const [editing, setEditing] = createSignal<string | null>(null);
  const [error, setError] = createSignal<string>();
  const editable = () => modelsEditable(props.account);
  const known = () => props.added && modelsKnown(props.session, props.account);
  const count = () => {
    const total = models().length;
    const on = models().filter((entry) => entry.on).length;
    if (on < total) return t('providersPage.models.count', { on, total });
    return total === 1
      ? t('providersPage.count.one')
      : t('providersPage.count.many', { count: total });
  };
  const models = createMemo(() => accountModels(props.session, props.account));
  const byId = createMemo(() => new Map(models().map((entry) => [entry.modelId, entry])));
  const hits = createMemo(() => {
    const text = query().trim().toLowerCase();
    return models().filter((entry) =>
      `${entry.name} ${entry.modelId}`.toLowerCase().includes(text),
    );
  });
  // Ids, not entries: every save returns new objects, and keying on those would close an open editor.
  const ids = createMemo(() =>
    hits()
      .slice(0, shown())
      .map((entry) => entry.modelId),
  );
  const flip = createFlipList({ spring: 'soft' });

  const run = async (work: Promise<unknown>): Promise<boolean> => {
    setError(undefined);
    const done = await work;
    if (done) return true;
    setError(endpointError(t, props.session.errorCode()));
    return false;
  };
  const save = (entry: AccountModel): Promise<boolean> =>
    run(
      props.session.addProviderModel({ providerId: props.account.id, ...toEndpointModel(entry) }),
    );
  const routeOf = (modelId: string) =>
    props.session
      .models()
      .find((route) => route.providerId === props.account.id && route.modelId === modelId);
  const setOn = async (entry: AccountModel, on: boolean): Promise<void> => {
    // A model of a custom endpoint gets the record that holds its switch the first time it is used.
    if (!routeOf(entry.modelId) && !(await save(entry))) return;
    const route = routeOf(entry.modelId);
    if (route) await run(props.session.setModelHidden(route.routeId, !on));
  };

  return (
    <section
      id={props.id}
      class="ura-set-section ura-set-models"
      aria-label={t('providersPage.tabs.models')}
    >
      <div class="ura-set-models-head">
        <h3 class="ura-set-section-title">{t('providersPage.tabs.models')}</h3>
        <Show
          when={known()}
          fallback={<p class="ura-set-section-note">{t('providersPage.models.connect')}</p>}
        >
          <span class="ura-set-models-count">{count()}</span>
          <div class="ura-set-models-tools">
            <Show when={editable()}>
              <FindModels
                session={props.session}
                providerId={props.account.id}
                onFailed={(code) => setError(code && endpointError(t, code))}
              />
            </Show>
            <Show when={models().length > 8 || query() !== ''}>
              <SearchField
                label={t('providersPage.models.search')}
                value={query()}
                onInput={(value) => {
                  setQuery(value);
                  setShown(PAGE);
                }}
              />
            </Show>
          </div>
        </Show>
      </div>
      <Show when={known()}>
        <Show when={error()}>
          {(message) => (
            <p class="ura-set-error-text" role="alert">
              {message()}
            </p>
          )}
        </Show>
        <div class="ura-models-stack">
          <Show when={editable()}>
            <div class="ura-add-model-morph" data-open={adding() ? 'true' : undefined}>
              <Show when={!adding()}>
                <DashedOutline strokeWidth={1.5} />
              </Show>
              <button
                type="button"
                class="ura-add-model-trigger"
                aria-expanded={adding() ? 'true' : 'false'}
                onClick={() => setAdding(true)}
              >
                <Plus class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />
                <span>{t('providersPage.models.add')}</span>
              </button>
              <Collapse open={adding()}>
                <Show when={adding()}>
                  <div class="ura-set-model-card" data-open="true">
                    <ModelForm
                      taken={(id) => byId().get(id)?.fromPlan === false}
                      onCancel={() => setAdding(false)}
                      onSave={async (entry) => {
                        if (await save(entry)) setAdding(false);
                      }}
                    />
                  </div>
                </Show>
              </Collapse>
            </div>
          </Show>
          <Show when={hits().length === 0}>
            <p class="ura-set-kb-empty">
              {query().trim() ? t('providersPage.models.noMatch') : t('providersPage.models.none')}
            </p>
          </Show>
          <ul
            ref={flip}
            class="ura-model-list ura-set-model-list"
            aria-label={t('providersPage.tabs.models')}
          >
            <For each={ids()}>
              {(id) => (
                <Show when={byId().get(id)}>
                  {(entry) => (
                    <ModelRow
                      entry={entry()}
                      open={editing() === id}
                      onOpen={(open) => setEditing(open ? id : null)}
                      onSwitch={(on) => void setOn(entry(), on)}
                      onSave={async (next) => {
                        if (await save(next)) setEditing(null);
                      }}
                      onRemove={async () => {
                        if (await run(props.session.removeProviderModel(props.account.id, id)))
                          setEditing(null);
                      }}
                    />
                  )}
                </Show>
              )}
            </For>
          </ul>
          <Show when={hits().length > shown()}>
            <Button variant="secondary" onClick={() => setShown(shown() + PAGE)}>
              {t('providersPage.models.more', { count: Math.min(PAGE, hits().length - shown()) })}
            </Button>
          </Show>
        </div>
      </Show>
    </section>
  );
}

/** Asks the provider for its list again and says what came of it, right beside the button. */
function FindModels(props: {
  readonly session: ProviderSession;
  readonly providerId: string;
  readonly onFailed: (code: string | undefined) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [looking, setLooking] = createSignal(false);
  const [result, setResult] = createSignal('');
  createEffect(result, (text) => {
    if (!text) return;
    const timer = setTimeout(() => setResult(''), 4000);
    return () => clearTimeout(timer);
  });
  const find = async (): Promise<void> => {
    if (looking()) return;
    setLooking(true);
    setResult('');
    props.onFailed(undefined);
    const diff = await props.session.fetchModels(props.providerId);
    setLooking(false);
    if (!diff?.ok) {
      props.onFailed(diff?.errorCode ?? props.session.errorCode() ?? 'failed');
      return;
    }
    setResult(
      diff.added.length > 0
        ? t('providersPage.models.found', { count: diff.added.length })
        : t('providersPage.models.upToDate'),
    );
  };
  return (
    <>
      <span class="ura-set-models-result" role="status" data-shown={result() ? 'true' : undefined}>
        {result()}
      </span>
      <Button
        variant="secondary"
        loading={looking()}
        loadingLabel={t('providersPage.models.finding')}
        leadingIcon={<DownloadTray class="stroke-icon w-4 h-4" aria-hidden="true" />}
        onClick={() => void find()}
      >
        {t('providersPage.models.find')}
      </Button>
    </>
  );
}

function ModelRow(props: {
  readonly entry: AccountModel;
  readonly open: boolean;
  readonly onOpen: (open: boolean) => void;
  readonly onSwitch: (on: boolean) => void;
  readonly onSave: (entry: AccountModel) => Promise<void>;
  readonly onRemove: () => Promise<void>;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const panelId = createUniqueId();
  const abilities = createMemo(() => [
    ...(props.entry.tools ? [{ label: t('providers.model.toolCalls'), icon: Wrench }] : []),
    ...(props.entry.reasoning.length > 0
      ? [{ label: t('providers.model.reasoningLevels'), icon: Brain }]
      : []),
    ...KINDS.filter((kind) => kind.id !== 'text' && props.entry.reads.includes(kind.id)).map(
      (kind) => ({
        label: t('providersPage.models.reads', { kind: t(kind.label) }),
        icon: kind.icon,
      }),
    ),
  ]);
  const copy = () => (
    <>
      <span class="ura-set-model-title">
        <span class="ura-model-card-name">{props.entry.name}</span>
        <Show when={props.entry.contextWindow}>
          {(count) => (
            <span class="ura-set-model-context">
              {t('providersPage.models.context', { count: tokenText(count()) })}
            </span>
          )}
        </Show>
      </span>
      <Show when={props.entry.name !== props.entry.modelId}>
        <span class="ura-model-card-id">{props.entry.modelId}</span>
      </Show>
    </>
  );
  return (
    <li class="ura-set-model-card" data-flip-item="" data-open={props.open ? 'true' : undefined}>
      <div class="ura-model-card-row">
        <Show
          when={!props.entry.fromPlan}
          fallback={<div class="ura-model-card-info ura-set-model-static">{copy()}</div>}
        >
          <button
            type="button"
            class="ura-model-card-info"
            aria-expanded={props.open ? 'true' : 'false'}
            aria-controls={panelId}
            onClick={() => props.onOpen(!props.open)}
          >
            {copy()}
          </button>
        </Show>
        <div class="ura-model-card-caps">
          <For each={abilities()} keyed={(ability) => ability.label}>
            {(ability) => {
              const Glyph = untrack(() => ability().icon);
              return (
                <span
                  role="img"
                  class="ura-model-cap-chip"
                  aria-label={ability().label}
                  data-tooltip={ability().label}
                >
                  <Glyph class="stroke-icon w-3 h-3" aria-hidden="true" />
                </span>
              );
            }}
          </For>
        </div>
        <Show when={!props.entry.fromPlan}>
          <div class="ura-model-card-controls">
            <Switch
              ariaLabel={t('providersPage.useAria', { name: props.entry.name })}
              checked={props.entry.on}
              onChange={(on) => props.onSwitch(on)}
            />
            <Button
              variant="ghost"
              iconOnly
              ariaLabel={t('providersPage.models.edit', { name: props.entry.name })}
              ariaExpanded={props.open}
              ariaControls={panelId}
              dataTooltip={
                props.open ? t('providersPage.models.close') : t('providersPage.models.editTip')
              }
              onClick={() => props.onOpen(!props.open)}
            >
              <Pencil class="stroke-icon w-4 h-4" aria-hidden="true" />
            </Button>
          </div>
        </Show>
      </div>
      <Collapse id={panelId} open={props.open && !props.entry.fromPlan}>
        <Show when={props.open}>
          <ModelForm
            entry={props.entry}
            onCancel={() => props.onOpen(false)}
            onSave={(entry) => props.onSave(entry)}
            onRemove={() => props.onRemove()}
          />
        </Show>
      </Collapse>
    </li>
  );
}

/** One row of the Modalities card. */
function ModalityRow(props: {
  readonly label: string;
  readonly picked: readonly ModelModality[];
  readonly onToggle: (kind: ModelModality) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const labelId = createUniqueId();
  return (
    <div class="ura-mod-row">
      <span id={labelId} class="ura-mod-row-label">
        {props.label}
      </span>
      <fieldset class="ura-mod-rail border-0 m-0" aria-labelledby={labelId}>
        <For each={KINDS}>
          {(kind) => {
            const Glyph = kind.icon;
            const on = () => props.picked.includes(kind.id);
            return (
              <button
                type="button"
                class="ura-mod-seg"
                aria-pressed={on() ? 'true' : 'false'}
                data-active={on() ? 'true' : undefined}
                onClick={() => props.onToggle(kind.id)}
              >
                <Glyph class="stroke-icon w-3 h-3" aria-hidden="true" />
                <span>{t(kind.label)}</span>
              </button>
            );
          }}
        </For>
      </fieldset>
    </div>
  );
}

function ModelForm(props: {
  readonly entry?: AccountModel;
  /** Whether an id is in use, when adding. */
  readonly taken?: (modelId: string) => boolean;
  readonly onSave: (entry: AccountModel) => Promise<void>;
  readonly onCancel: () => void;
  readonly onRemove?: () => Promise<void>;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const start = untrack(() => {
    const entry = props.entry ?? NEW_MODEL;
    return {
      modelId: entry.modelId,
      name: entry.name,
      context: tokenText(entry.contextWindow),
      output: tokenText(entry.maxOutput),
      reasoning: [...entry.reasoning],
      reads: [...entry.reads],
      creates: [...entry.creates],
      tools: entry.tools,
      imageModel: entry.imageModel,
    };
  });
  const [draft, setDraft] = createStore(structuredClone(start));
  const [tried, setTried] = createSignal(false);
  const [busy, setBusy] = createSignal<'save' | 'remove'>();
  const changed = () => JSON.stringify(draft) !== JSON.stringify(start);
  const flipped = <T,>(list: readonly T[], item: T): T[] =>
    list.includes(item) ? list.filter((one) => one !== item) : [...list, item];

  const idError = () => {
    if (props.entry || !tried()) return undefined;
    const id = draft.modelId.trim();
    if (!id) return t('providersPage.model.idMissing');
    if (!endpointModelSchema.shape.modelId.safeParse(id).success)
      return t('providersPage.model.idBad');
    return props.taken?.(id) ? t('providersPage.model.idTaken') : undefined;
  };
  const countError = (text: string) =>
    parseTokens(text) === undefined ? t('providersPage.model.countError') : undefined;

  const save = async (): Promise<void> => {
    setTried(true);
    const contextWindow = parseTokens(draft.context);
    const maxOutput = parseTokens(draft.output);
    if (busy() || idError() || contextWindow === undefined || maxOutput === undefined) return;
    const modelId = draft.modelId.trim();
    setBusy('save');
    await props.onSave({
      modelId,
      name: draft.name.trim().slice(0, 128) || modelId,
      on: props.entry?.on ?? true,
      contextWindow,
      maxOutput,
      reasoning: [...draft.reasoning],
      reads: [...draft.reads],
      creates: [...draft.creates],
      tools: draft.tools,
      imageModel: draft.imageModel,
      fromPlan: false,
    });
    setBusy(undefined);
  };
  const remove = async (): Promise<void> => {
    if (busy()) return;
    setBusy('remove');
    await props.onRemove?.();
    setBusy(undefined);
  };

  return (
    <form
      class="ura-set-model-form"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div class="ura-set-model-fields">
        <Input
          label={t('providers.endpoint.modelId')}
          placeholder="gpt-large"
          spellcheck={false}
          autocomplete="off"
          value={draft.modelId}
          readOnly={props.entry !== undefined}
          error={idError()}
          onInput={(value) =>
            setDraft((next) => {
              next.modelId = value;
            })
          }
        />
        <Input
          label={t('providersPage.model.name')}
          placeholder={t('providersPage.model.sameAsId')}
          autocomplete="off"
          value={draft.name}
          onInput={(value) =>
            setDraft((next) => {
              next.name = value;
            })
          }
        />
        <Input
          label={t('providersPage.model.context')}
          placeholder={t('providersPage.model.notSet')}
          autocomplete="off"
          value={draft.context}
          error={countError(draft.context)}
          onInput={(value) =>
            setDraft((next) => {
              next.context = value;
            })
          }
        />
        <Input
          label={t('providers.model.maxOutput')}
          placeholder={t('providersPage.model.notSet')}
          autocomplete="off"
          value={draft.output}
          error={countError(draft.output)}
          onInput={(value) =>
            setDraft((next) => {
              next.output = value;
            })
          }
        />
      </div>

      <ReasoningChipInput
        label={t('providers.model.reasoningLevels')}
        values={draft.reasoning}
        disabled={false}
        onChange={(levels) =>
          setDraft((next) => {
            next.reasoning = [...levels];
          })
        }
      />

      <div class="ura-model-cap-section">
        <span class="ura-model-cap-heading">{t('providers.model.modalities')}</span>
        <div class="ura-mod-card">
          <ModalityRow
            label={t('providers.model.input')}
            picked={draft.reads}
            onToggle={(kind) =>
              setDraft((next) => {
                next.reads = flipped(next.reads, kind);
              })
            }
          />
          <ModalityRow
            label={t('providers.model.output')}
            picked={draft.creates}
            onToggle={(kind) =>
              setDraft((next) => {
                next.creates = flipped(next.creates, kind);
              })
            }
          />
        </div>
      </div>

      <div class="ura-set-model-fields">
        <SwitchCell
          title={t('providers.model.toolCalls')}
          note={t('providers.model.toolCallsSub')}
          checked={draft.tools}
          onChange={(on) =>
            setDraft((next) => {
              next.tools = on;
            })
          }
        />
        <SwitchCell
          title={t('providers.model.imageGen')}
          note={t('providers.model.imageGenSub')}
          checked={draft.imageModel}
          onChange={(on) =>
            setDraft((next) => {
              next.imageModel = on;
            })
          }
        />
      </div>

      <footer class="ura-set-model-footer">
        <Show when={props.onRemove}>
          <Button
            variant="destructive"
            class="ura-set-model-remove"
            loading={busy() === 'remove'}
            leadingIcon={<Trash2 class="stroke-icon w-4 h-4" aria-hidden="true" />}
            onClick={() => void remove()}
          >
            {t('providersPage.models.remove')}
          </Button>
        </Show>
        <Button variant="ghost" onClick={() => props.onCancel()}>
          {t('providersPage.cancel')}
        </Button>
        <Button type="submit" variant="primary" loading={busy() === 'save'} disabled={!changed()}>
          {props.entry ? t('providers.model.save') : t('providersPage.models.add')}
        </Button>
      </footer>
    </form>
  );
}

function SwitchCell(props: {
  readonly title: string;
  readonly note: string;
  readonly checked: boolean;
  readonly onChange: (on: boolean) => void;
}): JSX.Element {
  return (
    <div class="ura-set-switch-cell">
      <span>
        <span class="ura-set-switch-title">{props.title}</span>
        <span class="ura-set-section-note">{props.note}</span>
      </span>
      <Switch
        ariaLabel={props.title}
        checked={props.checked}
        onChange={(on) => props.onChange(on)}
      />
    </div>
  );
}
