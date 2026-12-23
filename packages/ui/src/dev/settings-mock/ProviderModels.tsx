/**
 * Models of one provider: today's list and editor (fields in pairs, reasoning levels, modalities, two switches) on the
 * same surface and with the same field style as the rest of Settings. The app's lazy loading
 * past 15 models is left out here.
 */
import type { ModelModality } from '@usagii/shared';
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
import { Button, Input, Switch } from '../../components/primitives';
import { ReasoningChipInput } from '../../pages/CustomEndpoints';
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
} from '../../primitives/icon';
import { Collapse, createFlipList } from '../../primitives/motion';
import { SearchField } from './ProviderForms';
import { type MockModel, type MockProvider, model, type ProviderMockApi } from './provider-mock';
import type { RowGlyph } from './row-icon';

const KINDS: readonly {
  readonly id: ModelModality;
  readonly label: string;
  readonly icon: RowGlyph;
}[] = [
  { id: 'text', label: 'Text', icon: TypeIcon },
  { id: 'image', label: 'Image', icon: ImageIcon },
  { id: 'audio', label: 'Audio', icon: Volume2 },
  { id: 'video', label: 'Video', icon: Video },
  { id: 'pdf', label: 'PDF', icon: FileText },
];

/** 400000 reads "400K"; a count that would lose digits stays whole. */
function tokenText(count: number | null): string {
  if (count === null) return '';
  if (count % 1_000_000 === 0) return `${count / 1_000_000}M`;
  return count % 1_000 === 0 ? `${count / 1_000}K` : String(count);
}

/** Accepts "400K", "1.5M", "65536" and "65,536". Empty is null; anything else is undefined. */
function parseTokens(text: string): number | null | undefined {
  const clean = text.replace(/[\s,]/g, '');
  if (clean === '') return null;
  const match = /^(\d+(?:\.\d+)?)([km]?)$/i.exec(clean);
  if (!match) return undefined;
  const unit = { k: 1_000, m: 1_000_000 }[match[2]?.toLowerCase() ?? ''] ?? 1;
  const count = Number(match[1]) * unit;
  return Number.isInteger(count) && count > 0 ? count : undefined;
}

export function ModelSection(props: {
  readonly id: string;
  readonly api: ProviderMockApi;
  readonly provider: MockProvider;
}) {
  const p = () => props.provider;
  const edit = (change: (provider: MockProvider) => void) => props.api.edit(p().id, change);
  // A harness decides which models a subscription has, so those can't be edited here.
  const readOnly = () => p().kind === 'builtin' && !p().hasKey;
  const [query, setQuery] = createSignal('');
  const [adding, setAdding] = createSignal(false);
  const [editing, setEditing] = createSignal<string | null>(null);
  const hits = createMemo(() => {
    const text = query().trim().toLowerCase();
    return p().models.filter((entry) =>
      `${entry.name} ${entry.modelId}`.toLowerCase().includes(text),
    );
  });
  const flip = createFlipList({ spring: 'soft' });

  return (
    <section id={props.id} class="ura-set-section ura-set-models" aria-label="Models">
      <div class="ura-set-models-head">
        <h3 class="ura-set-section-title">Models</h3>
        <Show
          when={p().added}
          fallback={<p class="ura-set-section-note">Connect it to see its models.</p>}
        >
          <span class="ura-set-models-count">
            {p().models.filter((entry) => entry.on).length} of {p().models.length} on
          </span>
          <div class="ura-set-models-tools">
            <Show when={!readOnly()}>
              <FindModels api={props.api} provider={p()} />
            </Show>
            <Show when={p().models.length > 8 || query() !== ''}>
              <SearchField label="Search models" value={query()} onInput={setQuery} />
            </Show>
          </div>
        </Show>
      </div>
      <Show when={p().added}>
        <div class="ura-models-stack">
          <Show when={!readOnly()}>
            <div class="ura-add-model-morph" data-open={adding() ? 'true' : undefined}>
              <button
                type="button"
                class="ura-add-model-trigger"
                aria-expanded={adding() ? 'true' : 'false'}
                onClick={() => setAdding(true)}
              >
                <Plus class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />
                <span>Add model</span>
              </button>
              <Collapse open={adding()}>
                <Show when={adding()}>
                  <div class="ura-set-model-card" data-open="true">
                    <ModelForm
                      taken={p().models.map((entry) => entry.modelId)}
                      onCancel={() => setAdding(false)}
                      onSave={(entry) => {
                        edit((provider) => {
                          provider.models.unshift({ ...entry, manual: true });
                        });
                        setAdding(false);
                      }}
                    />
                  </div>
                </Show>
              </Collapse>
            </div>
          </Show>
          <Show when={hits().length === 0}>
            <p class="ura-set-kb-empty">
              {query().trim() ? 'No model is called that.' : 'No models yet.'}
            </p>
          </Show>
          <ul ref={flip} class="ura-model-list ura-set-model-list" aria-label="Models">
            <For each={hits()}>
              {(entry) => (
                <ModelRow
                  entry={entry}
                  readOnly={readOnly()}
                  open={editing() === entry.modelId}
                  onOpen={(open) => setEditing(open ? entry.modelId : null)}
                  onChange={(change) =>
                    edit((provider) => {
                      const target = provider.models.find((one) => one.modelId === entry.modelId);
                      if (target) Object.assign(target, change);
                    })
                  }
                  onRemove={() => {
                    setEditing(null);
                    edit((provider) => {
                      provider.models = provider.models.filter(
                        (one) => one.modelId !== entry.modelId,
                      );
                    });
                  }}
                />
              )}
            </For>
          </ul>
        </div>
      </Show>
    </section>
  );
}

