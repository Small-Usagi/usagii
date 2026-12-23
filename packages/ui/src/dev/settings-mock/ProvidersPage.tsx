/**
 * Model providers mock: today's page with Active and Inactive cards (`ActionCardGrid`, animated), a filterable
 * catalogue, and per provider its connection and today's model list. The harness choice hangs under the plan or
 * API key it is about. Seeds: `&provider=<id>`, `&view=browse|custom`, `&providers=none`.
 */
import { matchesProviderSearch, POPULAR_PROVIDER_IDS } from '@usagii/shared';
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  Match,
  onCleanup,
  Show,
  Switch as Switcher,
  untrack,
} from 'solid-js';
import { Badge, Button, Switch } from '../../components/primitives';
import { SpinnerIcon } from '../../components/primitives/shared';
import { HarnessLogo } from '../../lib/HarnessLogo';
import { getProviderIcon } from '../../lib/provider-icon-catalog';
import { ProviderLogo } from '../../pages/ProvidersPanel';
import { ActionCardGrid, type ActionCardItem } from '../../primitives/controls';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import {
  Activity,
  Check,
  Copy,
  Globe,
  ListTree,
  Lock,
  Pencil,
  Plug,
  Plus,
  Trash2,
} from '../../primitives/icon';
import { Collapse, createFlipList } from '../../primitives/motion';
import { useIndexSubpage } from '../../primitives/tabs';
import { AnchorTabs } from './AnchorTabs';
import { MOCK_PARAMS } from './mock-state';
import {
  ApiFormatRow,
  addressError,
  EndpointForm,
  type EndpointTemplate,
  FieldRow,
  nameError,
  pathError,
  SearchField,
} from './ProviderForms';
import { ModelSection } from './ProviderModels';
import {
  connectionLabel,
  HARNESSES,
  harnessName,
  type MockHarness,
  type MockProvider,
  type MockSubscription,
  offerLabel,
  type ProviderMockApi,
  providerProblem,
  vendorName,
} from './provider-mock';
import { ResetSection } from './ResetSection';
import { rowIcon, SignedIn } from './row-icon';

type View =
  | { readonly kind: 'list' }
  | { readonly kind: 'browse' }
  | { readonly kind: 'custom'; readonly template?: EndpointTemplate; readonly back: View }
  | { readonly kind: 'provider'; readonly id: string; readonly back: View };

const LIST: View = { kind: 'list' };
const BROWSE: View = { kind: 'browse' };

function seedView(api: ProviderMockApi, initialId?: string): View {
  const id = initialId ?? MOCK_PARAMS.get('provider');
  if (id && api.byId(id)) return { kind: 'provider', id, back: LIST };
  const view = MOCK_PARAMS.get('view');
  if (view === 'browse') return BROWSE;
  return view === 'custom' ? { kind: 'custom', back: LIST } : LIST;
}

/** The vendor's mark in the same tile every other setting row uses. */
export function ProviderTile(props: { readonly provider: MockProvider }) {
  return (
    <Show when={getProviderIcon(props.provider.vendorId)} fallback={rowIcon(Plug)}>
      <span class="ura-set-row-icon">
        <ProviderLogo record={{ providerId: props.provider.vendorId } as never} compact />
      </span>
    </Show>
  );
}

