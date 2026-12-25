/**
 * Settings → Model providers: Active and Inactive cards, a filterable catalogue, a custom endpoint form, and a page per
 * provider with its connection and models (`./providers/`). A vendor's plan and API key are one entry.
 */
import type { JSX } from '@solidjs/web';
import {
  BUILTIN_PROVIDERS,
  matchesProviderSearch,
  POPULAR_PROVIDER_IDS,
  type ProviderRecord,
  providerBindingsOf,
  unifiedApiPeerId,
  unifiedOAuthPeerId,
} from '@usagii/shared';
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Match,
  onCleanup,
  Show,
  Switch as Switcher,
} from 'solid-js';
import { Badge, Button, Switch, usePrimitiveTranslate } from '../../components/primitives';
import type { ChatSession } from '../../lib/chat-session';
import { HarnessLogo } from '../../lib/HarnessLogo';
import type { HarnessInstalls } from '../../lib/harness-installs';
import type { ProviderSession } from '../../lib/provider-session';
import { ActionCardGrid, type ActionCardItem, ExpandingSearch } from '../../primitives/controls';
import { createFlipList } from '../../primitives/motion';
import { SectionTabs, useIndexSubpage } from '../../primitives/tabs';
import { duplicateDisplayName, endpointError } from '../CustomEndpoints';
import { ProviderLogo } from '../ProvidersPanel';
import { ProviderDetail } from './providers/ProviderDetail';
import { EndpointForm, type EndpointTemplate } from './providers/ProviderForms';
import {
  type Account,
  accountModels,
  accountName,
  accountOn,
  accountProblem,
  canDuplicate,
  connectionLabel,
  customModelsPath,
  harnessName,
  keyHarnesses,
  planConnected,
  statusLine,
  toAccount,
  toEndpointModel,
  usedIn,
} from './providers/provider-data';
import { ListHead } from './shared/ItemList';
import { CardSkeleton } from './shared/Skeletons';

const ADDED_KEY = 'usagii.providers.added.v1';
const REMOVED_KEY = 'usagii.providers.removed.v1';

function readSet(key: string): ReadonlySet<string> {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(key) ?? '[]');
    return new Set(
      Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [],
    );
  } catch {
    return new Set();
  }
}
function writeSet(key: string, ids: ReadonlySet<string>): void {
  try {
    window.localStorage.setItem(key, JSON.stringify([...ids]));
  } catch {
    // Storage unavailable: the list still works for this session.
  }
}

type View =
  | { readonly kind: 'list' }
  | { readonly kind: 'browse' }
  | { readonly kind: 'custom'; readonly template?: EndpointTemplate; readonly back: View }
  | { readonly kind: 'provider'; readonly id: string; readonly back: View };

const LIST: View = { kind: 'list' };
const BROWSE: View = { kind: 'browse' };

export interface ProvidersPageProps {
  readonly session: ProviderSession;
  readonly chat?: Pick<ChatSession, 'refreshHarnesses'>;
  /** Opens on this provider, e.g. from Harnesses. */
  readonly initialProviderId?: string;
  readonly onConsumedInitialProvider?: () => void;
  readonly installs: HarnessInstalls;
  readonly onRunCommand?: (command: string, distro?: string) => void;
}