/** Asks the provider for its list again and says what came of it, right beside the button. */
function FindModels(props: { readonly api: ProviderMockApi; readonly provider: MockProvider }) {
  const [before, setBefore] = createSignal<number | null>(null);
  const [result, setResult] = createSignal('');
  createEffect(
    () => ({
      done: before() !== null && !props.provider.loadingModels,
      gained: props.provider.models.length - (before() ?? 0),
    }),
    ({ done, gained }) => {
      if (!done) return;
      setBefore(null);
      setResult(gained > 0 ? `${gained} new` : 'Up to date');
    },
  );
  createEffect(result, (text) => {
    if (!text) return;
    const timer = setTimeout(() => setResult(''), 4000);
    return () => clearTimeout(timer);
  });
  return (
    <>
      <span class="ura-set-models-result" role="status" data-shown={result() ? 'true' : undefined}>
        {result()}
      </span>
      <Button
        variant="secondary"
        loading={props.provider.loadingModels}
        loadingLabel="Looking"
        leadingIcon={<DownloadTray class="stroke-icon w-4 h-4" aria-hidden="true" />}
        onClick={() => {
          setResult('');
          props.api.refreshModels(props.provider.id);
          setBefore(props.provider.models.length);
        }}
      >
        Find models
      </Button>
    </>
  );
}

function ModelRow(props: {
  readonly entry: MockModel;
  readonly readOnly: boolean;
  readonly open: boolean;
  readonly onOpen: (open: boolean) => void;
  readonly onChange: (change: Partial<MockModel>) => void;
  readonly onRemove: () => void;
}) {
  const panelId = createUniqueId();
  const abilities = createMemo(() => [
    ...(props.entry.tools ? [{ label: 'Tool calls', icon: Wrench }] : []),
    ...(props.entry.reasoning.length > 0 ? [{ label: 'Reasoning levels', icon: Brain }] : []),
    ...KINDS.filter((kind) => kind.id !== 'text' && props.entry.reads.includes(kind.id)).map(
      (kind) => ({ label: `Reads ${kind.label}`, icon: kind.icon }),
    ),
  ]);
  const copy = () => (
    <>
      <span class="ura-set-model-title">
        <span class="ura-model-card-name">{props.entry.name}</span>
        <Show when={props.entry.contextWindow}>
          {(count) => <span class="ura-set-model-context">{tokenText(count())} context</span>}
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
          when={!props.readOnly}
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
        <Show when={!props.readOnly}>
          <div class="ura-model-card-controls">
            <Switch
              ariaLabel={`Use ${props.entry.name}`}
              checked={props.entry.on}
              onChange={(on) => props.onChange({ on })}
            />
            <Button
              variant="ghost"
              iconOnly
              ariaLabel={`Edit ${props.entry.name}`}
              ariaExpanded={props.open}
              ariaControls={panelId}
              dataTooltip={props.open ? 'Close' : 'Edit'}
              onClick={() => props.onOpen(!props.open)}
            >
              <Pencil class="stroke-icon w-4 h-4" aria-hidden="true" />
            </Button>
          </div>
        </Show>
      </div>
      <Collapse id={panelId} open={props.open && !props.readOnly}>
        <Show when={props.open}>
          <ModelForm
            entry={props.entry}
            onCancel={() => props.onOpen(false)}
            onSave={(entry) => {
              props.onChange(entry);
              props.onOpen(false);
            }}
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
}) {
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
                <span>{kind.label}</span>
              </button>
            );
          }}
        </For>
      </fieldset>
    </div>
  );
}