export function ProvidersPage(props: {
  readonly api: ProviderMockApi /** Opens on this provider, e.g. from Harnesses. */;
  readonly initialId?: string;
}) {
  const [view, setView] = createSignal<View>(untrack(() => seedView(props.api, props.initialId)));
  const announce = useIndexSubpage();

  createEffect(
    () => {
      const current = view();
      const back = 'back' in current ? current.back : LIST;
      const provider = 'id' in current ? props.api.byId(current.id) : undefined;
      const parent =
        back.kind === 'browse'
          ? 'Add provider'
          : back.kind === 'provider'
            ? props.api.byId(back.id)?.name
            : undefined;
      const title =
        current.kind === 'browse'
          ? 'Add provider'
          : current.kind === 'custom'
            ? 'Custom endpoint'
            : provider?.name;
      const description =
        current.kind === 'browse'
          ? 'Pick one to connect. One you already have adds another account.'
          : current.kind === 'custom'
            ? 'Any server that understands OpenAI or Anthropic requests.'
            : provider
              ? provider.added
                ? connectionLabel(provider)
                : 'Not connected yet'
              : undefined;
      return { kind: current.kind, title, description, parent, back };
    },
    ({ kind, title, description, parent, back }) => {
      announce(
        title === undefined || kind === 'list'
          ? null
          : { title, description, parentLabel: parent, onBack: () => setView(back) },
      );
    },
  );
  // Every page starts at its top.
  createEffect(view, () => {
    document.querySelector('.ura-index-sheet-body')?.scrollTo(0, 0);
  });
  onCleanup(() => {
    announce(null);
  });

  const open = (id: string, back: View) => setView({ kind: 'provider', id, back });

  return (
    <Switcher>
      <Match when={view().kind === 'list'}>
        <ProviderList
          api={props.api}
          onOpen={(id) => open(id, LIST)}
          onBrowse={() => setView(BROWSE)}
        />
      </Match>
      <Match when={view().kind === 'browse'}>
        <BrowseProviders
          api={props.api}
          onOpen={(id) => open(props.api.startAccount(id), BROWSE)}
          onCustom={() => setView({ kind: 'custom', back: BROWSE })}
        />
      </Match>
      <Match when={view().kind === 'custom' && (view() as Extract<View, { kind: 'custom' }>)}>
        {(current) => (
          <EndpointForm
            template={current().template}
            onAdd={(input) => open(props.api.addEndpoint(input), LIST)}
          />
        )}
      </Match>
      <Match
        when={
          view().kind === 'provider' &&
          props.api.byId((view() as Extract<View, { kind: 'provider' }>).id)
        }
      >
        {(provider) => (
          // One page per account, so half-typed fields never carry over to the next one.
          <Show when={provider().id} keyed>
            <ProviderDetail
              api={props.api}
              provider={provider()}
              onDuplicate={() => {
                if (provider().kind !== 'custom') {
                  open(props.api.duplicate(provider().id), LIST);
                  return;
                }
                setView((back) => ({
                  kind: 'custom',
                  back,
                  template: {
                    name: provider().name,
                    baseUrl: provider().baseUrl,
                    apiStyle: provider().apiStyle,
                    modelsPath: provider().modelsPath,
                    models: provider().models.map((entry) => ({ ...entry })),
                  },
                }));
              }}
              onRemove={() => {
                const id = provider().id;
                setView(LIST);
                props.api.remove(id);
              }}
            />
          </Show>
        )}
      </Match>
    </Switcher>
  );
}

/* ---------- Provider cards ---------- */

const matches = (provider: MockProvider, query: string) =>
  provider.name.toLowerCase().includes(query.trim().toLowerCase()) ||
  matchesProviderSearch({ providerId: provider.vendorId, displayName: provider.name }, query);

const modelCount = (count: number) => `${count} ${count === 1 ? 'model' : 'models'}`;

/** How it is connected and what that gives you, or what is wrong. */
function statusLine(provider: MockProvider): string {
  const problem = provider.on ? providerProblem(provider) : null;
  if (problem) return problem;
  const ways = [
    provider.subscription?.state === 'signed_in' ? 'Subscription' : null,
    provider.hasKey && provider.kind === 'builtin' ? 'API key' : null,
    provider.kind === 'local' ? 'This computer' : null,
    provider.kind === 'custom' ? 'Custom endpoint' : null,
  ].filter((way) => way !== null);
  if (ways.length === 0) return 'Not connected';
  return `${ways.join(' + ')} \u00B7 ${modelCount(provider.models.length)}`;
}

/** Harnesses its models show up in: those its plan and its key were given to. */
function usedIn(provider: MockProvider): string[] {
  const viaKey = provider.hasKey || provider.kind !== 'builtin' ? provider.harnesses : [];
  return HARNESSES.filter(
    (harness) =>
      (provider.subscription?.state === 'signed_in' &&
        provider.subscription.harnesses.includes(harness.id)) ||
      (viaKey.includes(harness.id) && harness.styles.includes(provider.apiStyle)),
  ).map((harness) => harness.id);
}

const Mark = (props: { readonly provider: MockProvider }) => (
  <ProviderLogo record={{ providerId: props.provider.vendorId } as never} />
);

function UsedIn(props: { readonly provider: MockProvider }) {
  const ids = createMemo(() => usedIn(props.provider));
  return (
    <Show when={ids().length > 0}>
      <span
        class="ura-set-card-harnesses"
        role="img"
        aria-label={`Works in ${ids().map(harnessName).join(', ')}`}
      >
        <For each={ids()}>{(id) => <HarnessLogo harnessId={id} compact />}</For>
      </span>
    </Show>
  );
}

