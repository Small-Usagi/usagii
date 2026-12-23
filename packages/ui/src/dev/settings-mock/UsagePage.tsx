/**
 * Usage mock: what is left of each connected plan and credit, in the order of the rings in the sidebar. The ring beside
 * a name is the one the sidebar shows. Accounts come from the Model providers mock, and only those that can report
 * their usage are listed; the numbers are samples, as the app reads none yet. Limits belong to an account, so a project has nothing to override here.
 */
import {
  applyUsageMeterOrder,
  DEFAULT_USAGE_RAIL_SETTINGS,
  resolveUsageMeterItems,
  setUsageMeterHidden,
  type UsageRailSettings,
} from '@usagii/shared';
import { createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import { Button, Switch } from '../../components/primitives';
import { renderUsageProviderMark } from '../../features/usage/UsageProviderCard';
import { IconButton } from '../../primitives/controls';
import { UsageMeter, UsageMeterBar, usageMeterTone } from '../../primitives/display/UsageMeter';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import { ChevronRight, GripVertical, RefreshCw, Zap } from '../../primitives/icon';
import type { ProviderUsageMeterEntry, UsageMeterWindowSpec } from '../../registries';
import { formatTokens } from './ContextPage';
import { createListDrag } from './list-drag';
import type { MockProvider, ProviderMockApi } from './provider-mock';
import { rowIcon } from './row-icon';

type Sample = Omit<ProviderUsageMeterEntry, 'id' | 'label'>;

/**
 * By vendor and way in; whatever is missing can't report usage and stays off the page. An OpenAI or Anthropic API key
 * is missing on purpose: reading its spend takes a separate admin key.
 */
const SAMPLES: Readonly<Record<string, Sample>> = {
  'anthropic:plan': {
    providerId: 'claude-subscription',
    billing: 'quota',
    shortLimit: { label: '5-hour limit', pctLeft: 72, resetLabel: 'Resets in 2h 10m' },
    weeklyLimit: { label: 'Weekly limit', pctLeft: 41, resetLabel: 'Resets Monday' },
  },
  'openai:plan': {
    providerId: 'chatgpt-subscription',
    billing: 'quota',
    shortLimit: { label: '5-hour limit', pctLeft: 18, resetLabel: 'Resets in 48m' },
    weeklyLimit: { label: 'Weekly limit', pctLeft: 63, resetLabel: 'Resets Thursday' },
  },
  'openrouter:key': {
    providerId: 'openrouter',
    billing: 'credit',
    creditBalance: { label: 'Credit', pctLeft: 34, resetLabel: '$6.80 of $20 left' },
  },
};

interface UsageAccount {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly usage: Sample;
}

/** One per way in: a plan and an API key with the same vendor have separate limits. */
const accountsOf = (provider: MockProvider): UsageAccount[] =>
  (['plan', 'key'] as const)
    .filter((way) =>
      way === 'plan' ? provider.subscription?.state === 'signed_in' : provider.hasKey,
    )
    .flatMap((way) => {
      const usage = SAMPLES[`${provider.vendorId}:${way}`];
      if (!usage) return [];
      const kind = usage.billing === 'credit' ? 'Prepaid credit' : 'Subscription';
      return [{ id: `${provider.id}:${way}`, name: provider.name, kind, usage }];
    });

/** Lives in the mock root, so the order survives switching sections. */
export function createUsageMock(providers: ProviderMockApi) {
  const [settings, setSettings] = createSignal<UsageRailSettings>(DEFAULT_USAGE_RAIL_SETTINGS);
  const [refreshing, setRefreshing] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  const accounts = createMemo(() =>
    resolveUsageMeterItems(
      providers
        .mine()
        .filter((provider) => provider.on)
        .flatMap(accountsOf),
      settings(),
    ),
  );
  return {
    accounts,
    move: (id: string, target: string) => {
      const ids = accounts().map((entry) => entry.item.id);
      const to = ids.indexOf(target);
      const rest = ids.filter((other) => other !== id);
      rest.splice(to, 0, id);
      setSettings((now) => applyUsageMeterOrder(now, rest));
    },
    show: (id: string, shown: boolean) =>
      setSettings((now) => setUsageMeterHidden(now, id, !shown)),
    refreshing,
    refresh: () => {
      if (refreshing()) return;
      setRefreshing(true);
      timer = setTimeout(() => setRefreshing(false), 900);
    },
  };
}

export type UsageMockApi = ReturnType<typeof createUsageMock>;

export function UsagePage(props: {
  readonly api: UsageMockApi;
  readonly tokensSaved: number;
  readonly onOpen: (tab: string) => void;
}) {
  const ids = createMemo(() => props.api.accounts().map((entry) => entry.item.id));
  const drag = createListDrag(ids, props.api.move);
  return (
    <div class="ura-set-appearance">
      <div class="ura-set-sections ura-set-sections-single">
        <section class="ura-set-section" aria-labelledby="ura-set-h-usage">
          <div class="ura-set-section-head ura-set-role-head">
            <div>
              <h3 id="ura-set-h-usage" class="ura-set-section-title">
                Accounts
              </h3>
              <Show when={ids().length > 0}>
                <p class="ura-set-section-note">
                  Switch one on to keep its ring in the sidebar. Drag to change the order.
                </p>
              </Show>
            </div>
            <Show when={ids().length > 0}>
              <IconButton
                variant="ghost"
                ariaLabel="Refresh usage"
                dataTooltip="Refresh"
                loading={props.api.refreshing()}
                icon={<RefreshCw class="stroke-icon w-4 h-4" aria-hidden="true" />}
                onClick={() => props.api.refresh()}
              />
            </Show>
          </div>
          <Show
            when={ids().length > 0}
            fallback={
              <div class="ura-set-usage-empty">
                <p>None of your accounts report their usage. Subscriptions usually do.</p>
                <Button variant="secondary" onClick={() => props.onOpen('providers')}>
                  Open Model providers
                </Button>
              </div>
            }
          >
            <ol ref={drag.ref} class="ura-harness-list ura-set-harness-list" aria-label="Accounts">
              <For each={props.api.accounts()} keyed={(entry) => entry.item.id}>
                {(entry) => {
                  const account = () => entry().item;
                  return (
                    <li
                      class="ura-harness-item"
                      data-flip-item=""
                      data-dragging={drag.dragging() === account().id ? 'true' : undefined}
                    >
                      <div class="ura-harness-card">
                        <div class="ura-harness-row-head">
                          <button
                            type="button"
                            class="ura-harness-drag-handle"
                            aria-label={`Move ${account().name}, ${account().kind}. Use the up and down arrow keys.`}
                            data-tooltip="Drag to reorder"
                            onPointerDown={(event) => {
                              if (event.button !== 0) return;
                              event.preventDefault();
                              drag.start(account().id);
                            }}
                            onKeyDown={(event) => {
                              if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
                              event.preventDefault();
                              drag.step(account().id, event.key === 'ArrowUp' ? -1 : 1);
                            }}
                          >
                            <GripVertical class="stroke-icon w-4 h-4" aria-hidden="true" />
                          </button>
                          <Ring usage={account().usage} />
                          <div class="ura-set-harness-copy">
                            <span class="ura-set-usage-name">{account().name}</span>
                            <span class="ura-set-harness-note">{account().kind}</span>
                          </div>
                          <div class="ura-set-usage-limits">
                            <Limits usage={account().usage} />
                          </div>
                          <div class="ura-harness-row-controls">
                            <Switch
                              ariaLabel={`Show ${account().name}, ${account().kind}, in the sidebar`}
                              checked={!entry().hidden}
                              onChange={(on) => props.api.show(account().id, on)}
                            />
                          </div>
                        </div>
                      </div>
                    </li>
                  );
                }}
              </For>
            </ol>
          </Show>
        </section>

        <section class="ura-set-section" aria-labelledby="ura-set-h-usage-saved">
          <h3 id="ura-set-h-usage-saved" class="ura-set-section-title">
            Savings
          </h3>
          <PropertyGroup label="Savings">
            <PropertyRow
              label="Tokens saved"
              description="What the local cache kept from being sent. Counted apart from your accounts."
              settingId="usage.cacheSavings"
              leading={rowIcon(Zap)}
            >
              <span class="ura-set-saved-total ura-set-usage-saved">
                {formatTokens(props.tokensSaved)}
              </span>
              <Button
                variant="secondary"
                ariaLabel="See what was saved in Context & Cache"
                trailingIcon={<ChevronRight class="stroke-icon w-4 h-4" aria-hidden="true" />}
                onClick={() => props.onOpen('context')}
              >
                Details
              </Button>
            </PropertyRow>
          </PropertyGroup>
        </section>
      </div>
    </div>
  );
}

/** The sidebar's own ring. */
function Ring(props: { readonly usage: Sample }) {
  return (
    <span class="ura-set-usage-ring">
      <UsageMeter
        billing={props.usage.billing}
        shortPctLeft={props.usage.shortLimit?.pctLeft ?? null}
        weeklyPctLeft={props.usage.weeklyLimit?.pctLeft}
        creditPctLeft={props.usage.creditBalance?.pctLeft}
        center={renderUsageProviderMark(props.usage.providerId, 'meter')}
      />
    </span>
  );
}

function Limits(props: { readonly usage: Sample }) {
  const windows = () =>
    [props.usage.shortLimit, props.usage.weeklyLimit, props.usage.creditBalance].filter(
      (window): window is UsageMeterWindowSpec => window !== undefined,
    );
  return (
    <For each={windows()}>
      {(window) => (
        <div class="ura-set-usage-limit">
          <span>{window.label}</span>
          <strong data-tone={usageMeterTone(window.pctLeft)}>{window.pctLeft}% left</strong>
          <UsageMeterBar pctLeft={window.pctLeft} tone={usageMeterTone(window.pctLeft)} />
          <span class="ura-set-usage-reset">{window.resetLabel}</span>
        </div>
      )}
    </For>
  );
}
