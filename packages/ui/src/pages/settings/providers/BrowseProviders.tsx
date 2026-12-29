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
import { ActionCardGrid, ExpandingSearch } from '../../../primitives/controls';
import { PropertyGroup, PropertyRow } from '../../../primitives/form';
import { ChevronRight, LayoutGrid } from '../../../primitives/icon';
import { createFlipList } from '../../../primitives/motion';
import { SectionTabs } from '../../../primitives/tabs';
import { ProviderLogo } from '../../ProvidersPanel';
import { createCards } from '../shared/cards';
import { rowIcon } from '../shared/SettingsRows';
import { type Account, accountName, hasSubscription, offerLabel, toAccount } from './provider-data';

const FILTERS = ['all', 'subscription', 'key', 'local'] as const;
const ALL_GROUPS = ['popular', 'more', 'local'] as const;
const TOP_GROUPS = ['popular', 'local'] as const;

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

/** "More" lists everything but the popular ones; the local ones also have their own group on the first page. */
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
  const moreCount = createMemo(
    () => CATALOGUE.filter((account) => props.known.has(account.id) && inMore(account)).length,
  );
  const cardOf = useCatalogueCards(props);
  const inGroup = (group: string) => hits().filter((account) => groupOf(account) === group);
  const cards = (group: string) =>
    (group === 'popular'
      ? inGroup(group).sort(
          (a, b) => POPULAR_PROVIDER_IDS.indexOf(a.id) - POPULAR_PROVIDER_IDS.indexOf(b.id),
        )
      : inGroup(group)
    ).map(cardOf);
  const groups = createMemo(() => {
    const order = filtering() ? ALL_GROUPS : TOP_GROUPS;
    return order.filter((group) => inGroup(group).length > 0);
  });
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
        <Show when={!filtering() && moreCount() > 0}>
          <section
            class="ura-set-section"
            aria-label={t('providersPage.browse.more')}
            data-flip-item=""
          >
            <PropertyGroup label={t('providersPage.browse.more')}>
              <PropertyRow
                label={t('providersPage.browse.more')}
                description={String(moreCount())}
                leading={rowIcon(LayoutGrid)}
              >
                <Button
                  variant="secondary"
                  trailingIcon={<ChevronRight class="stroke-icon w-4 h-4" aria-hidden="true" />}
                  onClick={() => props.onMore()}
                >
                  {t('providersPage.browse.more')}
                </Button>
              </PropertyRow>
            </PropertyGroup>
          </section>
        </Show>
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
  const cards = createMemo(() => hits().map(cardOf));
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
              animated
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