/** Settings → Model providers. */
export function ProvidersPage(props: ProvidersPageProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const session = props.session;
  const [view, setView] = createSignal<View>(LIST);
  const [added, setAdded] = createSignal<ReadonlySet<string>>(readSet(ADDED_KEY));
  const [removed, setRemoved] = createSignal<ReadonlySet<string>>(readSet(REMOVED_KEY));

  const accounts = createMemo((): readonly Account[] => {
    const all = session.providers();
    const ids = new Set(all.map((record) => record.providerId));
    return all
      .filter((record) => !ids.has(unifiedApiPeerId(record.providerId) ?? ''))
      .map((record) => toAccount(record, all));
  });
  const accountById = (id: string): Account | undefined => {
    const target = unifiedApiPeerId(id) ?? id;
    return (
      accounts().find((account) => account.id === target) ??
      accounts().find((account) => account.id === id)
    );
  };

  /** Built-ins are switched on from the start, so only a working connection or the user's choice puts one in the list. */
  const isMine = (account: Account): boolean => {
    if (account.kind === 'custom') return true;
    if (removed().has(account.id)) return false;
    return added().has(account.id) || account.record.hasKey || planConnected(session, account);
  };
  const mine = createMemo(() => accounts().filter(isMine));
  const setListed = (id: string, listed: boolean): void => {
    const nextAdded = new Set(added());
    const nextRemoved = new Set(removed());
    for (const target of [id, unifiedApiPeerId(id), unifiedOAuthPeerId(id)]) {
      if (!target) continue;
      if (listed) {
        nextAdded.add(target);
        nextRemoved.delete(target);
      } else {
        nextAdded.delete(target);
        nextRemoved.add(target);
      }
    }
    setAdded(nextAdded);
    setRemoved(nextRemoved);
    writeSet(ADDED_KEY, nextAdded);
    writeSet(REMOVED_KEY, nextRemoved);
  };
  const nameTaken = (name: string, exceptId?: string): boolean =>
    mine().some(
      (account) =>
        account.id !== exceptId &&
        accountName(account.record).toLowerCase() === name.trim().toLowerCase(),
    );

  /** One switch for both ways in. Switching on uses the ones that are connected, or the main one. */
  const switchAccount = async (account: Account, on: boolean): Promise<boolean> => {
    const plan = account.plan;
    const records = [
      ...new Map(
        [account.record, ...(plan ? [plan] : [])].map((record) => [record.providerId, record]),
      ).values(),
    ];
    const connected = records.filter((record) =>
      record === plan
        ? planConnected(session, account) || record.hasKey
        : account.kind !== 'builtin' || record.hasKey,
    );
    const targets = on && connected.length > 0 ? connected : records;
    for (const record of targets) {
      if (record.enabled === on) continue;
      if (!(await session.setProviderEnabled(record.providerId, on))) return false;
    }
    return true;
  };

  const connected = async (id: string, via: 'plan' | 'record'): Promise<void> => {
    const account = accountById(id);
    if (!account) return;
    setListed(account.id, true);
    const record = via === 'plan' ? account.plan : account.record;
    if (record && !record.enabled) await session.setProviderEnabled(record.providerId, true);
    if (via === 'record') {
      // Without a harness the models would never reach the model picker.
      const options = keyHarnesses(session, account.record.apiStyle).map((option) => option.id);
      const bound = providerBindingsOf(account.record);
      const first = options.includes('opencode') ? 'opencode' : options[0];
      if (
        account.record.accessMode !== 'subscription' &&
        first &&
        !bound.some((other) => options.includes(other))
      )
        await session.setProviderBindings(account.id, [first]);
      await session.fetchModels(account.id);
    }
    await props.chat?.refreshHarnesses();
  };

  const remove = async (account: Account): Promise<boolean> => {
    if (account.kind === 'custom') {
      await session.deleteEndpoint(account.id);
      if (accountById(account.id)) return false;
    } else {
      if (!(await switchAccount(account, false))) return false;
      if (account.record.hasKey) {
        await session.removeKey(account.id);
        if (accountById(account.id)?.record.hasKey) return false;
      }
      setListed(account.id, false);
    }
    setView(LIST);
    return true;
  };

  const templateOf = (account: Account): EndpointTemplate => ({
    name: duplicateDisplayName(
      accountName(account.record),
      mine().map((entry) => entry.record),
    ),
    baseUrl: account.record.baseUrl,
    apiStyle: account.record.apiStyle,
    modelsPath: customModelsPath(account.record),
    models: accountModels(session, account)
      .filter((model) => !model.fromPlan && model.on)
      .slice(0, 256)
      .map(toEndpointModel),
    harnesses: providerBindingsOf(account.record),
  });

  /** Picking a vendor again adds another account, when its API can be used a second time. */
  const openFromCatalogue = (id: string): void => {
    const account = accountById(id);
    if (account && isMine(account) && canDuplicate(account) && account.record.hasKey) {
      setView({ kind: 'custom', template: templateOf(account), back: BROWSE });
      return;
    }
    setView({ kind: 'provider', id, back: BROWSE });
  };

  const announce = useIndexSubpage();
  const titleOf = (target: View): string | undefined => {
    if (target.kind === 'browse') return t('providersPage.add');
    if (target.kind === 'custom') return target.template?.name ?? t('providersPage.custom.title');
    if (target.kind === 'provider') {
      const account = accountById(target.id);
      return account && accountName(account.record);
    }
    return undefined;
  };
  createEffect(
    () => {
      const current = view();
      const title = titleOf(current);
      if (title === undefined) return null;
      const back = 'back' in current ? current.back : LIST;
      const account = current.kind === 'provider' ? accountById(current.id) : undefined;
      const description =
        current.kind === 'browse'
          ? t('providersPage.browse.info')
          : current.kind === 'custom'
            ? current.template
              ? t('providersPage.custom.copyInfo')
              : t('providersPage.custom.info')
            : account && isMine(account)
              ? connectionLabel(t, session, account)
              : t('providersPage.way.notYet');
      return { title, description, parentLabel: titleOf(back), onBack: () => setView(back) };
    },
    (page) => announce(page),
  );
  onCleanup(() => announce(null));
  // Every page starts at its top.
  createEffect(view, () => {
    document.querySelector('.ura-index-sheet-body')?.scrollTo(0, 0);
  });

  createEffect(
    () => {
      const target = props.initialProviderId;
      return target && accountById(target) ? target : null;
    },
    (target) => {
      if (!target) return;
      setView({ kind: 'provider', id: target, back: LIST });
      props.onConsumedInitialProvider?.();
    },
  );
  const openId = createMemo(() => {
    const current = view();
    return current.kind === 'provider' ? accountById(current.id)?.id : undefined;
  });
  // A provider that is gone has no page to stay on.
  createEffect(
    () => view().kind === 'provider' && openId() === undefined,
    (gone) => {
      if (gone) setView(LIST);
    },
  );

  return (
    <Switcher>
      <Match when={view().kind === 'list'}>
        <ProviderList
          session={session}
          accounts={mine()}
          onOpen={(id) => setView({ kind: 'provider', id, back: LIST })}
          onBrowse={() => setView(BROWSE)}
          onSwitch={switchAccount}
        />
      </Match>
      <Match when={view().kind === 'browse'}>
        <BrowseProviders
          known={new Set(accounts().map((account) => account.id))}
          accounts={(id) => mineWith(mine(), id)}
          onOpen={openFromCatalogue}
          onCustom={() => setView({ kind: 'custom', back: BROWSE })}
        />
      </Match>
      <Match when={view().kind === 'custom' && (view() as Extract<View, { kind: 'custom' }>)}>
        {(current) => (
          <EndpointForm
            session={session}
            template={current().template}
            nameTaken={(name) => nameTaken(name)}
            onAdded={(record, hasKey) => {
              setView({ kind: 'provider', id: record.providerId, back: LIST });
              // Says on its page whether the key works, and brings the models.
              if (hasKey || record.accessMode === 'local') {
                void session
                  .testProvider(record.providerId, record.models[0]?.modelId)
                  .then((result) =>
                    result?.ok ? session.fetchModels(record.providerId) : undefined,
                  );
              }
            }}
          />
        )}
      </Match>
      <Match when={openId()} keyed>
        {/* One page per provider, so half-typed fields never carry over to the next one. */}
        {(id) => (
          <Show when={accountById(id)}>
            {(account) => (
              <ProviderDetail
                session={session}
                account={account()}
                added={isMine(account())}
                nameTaken={(name) => nameTaken(name, id)}
                installs={props.installs}
                onRunCommand={props.onRunCommand}
                onSwitch={(on) => switchAccount(account(), on)}
                onConnected={(via) => connected(id, via)}
                onDuplicate={() =>
                  setView((back) => ({ kind: 'custom', template: templateOf(account()), back }))
                }
                onRemove={() => remove(account())}
              />
            )}
          </Show>
        )}
      </Match>
    </Switcher>
  );
}