/** One lasting card per provider, so the grid can tell a moved card from a new one. */
function createCards(make: (provider: MockProvider) => ActionCardItem) {
  const cards = new Map<string, ActionCardItem>();
  return (provider: MockProvider): ActionCardItem => {
    const known = cards.get(provider.id);
    if (known) return known;
    const card = make(provider);
    cards.set(provider.id, card);
    return card;
  };
}

function ProviderList(props: {
  readonly api: ProviderMockApi;
  readonly onOpen: (id: string) => void;
  readonly onBrowse: () => void;
}) {
  const [query, setQuery] = createSignal('');
  const hits = createMemo(() => props.api.mine().filter((entry) => matches(entry, query())));
  const cardOf = createCards((provider) => ({
    id: provider.id,
    get label() {
      return provider.name;
    },
    get description() {
      return statusLine(provider);
    },
    get error() {
      return provider.on && providerProblem(provider) !== null;
    },
    leading: () => <Mark provider={provider} />,
    trailing: () => (
      <Switch
        ariaLabel={`Use ${provider.name}`}
        checked={provider.on}
        onChange={(next) =>
          props.api.edit(provider.id, (entry) => {
            entry.on = next;
          })
        }
      />
    ),
    footer: () => <UsedIn provider={provider} />,
  }));
  const active = createMemo(() =>
    hits()
      .filter((provider) => provider.on)
      .map(cardOf),
  );
  const inactive = createMemo(() =>
    hits()
      .filter((provider) => !provider.on)
      .map(cardOf),
  );
  const flip = createFlipList({ spring: 'soft', enterFrom: 'none' });
  return (
    <div ref={flip} class="ura-set-sections ura-set-cards ura-set-page-in">
      <section class="ura-set-section" aria-labelledby="ura-set-h-providers">
        <div class="ura-set-toolbar">
          <h3 id="ura-set-h-providers" class="ura-set-section-title">
            Active
          </h3>
          <SearchField label="Search providers" value={query()} onInput={setQuery} />
        </div>
        <ActionCardGrid
          ariaLabel="Active providers"
          density="tall"
          animated
          items={active()}
          leadingAction={{
            label: 'Add provider',
            description: 'From the list, or your own server',
            ariaLabel: 'Add provider',
            onClick: () => props.onBrowse(),
          }}
          onOpen={(id) => props.onOpen(id)}
        />
        <Show when={query().trim() !== '' && hits().length === 0}>
          <p class="ura-set-kb-empty">None of your providers match.</p>
        </Show>
      </section>
      <Show when={inactive().length > 0}>
        <section
          class="ura-set-section"
          aria-labelledby="ura-set-h-providers-off"
          data-flip-item=""
        >
          <h3 id="ura-set-h-providers-off" class="ura-set-section-title">
            Inactive
          </h3>
          <ActionCardGrid
            ariaLabel="Inactive providers"
            class="ura-set-cards-off"
            density="tall"
            animated
            items={inactive()}
            onOpen={(id) => props.onOpen(id)}
          />
        </section>
      </Show>
    </div>
  );
}

/* ---------- Add provider ---------- */

const FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'subscription', label: 'Subscription' },
  { id: 'key', label: 'API key' },
  { id: 'local', label: 'Local' },
] as const;

const GROUPS = ['Popular', 'More', 'On this computer'] as const;

function groupOf(provider: MockProvider): (typeof GROUPS)[number] {
  if (provider.kind === 'local') return 'On this computer';
  return POPULAR_PROVIDER_IDS.includes(provider.id) ? 'Popular' : 'More';
}

