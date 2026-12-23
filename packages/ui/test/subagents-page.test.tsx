import { describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import {
  DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS,
  type SubagentOrchestrationSettings,
} from '@usagii/shared';
import { createSignal } from 'solid-js';
import { PrimitiveI18nProvider } from '../src/components/primitives/shared';
import { createI18n } from '../src/i18n/catalog';
import type { SubagentSettingsStore } from '../src/lib/subagent-settings';
import { SubagentsPage } from '../src/pages/settings/SubagentsPage';
import { HarnessModelsContext } from '../src/pages/settings/shared/HarnessModelField';
import { flushMacrotasks } from './helpers/timing';

const settle = (): Promise<void> => flushMacrotasks(2);

const fakeHarnessModels = {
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
  models: {
    registry: () => [],
    providers: () => [],
    planAccess: () => [],
  },
} as never;

function mount() {
  const [settings, setSettings] = createSignal<SubagentOrchestrationSettings>(
    structuredClone(DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS),
  );
  const calls: Array<{ readonly op: string; readonly args: unknown[] }> = [];
  const store: SubagentSettingsStore = {
    settings,
    hydrated: () => true,
    lastError: () => null,
    setEnabled: (enabled) => {
      calls.push({ op: 'setEnabled', args: [enabled] });
      setSettings((prev) => ({ ...prev, enableSubagents: enabled }));
      return 'saved';
    },
    setMaxConcurrency: (maxConcurrency) => {
      calls.push({ op: 'setMaxConcurrency', args: [maxConcurrency] });
      setSettings((prev) => ({ ...prev, maxConcurrency }));
      return 'saved';
    },
    updateProfile: (id, patch) => {
      calls.push({ op: 'updateProfile', args: [id, patch] });
      setSettings((prev) => ({
        ...prev,
        profiles: prev.profiles.map((profile) =>
          profile.id === id ? { ...profile, ...patch } : profile,
        ),
      }));
      return 'saved';
    },
    addProfile: (profile) => {
      calls.push({ op: 'addProfile', args: [profile] });
      setSettings((prev) => ({ ...prev, profiles: [...prev.profiles, profile] }));
      return 'saved';
    },
    removeProfile: (id) => {
      calls.push({ op: 'removeProfile', args: [id] });
      setSettings((prev) => ({
        ...prev,
        profiles: prev.profiles.filter((profile) => profile.id !== id),
      }));
      return 'saved';
    },
    resetProfile: (id) => {
      calls.push({ op: 'resetProfile', args: [id] });
      return 'saved';
    },
    resetDefaults: () => 'saved',
    syncFromEngine: async () => settings(),
  };
  const i18n = createI18n('en');
  const view = render(() => (
    <HarnessModelsContext value={fakeHarnessModels}>
      <PrimitiveI18nProvider i18n={i18n}>
        <SubagentsPage store={store} />
      </PrimitiveI18nProvider>
    </HarnessModelsContext>
  ));
  return { view, calls, settings };
}

describe('SubagentsPage', () => {
  test('lists roles, toggles the master switch and concurrency, and switches a role off', async () => {
    const page = mount();
    await settle();
    expect(page.view.container.textContent).toContain('Explore');
    expect(page.view.container.textContent).toContain('Implement');
    expect(page.view.container.textContent).toContain('Roles');
    fireEvent.click(page.view.getByRole('button', { name: 'Decrease At the same time' }));
    await settle();
    expect(page.calls.some((call) => call.op === 'setMaxConcurrency')).toBe(true);
    fireEvent.click(page.view.getByRole('switch', { name: 'Use subagents' }));
    await settle();
    expect(page.calls).toContainEqual({ op: 'setEnabled', args: [false] });
    fireEvent.click(page.view.getByRole('switch', { name: 'Use Explore' }));
    await settle();
    expect(
      page.calls.some((call) => call.op === 'updateProfile' && call.args[0] === 'explore'),
    ).toBe(true);
  });

  test('creates a role, opens its editor, edits the name and adds a tool rule', async () => {
    const page = mount();
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'New role' }));
    await settle();
    expect(page.view.container.textContent).toContain('How it works');
    expect(page.view.container.textContent).toContain('Use this role');
    expect(page.view.getByRole('button', { name: 'Hold to delete New role' })).toBeTruthy();

    const name = page.view.getByLabelText('Name') as HTMLInputElement;
    fireEvent.input(name, { target: { value: 'Docs helper' } });
    fireEvent.keyDown(name, { key: 'Enter' });
    await settle();
    const renamed = page.calls.find(
      (call) =>
        call.op === 'updateProfile' && (call.args[1] as { name?: string }).name === 'Docs helper',
    );
    expect(renamed?.args[0]).toBe('custom-1');

    fireEvent.click(page.view.getByRole('button', { name: 'Add tool rule' }));
    await settle();
    fireEvent.click(page.view.getByRole('option', { name: 'Run tests' }));
    await settle();
    const toolCall = page.calls.find(
      (call) =>
        call.op === 'updateProfile' &&
        typeof (call.args[1] as { toolPolicies?: Record<string, string> }).toolPolicies
          ?.run_tests === 'string',
    );
    expect(toolCall).toBeTruthy();
  });

  test('opens a built-in role with reset, and edits its instructions', async () => {
    const page = mount();
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: /Explore/ }));
    await settle();
    expect(page.view.getByRole('button', { name: 'Hold to reset Explore' })).toBeTruthy();
    const instructions = page.view.getByLabelText('Instructions') as HTMLTextAreaElement;
    fireEvent.input(instructions, { target: { value: 'Look around first.' } });
    await settle();
    expect(
      page.calls.some(
        (call) =>
          call.op === 'updateProfile' &&
          call.args[0] === 'explore' &&
          (call.args[1] as { instructions?: string }).instructions === 'Look around first.',
      ),
    ).toBe(true);
  });
});