/** How many entries the user has with a vendor: its own, and endpoints on the same address. */
function mineWith(mine: readonly Account[], id: string): number {
  const vendor = BUILTIN_PROVIDERS.find((record) => record.providerId === id);
  return mine.filter(
    (account) =>
      account.id === id ||
      (account.kind === 'custom' && account.record.baseUrl === vendor?.baseUrl),
  ).length;
}

/* ---------- Provider cards ---------- */

const matches = (record: ProviderRecord, query: string): boolean =>
  accountName(record).toLowerCase().includes(query.trim().toLowerCase()) ||
  matchesProviderSearch(record, query);

/** One lasting card per provider, so the grid can tell a moved card from a new one. */
function createCards<T>(idOf: (item: T) => string, make: (item: T) => ActionCardItem) {
  const cards = new Map<string, ActionCardItem>();
  return (item: T): ActionCardItem => {
    const id = idOf(item);
    const known = cards.get(id);
    if (known) return known;
    const card = make(item);
    cards.set(id, card);
    return card;
  };
}

function UsedIn(props: {
  readonly session: ProviderSession;
  readonly account: Account | undefined;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const ids = createMemo(() => (props.account ? usedIn(props.session, props.account) : []));
  return (
    <Show when={ids().length > 0}>
      <span
        class="ura-set-card-harnesses"
        role="img"
        aria-label={t('providersPage.list.worksIn', {
          names: ids()
            .map((id) => harnessName(props.session, id))
            .join(', '),
        })}
      >
        <For each={ids()}>{(id) => <HarnessLogo harnessId={id} compact />}</For>
      </span>
    </Show>
  );
}

function ProviderList(props: {
  readonly session: ProviderSession;
  readonly accounts: readonly Account[];
  readonly onOpen: (id: string) => void;
  readonly onBrowse: () => void;
  readonly onSwitch: (account: Account, on: boolean) => Promise<boolean>;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [query, setQuery] = createSignal('');
  const [error, setError] = createSignal<string>();
  const byId = createMemo(() => new Map(props.accounts.map((account) => [account.id, account])));
  const switchOne = async (id: string, on: boolean): Promise<void> => {
    const account = byId().get(id);
    if (!account) return;
    setError(undefined);
    if (!(await props.onSwitch(account, on))) setError(endpointError(t, props.session.errorCode()));
  };
  const hits = createMemo(() =>
    props.accounts.filter((account) => matches(account.record, query())),
  );
  const cardOf = createCards<Account>(
    (account) => account.id,
    ({ id }) => {
      // The card outlives the record it was made from, so everything is read by id.
      const name = () => {
        const account = byId().get(id);
        return account ? accountName(account.record) : '';
      };
      return {
        id,
        get label() {
          return name();
        },
        get description() {
          const account = byId().get(id);
          return account ? statusLine(t, props.session, account) : '';
        },
        get error() {
          const account = byId().get(id);
          return (
            account !== undefined &&
            accountOn(account) &&
            accountProblem(t, props.session, account) !== null
          );
        },
        leading: () => <ProviderLogo record={{ providerId: id } as ProviderRecord} />,
        trailing: () => (
          <Switch
            ariaLabel={t('providersPage.useAria', { name: name() })}
            checked={(() => {
              const account = byId().get(id);
              return account !== undefined && accountOn(account);
            })()}
            onChange={(on) => void switchOne(id, on)}
          />
        ),
        footer: () => <UsedIn session={props.session} account={byId().get(id)} />,
      };
    },
  );
  const cards = (on: boolean) =>
    hits()
      .filter((account) => accountOn(account) === on)
      .map(cardOf);
  const active = createMemo(() => cards(true));
  const inactive = createMemo(() => cards(false));
  const flip = createFlipList({ spring: 'soft', enterFrom: 'none' });
  return (
    <div ref={flip} class="ura-set-sections ura-set-cards">
      <section class="ura-set-section" aria-labelledby="ura-set-h-providers">
        <ListHead first id="ura-set-h-providers" title={t('providersPage.list.active')}>
          <ExpandingSearch label={t('providersPage.search')} value={query()} onInput={setQuery} />
        </ListHead>
        <Show when={error()}>
          {(message) => (
            <p class="ura-set-error-text" role="alert">
              {message()}
            </p>
          )}
        </Show>
        <Show
          when={props.session.providers().length > 0 || !props.session.loading()}
          fallback={<CardSkeleton />}
        >
          <ActionCardGrid
            ariaLabel={t('providersPage.list.activeLabel')}
            density="tall"
            animated
            items={active()}
            leadingAction={{
              label: t('providersPage.add'),
              description: t('providersPage.add.info'),
              ariaLabel: t('providersPage.add'),
              onClick: () => props.onBrowse(),
            }}
            onOpen={(id) => props.onOpen(id)}
          />
        </Show>
        <Show when={query().trim() !== '' && hits().length === 0}>
          <p class="ura-set-kb-empty">{t('providersPage.list.none')}</p>
        </Show>
      </section>
      <Show when={inactive().length > 0}>
        <section
          class="ura-set-section"
          aria-labelledby="ura-set-h-providers-off"
          data-flip-item=""
        >
          <h3 id="ura-set-h-providers-off" class="ura-set-section-title">
            {t('providersPage.list.inactive')}
          </h3>
          <ActionCardGrid
            ariaLabel={t('providersPage.list.inactiveLabel')}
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

const FILTERS = ['all', 'subscription', 'key', 'local'] as const;
const GROUPS = ['popular', 'more', 'local'] as const;

const CATALOGUE: readonly Account[] = BUILTIN_PROVIDERS.filter(
  // A vendor's plan and API records are one entry; cloud IAM providers can't be connected at all.
  (record) => record.available && unifiedApiPeerId(record.providerId) === null,
).map((record) => toAccount(record, BUILTIN_PROVIDERS));

function groupOf(account: Account): (typeof GROUPS)[number] {
  if (account.kind === 'local') return 'local';
  return POPULAR_PROVIDER_IDS.includes(account.id) ? 'popular' : 'more';
}

function BrowseProviders(props: {
  readonly known: ReadonlySet<string>;
  readonly accounts: (id: string) => number;
  readonly onOpen: (id: string) => void;
  readonly onCustom: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [filter, setFilter] = createSignal<string>('all');
  const [query, setQuery] = createSignal('');
  const filtering = () => filter() !== 'all' || query().trim() !== '';
  const hits = createMemo(() =>
    CATALOGUE.filter((account) => {
      if (!props.known.has(account.id) || !matches(account.record, query())) return false;
      if (filter() === 'subscription') return account.plan !== undefined;
      if (filter() === 'key') return account.acceptsKey;
      return filter() === 'all' || account.kind === 'local';
    }),
  );
  const offer = (account: Account) => {
    if (account.kind === 'local') return t('providersPage.offer.local');
    if (account.plan && account.acceptsKey) return t('providersPage.offer.both');
    return account.plan ? t('providersPage.way.subscription') : t('providersPage.way.key');
  };
  const cardOf = createCards<Account>(
    (account) => account.id,
    (account) => ({
      id: account.id,
      label: accountName(account.record),
      get description() {
        return offer(account);
      },
      leading: () => <ProviderLogo record={account.record} />,
      trailing: () => (
        <Show when={props.accounts(account.id) > 0}>
          <Badge>
            {props.accounts(account.id) === 1
              ? t('providersPage.browse.added')
              : t('providersPage.browse.addedCount', { count: props.accounts(account.id) })}
          </Badge>
        </Show>
      ),
    }),
  );
  const inGroup = (group: string) => hits().filter((account) => groupOf(account) === group);
  const cards = (group: string) =>
    (group === 'popular'
      ? inGroup(group).sort(
          (a, b) => POPULAR_PROVIDER_IDS.indexOf(a.id) - POPULAR_PROVIDER_IDS.indexOf(b.id),
        )
      : inGroup(group)
    ).map(cardOf);
  const groups = createMemo(() => GROUPS.filter((group) => inGroup(group).length > 0));
  const flip = createFlipList({ spring: 'soft', enterFrom: 'none' });
  return (
    <div class="ura-set-appearance">
      <SectionTabs
        ariaLabel={t('providersPage.browse.filter')}
        tabs={FILTERS.map((id) => ({ id, label: t(`providersPage.filter.${id}`) }))}
        value={filter()}
        onChange={setFilter}
        tools={
          <ExpandingSearch label={t('providersPage.search')} value={query()} onInput={setQuery} />
        }
      />
      <div ref={flip} class="ura-set-sections ura-set-cards">
        <For
          each={groups()}
          fallback={
            <div class="ura-set-kb-empty">
              <p>{t('providersPage.browse.none')}</p>
              <Button variant="secondary" onClick={() => props.onCustom()}>
                {t('providersPage.custom.setUp')}
              </Button>
            </div>
          }
        >
          {(group) => (
            <section
              class="ura-set-section"
              aria-label={t(`providersPage.browse.${group}`)}
              data-flip-item=""
            >
              <h3 class="ura-set-section-title">{t(`providersPage.browse.${group}`)}</h3>
              <ActionCardGrid
                ariaLabel={t(`providersPage.browse.${group}`)}
                animated
                density="tall"
                items={cards(group)}
                leadingAction={
                  group === 'popular' && !filtering()
                    ? {
                        label: t('providersPage.custom.title'),
                        description: t('providersPage.custom.short'),
                        ariaLabel: t('providersPage.custom.title'),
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