function BrowseProviders(props: {
  readonly api: ProviderMockApi;
  readonly onOpen: (id: string) => void;
  readonly onCustom: () => void;
}) {
  const [filter, setFilter] = createSignal('all');
  const [query, setQuery] = createSignal('');
  const filtering = () => filter() !== 'all' || query().trim() !== '';
  const hits = createMemo(() =>
    props.api.catalogue().filter((provider) => {
      if (!matches(provider, query())) return false;
      if (filter() === 'subscription') return provider.subscription !== null;
      if (filter() === 'key') return provider.acceptsKey;
      return filter() === 'all' || provider.kind === 'local';
    }),
  );
  const cardOf = createCards((provider) => ({
    id: provider.id,
    label: vendorName(provider.vendorId),
    description: offerLabel(provider),
    leading: () => <Mark provider={provider} />,
    trailing: () => (
      <Show when={props.api.accounts(provider.id) > 0}>
        <Badge>
          {props.api.accounts(provider.id) === 1
            ? 'Added'
            : `${props.api.accounts(provider.id)} added`}
        </Badge>
      </Show>
    ),
  }));
  const inGroup = (group: string) => hits().filter((provider) => groupOf(provider) === group);
  const cards = (group: string) =>
    (group === 'Popular'
      ? inGroup(group).sort(
          (a, b) => POPULAR_PROVIDER_IDS.indexOf(a.id) - POPULAR_PROVIDER_IDS.indexOf(b.id),
        )
      : inGroup(group)
    ).map(cardOf);
  const groups = () => GROUPS.filter((group) => inGroup(group).length > 0);
  const flip = createFlipList({ spring: 'soft', enterFrom: 'none' });
  return (
    <div class="ura-set-appearance ura-set-page-in">
      <AnchorTabs
        ariaLabel="Show providers by how you connect"
        tabs={FILTERS}
        value={filter()}
        onChange={setFilter}
        trailing={
          <div class="ura-set-kb-tools">
            <SearchField label="Search providers" value={query()} onInput={setQuery} />
          </div>
        }
      />
      <div ref={flip} class="ura-set-sections ura-set-cards">
        <For
          each={groups()}
          fallback={
            <div class="ura-set-kb-empty">
              <p>No providers match.</p>
              <Button variant="secondary" onClick={() => props.onCustom()}>
                Set up a custom endpoint
              </Button>
            </div>
          }
        >
          {(group) => (
            <section class="ura-set-section" aria-label={group} data-flip-item="">
              <h3 class="ura-set-section-title">{group}</h3>
              <ActionCardGrid
                ariaLabel={group}
                animated
                density="tall"
                items={cards(group)}
                leadingAction={
                  group === 'Popular' && !filtering()
                    ? {
                        label: 'Custom endpoint',
                        description: 'Your own server or another service',
                        ariaLabel: 'Custom endpoint',
                        onClick: () => props.onCustom(),
                      }
                    : undefined
                }
                onOpen={(id) => props.onOpen(id)}
              />
            </section>
          )}
        </For>
      </div>
    </div>
  );
}

/* ---------- One provider ---------- */

const DETAIL_TABS = [
  { id: 'connection', label: 'Connection' },
  { id: 'models', label: 'Models' },
] as const;

const sectionId = (id: string) => `ura-set-provider-${id}`;