function ModelForm(props: {
  readonly entry?: MockModel;
  /** Ids in use, when adding. */
  readonly taken?: readonly string[];
  readonly onSave: (entry: MockModel) => void;
  readonly onCancel: () => void;
  readonly onRemove?: () => void;
}) {
  const start = untrack(() => {
    const entry = props.entry ?? model('', '', null, { reads: ['text'] });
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
  const changed = () => JSON.stringify(draft) !== JSON.stringify(start);
  const flipped = <T,>(list: readonly T[], item: T): T[] =>
    list.includes(item) ? list.filter((one) => one !== item) : [...list, item];

  const idError = () => {
    if (props.entry || !tried()) return undefined;
    const id = draft.modelId.trim();
    if (!id) return 'Enter the ID your provider uses.';
    return props.taken?.includes(id) ? 'This model is already in the list.' : undefined;
  };
  const countError = (text: string) =>
    parseTokens(text) === undefined ? 'Use a number, like 200K.' : undefined;

  const save = () => {
    setTried(true);
    const contextWindow = parseTokens(draft.context);
    const maxOutput = parseTokens(draft.output);
    if (idError() || contextWindow === undefined || maxOutput === undefined) return;
    const modelId = draft.modelId.trim();
    props.onSave({
      modelId,
      name: draft.name.trim() || modelId,
      on: props.entry?.on ?? true,
      contextWindow,
      maxOutput,
      reasoning: [...draft.reasoning],
      reads: [...draft.reads],
      creates: [...draft.creates],
      tools: draft.tools,
      imageModel: draft.imageModel,
    });
  };

  return (
    <form
      class="ura-set-model-form"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <div class="ura-set-model-fields">
        <Input
          label="Model ID"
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
          label="Display name"
          placeholder="Same as the ID"
          autocomplete="off"
          value={draft.name}
          onInput={(value) =>
            setDraft((next) => {
              next.name = value;
            })
          }
        />
        <Input
          label="Context window"
          placeholder="Not set"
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
          label="Max output tokens"
          placeholder="Not set"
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
        label="Reasoning levels"
        values={draft.reasoning}
        disabled={false}
        onChange={(levels) =>
          setDraft((next) => {
            next.reasoning = [...levels];
          })
        }
      />

      <div class="ura-model-cap-section">
        <span class="ura-model-cap-heading">Modalities</span>
        <div class="ura-mod-card">
          <ModalityRow
            label="Input"
            picked={draft.reads}
            onToggle={(kind) =>
              setDraft((next) => {
                next.reads = flipped(next.reads, kind);
              })
            }
          />
          <ModalityRow
            label="Output"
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
          title="Tool calls"
          note="Function & agent tools"
          checked={draft.tools}
          onChange={(on) =>
            setDraft((next) => {
              next.tools = on;
            })
          }
        />
        <SwitchCell
          title="Image generation model"
          note="Generates image outputs"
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
            leadingIcon={<Trash2 class="stroke-icon w-4 h-4" aria-hidden="true" />}
            onClick={() => props.onRemove?.()}
          >
            Remove
          </Button>
        </Show>
        <Button variant="ghost" onClick={() => props.onCancel()}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={!changed()}>
          {props.entry ? 'Save Model' : 'Add model'}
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
}) {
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
