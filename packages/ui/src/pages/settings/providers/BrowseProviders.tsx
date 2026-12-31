/**
 * Add-provider catalogue and its "More" subpage for Settings → Model providers.
 */
import type { JSX } from '@solidjs/web';
import {
  BUILTIN_PROVIDERS,
  matchesProviderSearch,
  POPULAR_PROVIDER_IDS,
  type ProviderRecord,
  unifiedApiPeerId,
} from '@usagii/shared';
import { createMemo, createSignal, For, Show } from 'solid-js';
import type { ProviderSession } from '../../../lib/provider-session';
import { Badge, Button, usePrimitiveTranslate } from '../../../primitives';
import { ActionCardGrid, type ActionCardItem, ExpandingSearch } from '../../../primitives/controls';
import { ChevronRight } from '../../../primitives/icon';
import { createFlipList } from '../../../primitives/motion';
import { SectionTabs } from '../../../primitives/tabs';
import { ProviderLogo } from '../../ProvidersPanel';
import { createCards } from '../shared/cards';
import { createGradualList } from '../shared/gradual-list';
import { type Account, accountName, hasSubscription, offerLabel, toAccount } from './provider-data';

const FILTERS = ['all', 'subscription', 'key', 'local'] as const;
const ALL_GROUPS = ['popular', 'more', 'local'] as const;
const TOP_GROUPS = ['popular'] as const;

const MORE_CARD = 'more-providers';
/** Well-known ones, whose logos stand for the rest on the "More providers" card. */
const MORE_LOGOS = ['deepseek', 'mistral', 'groq', 'ollama'];

const CATALOGUE: readonly Account[] = BUILTIN_PROVIDERS.filter(
  // A vendor's plan and API records are one entry.
  (record) => record.available && unifiedApiPeerId(record.providerId) === null,
).map((record) => toAccount(record, BUILTIN_PROVIDERS));

const matches = (record: ProviderRecord, query: string): boolean =>
  accountName(record).toLowerCase().includes(query.trim().toLowerCase()) ||
  matchesProviderSearch(record, query);

function groupOf(account: Account): (typeof ALL_GROUPS)[number] {
  if (account.kind === 'local') return 'local';
  return POPULAR_PROVIDER_IDS.includes(account.id) ? 'popular' : 'more';
}

/** "More" lists everything but the popular ones. */
const inMore = (account: Account): boolean => groupOf(account) !== 'popular';

function useCatalogueCards(props: {
  readonly session: ProviderSession;
  readonly accounts: (id: string) => number;
}) {
  const t = usePrimitiveTranslate();
  return createCards<Account>(
    (account) => account.id,
    (account) => ({
      id: account.id,
      label: accountName(account.record),
      get description() {
        return offerLabel(t, props.session, account);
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
}

function matchesFilter(account: Account, filter: string): boolean {
  if (filter === 'subscription') return hasSubscription(account);
  if (filter === 'key') return account.acceptsKey;
  return filter === 'all' || account.kind === 'local';
}

export function BrowseProviders(props: {
  readonly session: ProviderSession;
  readonly known: ReadonlySet<string>;
  readonly accounts: (id: string) => number;
  readonly onOpen: (id: string) => void;
  readonly onMore: () => void;
  readonly onCustom: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [filter, setFilter] = createSignal<string>('all');
  const [query, setQuery] = createSignal('');
  const filtering = () => filter() !== 'all' || query().trim() !== '';
  const hits = createMemo(() =>
    CATALOGUE.filter(
      (account) =>
        props.known.has(account.id) &&
        matches(account.record, query()) &&
        matchesFilter(account, filter()),
    ),
  );
  const more = createMemo(() =>
    CATALOGUE.filter((account) => props.known.has(account.id) && inMore(account)),
  );
  const cardOf = useCatalogueCards(props);
  const moreCard: ActionCardItem = {
    id: MORE_CARD,
    get label() {
      return t('providersPage.browse.moreCard');
    },
    get description() {
      return t('providersPage.browse.moreCount', { count: more().length });
    },
    leading: () => (
      <span class="ura-set-card-harnesses">
        <For each={more().filter((account) => MORE_LOGOS.includes(account.id))}>
          {(account) => <ProviderLogo record={account.record} />}
        </For>
      </span>
    ),
    trailing: () => <ChevronRight class="stroke-icon w-4 h-4" aria-hidden="true" />,
  };
  const inGroup = (group: string) => hits().filter((account) => groupOf(account) === group);
  const popular = createMemo(() => {
    const list = inGroup('popular')
      .sort((a, b) => POPULAR_PROVIDER_IDS.indexOf(a.id) - POPULAR_PROVIDER_IDS.indexOf(b.id))
      .map(cardOf);
    return filtering() || more().length === 0 ? list : [...list, moreCard];
  });
  const rest = createGradualList(
    createMemo(() => inGroup('more').map(cardOf)),
    () => `${filter()} ${query()}`,
  );
  const cards = (group: string): readonly ActionCardItem[] =>
    group === 'popular' ? popular() : group === 'more' ? rest() : inGroup(group).map(cardOf);
  const groups = createMemo(() =>
    filtering() ? ALL_GROUPS.filter((group) => inGroup(group).length > 0) : TOP_GROUPS,
  );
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
                animated={group !== 'more'}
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
                onOpen={(id) => (id === MORE_CARD ? props.onMore() : props.onOpen(id))}
              />
            </section>
          )}
        </For>
      </div>
    </div>
  );
}

export function MoreProviders(props: {
  readonly session: ProviderSession;
  readonly known: ReadonlySet<string>;
  readonly accounts: (id: string) => number;
  readonly onOpen: (id: string) => void;
  readonly onCustom: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [filter, setFilter] = createSignal<string>('all');
  const [query, setQuery] = createSignal('');
  const hits = createMemo(() =>
    CATALOGUE.filter(
      (account) =>
        props.known.has(account.id) &&
        inMore(account) &&
        matches(account.record, query()) &&
        matchesFilter(account, filter()),
    ),
  );
  const cardOf = useCatalogueCards(props);
  const cards = createGradualList(
    createMemo(() => hits().map(cardOf)),
    () => `${filter()} ${query()}`,
  );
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
      <div class="ura-set-sections ura-set-cards">
        <Show
          when={cards().length > 0}
          fallback={
            <div class="ura-set-kb-empty">
              <p>{t('providersPage.browse.none')}</p>
              <Button variant="secondary" onClick={() => props.onCustom()}>
                {t('providersPage.custom.setUp')}
              </Button>
            </div>
          }
        >
          <section class="ura-set-section" aria-label={t('providersPage.browse.more')}>
            <ActionCardGrid
              ariaLabel={t('providersPage.browse.more')}
              density="tall"
              items={cards()}
              onOpen={(id) => props.onOpen(id)}
            />
          </section>
        </Show>
      </div>
    </div>
  );
}