function ProviderDetail(props: {
  readonly api: ProviderMockApi;
  readonly provider: MockProvider;
  readonly onDuplicate: () => void;
  readonly onRemove: () => void;
}) {
  const p = () => props.provider;
  const edit = (change: (provider: MockProvider) => void) => props.api.edit(p().id, change);
  const custom = () => p().kind === 'custom';
  return (
    <div class="ura-set-appearance ura-set-page-in">
      <AnchorTabs ariaLabel={`${p().name} sections`} tabs={DETAIL_TABS} sectionId={sectionId} />
      <div class="ura-set-sections ura-set-sections-single">
        <section
          id={sectionId('connection')}
          class="ura-set-section"
          aria-labelledby="ura-set-h-provider-connection"
        >
          <h3 id="ura-set-h-provider-connection" class="ura-set-section-title">
            Connection
          </h3>
          <PropertyGroup label="Connection">
            <Show when={p().added}>
              <PropertyRow
                label={`Use ${p().name}`}
                description="Offer its models in the model picker."
                settingId="providers.enabled"
                leading={<ProviderTile provider={p()} />}
              >
                <Switch
                  ariaLabel={`Use ${p().name}`}
                  checked={p().on}
                  onChange={(on) =>
                    edit((entry) => {
                      entry.on = on;
                    })
                  }
                />
              </PropertyRow>
            </Show>
            <FieldRow
              label="Nickname"
              description="What you'll see in the model picker."
              settingId="providers.name"
              glyph={Pencil}
              value={p().name}
              validate={(name) =>
                nameError(name) ??
                (props.api.isNameTaken(name, p().id)
                  ? 'Another provider has this nickname.'
                  : undefined)
              }
              onSave={(name) =>
                edit((entry) => {
                  entry.name = name;
                })
              }
            />
            <Show when={custom()}>
              <FieldRow
                label="Address"
                description="Where the server is, on this computer or online."
                settingId="providers.baseUrl"
                glyph={Globe}
                type="url"
                value={p().baseUrl}
                validate={addressError}
                onSave={(baseUrl) =>
                  edit((entry) => {
                    entry.baseUrl = baseUrl;
                    entry.check = 'idle';
                  })
                }
              />
              <ApiFormatRow
                value={p().apiStyle}
                onChange={(apiStyle) =>
                  edit((entry) => {
                    entry.apiStyle = apiStyle;
                  })
                }
              />
            </Show>
            <Show when={custom()}>
              <FieldRow
                label="Model list path"
                description="Only if the server keeps its model list somewhere unusual."
                settingId="providers.modelsPath"
                glyph={ListTree}
                monospace
                value={p().modelsPath}
                placeholder="/models"
                validate={pathError}
                onSave={(modelsPath) =>
                  edit((entry) => {
                    entry.modelsPath = modelsPath;
                  })
                }
              />
            </Show>
            <Show when={p().subscription}>
              <SubscriptionRow api={props.api} provider={p()} />
              <PlanHarnesses api={props.api} provider={p()} />
            </Show>
            <Show when={p().acceptsKey}>
              <KeyRow api={props.api} provider={p()} />
            </Show>
            <Show when={p().kind === 'local'}>
              <LocalRow api={props.api} provider={p()} />
            </Show>
            <Show when={p().acceptsKey || p().kind === 'local'}>
              <KeyHarnesses api={props.api} provider={p()} />
            </Show>
          </PropertyGroup>
        </section>

        <ModelSection id={sectionId('models')} api={props.api} provider={p()} />

        <Show when={p().added}>
          <ResetSection
            id="providers"
            action="remove"
            title={p().acceptsKey ? 'Copy or remove' : undefined}
            label="Remove this provider"
            description="Its sign-in, API key and models go with it. You can add it again later."
            ariaLabel={`Hold to remove ${p().name}`}
            onConfirm={() => props.onRemove()}
          >
            <Show when={p().acceptsKey}>
              <PropertyRow
                label="Duplicate"
                description="Adds a second one without the sign-in and API key, for another account."
                settingId="providers.duplicate"
                leading={rowIcon(Copy)}
              >
                <Button
                  variant="secondary"
                  ariaLabel={`Duplicate ${p().name}`}
                  onClick={() => props.onDuplicate()}
                >
                  Duplicate
                </Button>
              </PropertyRow>
            </Show>
          </ResetSection>
        </Show>
      </div>
    </div>
  );
}

function SubscriptionRow(props: {
  readonly api: ProviderMockApi;
  readonly provider: MockProvider;
}) {
  const harnessId = () => props.provider.subscription?.harnessId ?? '';
  const name = () => harnessName(harnessId());
  const state = () => props.provider.subscription?.state ?? 'signed_out';
  const missing = () => state() === 'not_installed' || state() === 'installing';
  const busy = () => state() === 'installing' || state() === 'signing_in';
  const holder = () =>
    state() === 'signed_in' ? undefined : props.api.loginHolder(props.provider.id);
  return (
    <PropertyRow
      label="Subscription"
      description={
        <span role="status">
          {state() === 'signed_in' ? (
            <span class="ura-set-status-line">
              <SignedIn />
              {planLine(props.provider, props.provider.subscription as MockSubscription)}
            </span>
          ) : missing() ? (
            `Runs through ${name()}, so install that first.`
          ) : state() === 'signing_in' ? (
            `Finish signing in to ${name()} in the terminal.`
          ) : (
            <Show when={holder()} fallback={`Sign in to ${name()} to use your plan.`}>
              {(other) => `Already signed in to ${name()} in ${other().name}.`}
            </Show>
          )}
        </span>
      }
      settingId="providers.subscription"
      leading={
        <span class="ura-set-row-icon">
          <HarnessLogo harnessId={harnessId()} compact />
        </span>
      }
    >
      <Show
        when={state() !== 'signed_in'}
        fallback={
          <Button variant="secondary" onClick={() => props.api.signOut(props.provider.id)}>
            Sign out
          </Button>
        }
      >
        <Show when={!holder()}>
          <Button
            variant="secondary"
            loading={busy()}
            loadingLabel={missing() ? 'Installing' : 'Signing in'}
            onClick={() =>
              missing()
                ? props.api.installHarness(props.provider.id)
                : props.api.signIn(props.provider.id)
            }
          >
            {missing() ? `Install ${name()}` : 'Sign in'}
          </Button>
        </Show>
      </Show>
    </PropertyRow>
  );
}

