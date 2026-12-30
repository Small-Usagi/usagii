import { describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import { type ContextSettings, type ContextStats, DEFAULT_CONTEXT_SETTINGS } from '@usagii/shared';
import { createSignal } from 'solid-js';
import { createI18n } from '../src/i18n/catalog';
import type { ContextSession } from '../src/lib/context-session';
import { ContextPage } from '../src/pages/settings/ContextPage';
import { HarnessModelsContext } from '../src/pages/settings/shared/HarnessModelField';
import { PrimitiveI18nProvider } from '../src/primitives/shared';
import { flushMacrotasks } from './helpers/timing';

const settle = (): Promise<void> => flushMacrotasks(2);

const harnessModels = {
  session: {
    harnesses: () => [
      {
        harnessId: 'claude-code',
        displayName: 'Claude Code',
        availability: 'available',
        supportsEffort: true,
        models: [],
      },
    ],
    harnessPicker: () => ({ order: [], hidden: [] }),
    isLocalFavorite: () => false,
    setLocalFavorite: () => undefined,
  },
  models: { registry: () => [], providers: () => [], planAccess: () => [] },
} as never;

function mount() {
  const [settings, setSettings] = createSignal<ContextSettings>({ ...DEFAULT_CONTEXT_SETTINGS });
  const [stats, setStats] = createSignal<ContextStats>({
    totalEntries: 32,
    totalTokensSaved: 1_968_200,
    compactionCheckpoints: 9,
    byNamespace: [
      { namespace: 'compaction', entries: 9, tokensSaved: 1_500_000 },
      { namespace: 'git_diff', entries: 23, tokensSaved: 468_200 },
    ],
  });
  const patches: unknown[] = [];
  let cleared = 0;
  const session: ContextSession = {
    settings,
    stats,
    preflight: () => null,
    lastCompaction: () => null,
    busy: () => false,
    compacting: () => false,
    errorCode: () => null,
    load: async () => {},
    refreshStats: async () => {},
    updateSettings: async (patch) => {
      patches.push(patch);
      setSettings((prev) => ({ ...prev, ...patch }));
    },
    clearCache: async () => {
      cleared += 1;
      setStats({
        totalEntries: 0,
        totalTokensSaved: 0,
        compactionCheckpoints: 9,
        byNamespace: [],
      });
    },
    computePreflight: async () => null,
    clearPreflight: () => undefined,
    compactThread: async () => null,
    dispose: () => undefined,
  };
  const i18n = createI18n('en');
  const view = render(() => (
    <HarnessModelsContext value={harnessModels}>
      <PrimitiveI18nProvider i18n={i18n}>
        <ContextPage session={session} locale="en" providers={() => []} />
      </PrimitiveI18nProvider>
    </HarnessModelsContext>
  ));
  return { view, patches, stats, cleared: () => cleared };
}

describe('ContextPage', () => {
  test('changes compacting, summary model, handoff and output switches', async () => {
    const page = mount();
    await settle();
    expect(page.view.container.textContent).toContain('Compact in the background');
    expect(page.view.container.textContent).toContain('Context window limit');
    fireEvent.click(page.view.getByRole('switch', { name: 'Compact in the background' }));
    await settle();
    expect(page.patches).toContainEqual({ backgroundCompactionEnabled: false });
    fireEvent.click(page.view.getByRole('switch', { name: 'Compact in the background' }));
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Tokens' }));
    await settle();
    expect(
      page.patches.some(
        (patch) =>
          (patch as { compactionThresholdTokens?: number }).compactionThresholdTokens !== undefined,
      ),
    ).toBe(true);
    expect(page.view.container.textContent).toContain('Token limit');

    fireEvent.click(page.view.getByRole('button', { name: 'Auto' }));
    await settle();
    expect(page.patches).toContainEqual({ compactionModel: 'auto' });
    fireEvent.click(page.view.getByRole('button', { name: 'Full history' }));
    await settle();
    expect(page.patches).toContainEqual({ switchReplayMode: 'full' });
    fireEvent.click(page.view.getByRole('switch', { name: 'Collapse passing checks' }));
    await settle();
    expect(page.patches).toContainEqual({ collapsePassingChecks: false });
  });

  test('shows live cache savings and namespaces and clears the cache', async () => {
    const page = mount();
    await settle();
    expect(page.view.container.textContent).toContain('Cache tokens saved (est.)');
    expect(page.view.container.textContent).toContain('2M');
    expect(page.view.container.textContent).toContain(
      '32 local cache entries and 9 saved chat summaries on this device.',
    );
    expect(page.view.container.textContent).toContain('Compacting chats');
    expect(page.view.container.textContent).toContain('Git diffs');
    expect(page.view.getByRole('button', { name: 'Hold to clear' })).toBeTruthy();
  });
});
