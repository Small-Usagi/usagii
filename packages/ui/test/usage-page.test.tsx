import { describe, expect, test } from 'bun:test';
import { fireEvent, render, within } from '@solidjs/testing-library';
import { DEFAULT_USAGE_RAIL_SETTINGS, type UsageRailSettings } from '@usagii/shared';
import { createI18n } from '../src/i18n/catalog';
import type { UsageRailSettingsStore } from '../src/lib/usage-rail-settings';
import { UsagePage } from '../src/pages/settings/UsagePage';
import { PrimitiveI18nProvider } from '../src/primitives/shared';
import type { UsageMeterRegistration } from '../src/registries';
import { flushMacrotasks } from './helpers/timing';

const settle = (): Promise<void> => flushMacrotasks(2);

const CLAUDE: UsageMeterRegistration = {
  id: 'claude:plan',
  providerId: 'claude-subscription',
  label: 'Claude',
  sourceKind: 'quota',
  meter: () => ({
    id: 'claude:plan',
    providerId: 'claude-subscription',
    label: 'Claude',
    billing: 'quota',
    shortLimit: { label: '5-hour limit', pctLeft: 72, resetLabel: 'Resets in 2h 10m' },
    weeklyLimit: { label: 'Weekly limit', pctLeft: 41, resetLabel: 'Resets Monday' },
  }),
};

const OPENROUTER: UsageMeterRegistration = {
  id: 'openrouter:key',
  providerId: 'openrouter',
  label: 'OpenRouter',
  sourceKind: 'credit',
  meter: () => null,
};

function makeStore(initial: UsageRailSettings = DEFAULT_USAGE_RAIL_SETTINGS) {
  let settings = initial;
  const calls: string[] = [];
  const store: UsageRailSettingsStore = {
    settings: () => settings,
    hydrated: () => true,
    lastError: () => null,
    setOrder: (ids) => {
      calls.push(`order:${ids.join(',')}`);
      settings = { ...settings, order: [...ids] };
      return 'saved';
    },
    setHidden: (id, hidden) => {
      calls.push(`hidden:${id}:${hidden}`);
      settings = {
        ...settings,
        hidden: hidden ? [...settings.hidden, id] : settings.hidden.filter((other) => other !== id),
      };
      return 'saved';
    },
    syncFromEngine: async () => {
      calls.push('sync');
      return settings;
    },
  };
  return { store, calls };
}

function mount(options: {
  readonly sources?: readonly UsageMeterRegistration[];
  readonly store?: UsageRailSettingsStore;
  readonly onOpenProviders?: () => void;
  readonly onOpenContext?: () => void;
  readonly tokensSaved?: number;
}) {
  const i18n = createI18n('en');
  const view = render(() => (
    <PrimitiveI18nProvider i18n={i18n}>
      <UsagePage
        store={options.store ?? makeStore().store}
        sources={() => options.sources ?? [CLAUDE, OPENROUTER]}
        tokensSaved={() => options.tokensSaved ?? 1_919_200}
        locale="en"
        onOpenProviders={options.onOpenProviders}
        onOpenContext={options.onOpenContext}
      />
    </PrimitiveI18nProvider>
  ));
  return view;
}

describe('UsagePage', () => {
  test('money left is written out without a bar, and single models have their own', async () => {
    const meter = (extra: object): UsageMeterRegistration => ({
      ...OPENROUTER,
      id: JSON.stringify(extra),
      meter: () => ({ id: 'm', providerId: 'deepseek', label: 'M', billing: 'credit', ...extra }),
    });
    const money = mount({ sources: [meter({ balance: '$4.20' })] });
    await settle();
    expect(money.container.textContent).toContain('Credit balance$4.20');
    expect(money.container.querySelector('[role="progressbar"]')).toBeNull();
    expect(money.container.textContent).not.toContain('%');
    money.unmount();

    const models = mount({
      sources: [
        meter({
          billing: 'quota',
          monthlyLimit: { label: 'Monthly', pctLeft: 75, resetLabel: '' },
          modelLimits: [{ label: 'Opus, Weekly', pctLeft: 60, resetLabel: '' }],
        }),
      ],
    });
    await settle();
    expect(models.container.textContent).toContain('Opus, Weekly60% left');
    // Only a monthly limit: it is the main arc, not a ring around an empty one.
    const ring = models.container.querySelector('.ura-usage-meter');
    expect(ring?.getAttribute('data-has-outer')).toBe('false');
    expect(ring?.querySelector('[data-arc="weekly"]')?.getAttribute('opacity')).toBe('1');
  });

  test('lists registered accounts with their limits and switches one off', async () => {
    const { store, calls } = makeStore();
    const view = mount({ store });
    await settle();
    expect(view.container.textContent).toContain('Claude');
    expect(view.container.textContent).toContain('Subscription');
    expect(view.container.textContent).toContain('72% left');
    expect(view.container.textContent).toContain('Resets Monday');
    expect(view.container.textContent).toContain('OpenRouter');
    expect(view.container.textContent).toContain('Prepaid credit');
    expect(view.container.textContent).toContain('No data yet');
    fireEvent.click(
      view.getByRole('switch', { name: 'Show Claude, Subscription, in the sidebar' }),
    );
    await settle();
    expect(calls).toContain('hidden:claude:plan:true');
    fireEvent.click(view.getByRole('button', { name: 'Refresh usage' }));
    await settle();
    expect(calls).toContain('sync');
  });

  test('shows savings and opens Context & Cache or Model providers from the empty state', async () => {
    let openedContext = 0;
    let openedProviders = 0;
    const withAccounts = mount({
      onOpenContext: () => {
        openedContext += 1;
      },
    });
    await settle();
    expect(withAccounts.container.textContent).toContain('1.9M');
    fireEvent.click(withAccounts.getByRole('button', { name: /See what was saved/ }));
    await settle();
    expect(openedContext).toBe(1);

    const empty = mount({
      sources: [],
      onOpenProviders: () => {
        openedProviders += 1;
      },
    });
    await settle();
    expect(empty.container.textContent).toContain(
      'None of your accounts report their usage. Subscriptions usually do.',
    );
    fireEvent.click(empty.getByRole('button', { name: 'Open Model providers' }));
    await settle();
    expect(openedProviders).toBe(1);
  });

  test('a failed load can be tried again, a failed save cannot', async () => {
    const { store, calls } = makeStore();
    const failed = mount({ store: { ...store, lastError: () => 'sync_failed' } });
    await settle();
    const alert = within(failed.getByRole('alert'));
    expect(alert.getByText("Couldn't load your usage settings.")).toBeTruthy();
    fireEvent.click(alert.getByRole('button', { name: 'Try again' }));
    await settle();
    expect(calls).toContain('sync');
    failed.unmount();

    const unsaved = mount({ store: { ...store, lastError: () => 'write_failed' } });
    await settle();
    expect(within(unsaved.getByRole('alert')).queryByRole('button')).toBeNull();
  });
});