function KeyRow(props: { readonly api: ProviderMockApi; readonly provider: MockProvider }) {
  const [replacing, setReplacing] = createSignal(false);
  const p = () => props.provider;
  const checking = () => p().check === 'checking';
  const unused = () => !keyOptions(p()).some((harness) => p().harnesses.includes(harness.id));
  return (
    <Show
      when={p().hasKey && !replacing()}
      fallback={
        <FieldRow
          label="API key"
          description={
            p().kind === 'custom'
              ? 'Leave empty if the server doesn\u2019t need one.'
              : 'Paste it and press Enter. You pay for what you use.'
          }
          settingId="providers.key"
          glyph={Lock}
          type="password"
          value=""
          onSave={(key) => {
            setReplacing(false);
            props.api.saveKey(p().id, key);
          }}
        >
          <Show when={replacing()}>
            <Button variant="ghost" onClick={() => setReplacing(false)}>
              Cancel
            </Button>
          </Show>
        </FieldRow>
      }
    >
      <PropertyRow
        label="API key"
        description={
          <span class="ura-set-key-line">
            <span role="status">
              <Switcher fallback="Saved. You pay for what you use.">
                <Match when={checking()}>Testing the key.</Match>
                <Match when={p().check !== 'rejected' && unused()}>
                  Saved, but no harness uses it.
                </Match>
                <Match when={p().check === 'ok'}>Saved, and it works.</Match>
                <Match when={p().check === 'rejected'}>
                  <span class="ura-set-error-text">
                    The server rejected this key. Replace it to continue.
                  </span>
                </Match>
              </Switcher>
            </span>
            <button
              type="button"
              class="ura-set-key-test"
              aria-label="Test API key"
              disabled={checking()}
              onClick={() => props.api.test(p().id)}
            >
              <Activity class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />
              Test
            </button>
          </span>
        }
        settingId="providers.key"
        leading={rowIcon(Lock)}
      >
        <Button
          variant="secondary"
          iconOnly
          ariaLabel="Replace API key"
          dataTooltip="Replace key"
          onClick={() => setReplacing(true)}
        >
          <Pencil class="stroke-icon w-4 h-4" aria-hidden="true" />
        </Button>
        <Button
          variant="destructive"
          iconOnly
          ariaLabel="Remove API key"
          dataTooltip="Remove key"
          onClick={() => props.api.removeKey(p().id)}
        >
          <Trash2 class="stroke-icon w-4 h-4" aria-hidden="true" />
        </Button>
      </PropertyRow>
    </Show>
  );
}

function LocalRow(props: { readonly api: ProviderMockApi; readonly provider: MockProvider }) {
  const p = () => props.provider;
  return (
    <PropertyRow
      label="Address"
      description={
        <span role="status">
          {p().check === 'ok'
            ? `${p().name} is running at ${new URL(p().baseUrl).host}.`
            : `Start ${p().name}, then connect. It uses ${new URL(p().baseUrl).host}.`}
        </span>
      }
      settingId="providers.local"
      leading={rowIcon(Globe)}
    >
      <Button
        variant="secondary"
        loading={p().check === 'checking'}
        loadingLabel="Connecting"
        onClick={() => {
          props.api.test(p().id);
          if (!p().added) props.api.join(p().id);
        }}
      >
        {p().added ? 'Check' : 'Connect'}
      </Button>
    </PropertyRow>
  );
}

/** Buttons that say where a connection is used. It hangs under the row it belongs to. */
function HarnessPicker(props: {
  readonly open: boolean;
  readonly label: string;
  readonly options: readonly MockHarness[];
  readonly picked: readonly string[];
  readonly connecting?: readonly string[];
  /** The only harness there is; shown, but nothing to choose. */
  readonly locked?: boolean;
  readonly onToggle: (id: string) => void;
}) {
  const labelId = createUniqueId();
  const picked = (id: string) => props.picked.includes(id);
  const connecting = (id: string) => props.connecting?.includes(id) === true;
  const mark = (id: string) => {
    if (props.locked) return 'locked';
    if (connecting(id)) return 'busy';
    return picked(id) ? 'on' : 'off';
  };
  const content = (harness: MockHarness) => (
    <>
      <HarnessLogo harnessId={harness.id} compact />
      <span class="ura-harness-select-label">{harness.name}</span>
      <span class="ura-set-pick-mark" data-mark={mark(harness.id)} aria-hidden="true">
        <Show when={!props.locked} fallback={<Lock class="stroke-icon w-3.5 h-3.5" />}>
          <span data-for="off">
            <Plus class="stroke-icon w-3.5 h-3.5" />
          </span>
          <span data-for="on">
            <Check class="stroke-icon w-3.5 h-3.5" />
          </span>
          <span data-for="busy">
            <Show when={connecting(harness.id)}>
              <SpinnerIcon />
            </Show>
          </span>
        </Show>
      </span>
    </>
  );
  return (
    <Collapse open={props.open} lazy class="ura-set-picker">
      <div class="ura-set-key-harnesses">
        <p id={labelId} class="ura-set-key-harnesses-label">
          {props.label}
        </p>
        <fieldset class="ura-set-key-harnesses-options" aria-labelledby={labelId}>
          <For each={props.options}>
            {(harness) => (
              <Show
                when={!props.locked}
                fallback={
                  <span class="ura-harness-select-card" data-selected="true" data-locked="true">
                    {content(harness)}
                  </span>
                }
              >
                <button
                  type="button"
                  class="ura-harness-select-card"
                  aria-pressed={picked(harness.id) ? 'true' : 'false'}
                  aria-busy={connecting(harness.id) ? 'true' : undefined}
                  data-selected={picked(harness.id) ? 'true' : undefined}
                  onClick={() => props.onToggle(harness.id)}
                >
                  {content(harness)}
                </button>
              </Show>
            )}
          </For>
        </fieldset>
      </div>
    </Collapse>
  );
}

const listNames = (ids: readonly string[]) =>
  new Intl.ListFormat('en', { type: 'conjunction' }).format(ids.map(harnessName));

/** The Subscription row's line once signed in: what is pending or limited, otherwise what it gives. */
function planLine(provider: MockProvider, plan: MockSubscription): string {
  const own = harnessName(plan.harnessId);
  if (plan.allowed.length === 1)
    return `${vendorName(provider.vendorId)} only lets plans run in ${own}.`;
  if (plan.connecting.length > 0) {
    return `Finish signing in to ${listNames(plan.connecting)} in the terminal.`;
  }
  if (plan.harnesses.length === 0) return 'No harness uses your plan.';
  if (provider.vendorId === 'google' && plan.harnesses.some((id) => id !== plan.harnessId)) {
    return `Outside ${own}, this needs a personal Google AI Ultra plan.`;
  }
  return 'Uses what your plan includes.';
}

function PlanHarnesses(props: { readonly api: ProviderMockApi; readonly provider: MockProvider }) {
  const plan = () => props.provider.subscription as MockSubscription;
  const options = createMemo(() =>
    plan()
      .allowed.map((id) => HARNESSES.find((harness) => harness.id === id))
      .filter((harness) => harness !== undefined),
  );
  return (
    <HarnessPicker
      open={plan().state === 'signed_in'}
      label="Use your plan in"
      options={options()}
      picked={plan().harnesses}
      connecting={plan().connecting}
      locked={plan().allowed.length === 1}
      onToggle={(id) => props.api.togglePlanHarness(props.provider.id, id)}
    />
  );
}

/** Installed harnesses that can send requests the way this provider expects. */
const keyOptions = (provider: MockProvider) =>
  HARNESSES.filter((harness) => harness.styles.includes(provider.apiStyle));

function KeyHarnesses(props: { readonly api: ProviderMockApi; readonly provider: MockProvider }) {
  const p = () => props.provider;
  const options = createMemo(() => keyOptions(p()));
  const builtin = () => p().kind === 'builtin';
  return (
    <HarnessPicker
      open={options().length > 0 && (p().hasKey || !builtin())}
      label={builtin() ? 'Use this key in' : 'Use its models in'}
      options={options()}
      picked={p().harnesses}
      onToggle={(id) =>
        props.api.edit(p().id, (entry) => {
          entry.harnesses = entry.harnesses.includes(id)
            ? entry.harnesses.filter((other) => other !== id)
            : [...entry.harnesses, id];
        })
      }
    />
  );
}
