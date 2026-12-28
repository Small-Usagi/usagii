import { describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import {
  DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS,
  SUBAGENT_INHERIT_HARNESS_ID,
  type SubagentOrchestrationSettings,
} from '@usagii/shared';
import { createSignal } from 'solid-js';
import { createI18n } from '../src/i18n/catalog';
import type { SubagentSettingsStore } from '../src/lib/subagent-settings';
import { SubagentsPage } from '../src/pages/settings/SubagentsPage';
import { HarnessModelsContext } from '../src/pages/settings/shared/HarnessModelField';
import type { RepoRoles } from '../src/pages/settings/subagents/ImportRolesPage';
import { PrimitiveI18nProvider } from '../src/primitives/shared';
import { holdButton } from './helpers/hold-button';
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

function mount(repo?: RepoRoles) {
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
        <SubagentsPage store={store} repo={repo} />
      </PrimitiveI18nProvider>
    </HarnessModelsContext>
  ));
  return { view, calls, settings, patch: store.updateProfile };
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

  test('imports the ticked repo roles, leaving risky ones for the user to pick', async () => {
    const role = (id: string, extra: object = {}) => ({
      profile: { ...DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS.profiles[0], id, name: id, ...extra },
      sourcePath: `.claude/agents/${id}.md`,
      sourceKind: 'claude',
      warnings: [],
      unmappedFields: [],
    });
    const scans: boolean[] = [];
    const saved: string[][] = [];
    const page = mount({
      scan: async (others) => {
        scans.push(others);
        return {
          candidates: [
            role('docs'),
            { ...role('explore'), replacesProfileId: 'explore' },
            role('lint', {
              hooks: [
                { event: 'onFileMutated', action: 'command', command: 'bun lint', timeoutMs: 1 },
              ],
            }),
          ] as never,
          errors: [{ sourcePath: '.cursor/agents/bad.md', reason: 'Broken header.' }] as never,
        };
      },
      save: async (profiles) => {
        saved.push(profiles.map((profile) => profile.id));
      },
    });
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Browse roles in this repo' }));
    await settle();
    const text = page.view.container.textContent;
    expect(text).toContain('Replaces your Explore role.');
    expect(text).toContain('bun lint');
    expect(text).toContain("Can't be read. Broken header.");
    fireEvent.click(page.view.getByRole('checkbox', { name: 'Import lint' }));
    await settle();
    fireEvent.click(page.view.getByRole('switch', { name: "Other tools' folders" }));
    await settle();
    expect(scans).toEqual([true, false]);
    fireEvent.click(page.view.getByRole('button', { name: 'Import 2' }));
    await settle();
    expect(saved).toEqual([['docs', 'lint']]);
    expect(page.view.container.textContent).toContain('At the same time');
  });

  test('says so when the repo has no roles or cannot be read', async () => {
    for (const [scan, text] of [
      [async () => ({ candidates: [], errors: [] }), 'This repo has no roles to import.'],
      [() => Promise.reject(new Error('gone')), "Couldn't look in this repo."],
    ] as const) {
      const page = mount({ scan, save: async () => undefined });
      await settle();
      fireEvent.click(page.view.getByRole('button', { name: 'Browse roles in this repo' }));
      await settle();
      expect(page.view.container.textContent).toContain(text);
      page.view.unmount();
    }
  });

  test('a chosen model goes back to the chat’s model with its x', async () => {
    const page = mount();
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: /Explore/ }));
    await settle();
    const harness = () =>
      page.settings().profiles.find((profile) => profile.id === 'explore')?.harnessId;
    expect(page.view.queryByRole('button', { name: 'Same as chat' })).toBeNull();
    page.patch('explore', { harnessId: 'claude-code', modelId: 'default', providerId: 'default' });
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Same as chat' }));
    await settle();
    expect(harness()).toBe(SUBAGENT_INHERIT_HARNESS_ID);
  });

  test('reorders and removes backup models', async () => {
    const page = mount();
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: /Explore/ }));
    await settle();
    const backups = () =>
      page.settings().profiles.find((profile) => profile.id === 'explore')?.fallbackModels ?? [];
    const start = backups().length;
    fireEvent.click(page.view.getByRole('button', { name: /^Add backup model/ }));
    await settle();
    expect(backups()).toHaveLength(start + 1);
    const added = backups()[start];
    if (start > 0) {
      const handle = page.view.getByRole('button', {
        name: new RegExp(`^Move backup ${start + 1}`),
      });
      fireEvent.keyDown(handle, { key: 'ArrowUp' });
      await settle();
      expect(backups()[start - 1]).toEqual(added);
    }
    fireEvent.click(page.view.getByRole('button', { name: 'Remove backup 1' }));
    await settle();
    expect(backups()).toHaveLength(start);
  });

  test('the tool menu groups tools, marks read-only ones off and steps with the arrow keys', async () => {
    const page = mount();
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'New role' }));
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Add tool rule' }));
    await settle();
    expect(page.view.getByRole('option', { name: /Edit files/ })).toHaveProperty('disabled', true);
    const marked = () => document.querySelector('.ura-set-tool-option[aria-selected="true"]')?.id;
    const first = marked();
    fireEvent.keyDown(page.view.getByRole('combobox', { name: 'Search tools or type a name' }), {
      key: 'ArrowDown',
    });
    await settle();
    expect(marked()).not.toBe(first);
  });

  test('holding deletes a custom role and letting go early keeps it', async () => {
    const page = mount();
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'New role' }));
    await settle();
    const button = page.view.getByRole('button', { name: 'Hold to delete New role' });
    holdButton(button, 300, true);
    expect(page.calls.some((call) => call.op === 'removeProfile')).toBe(false);
    holdButton(button, 2000);
    await settle();
    expect(page.calls).toContainEqual({ op: 'removeProfile', args: ['custom-1'] });
    expect(page.view.container.textContent).toContain('Roles');
  });

  const hooksOf = (page: ReturnType<typeof mount>) =>
    page.settings().profiles.find((profile) => profile.id === 'implement')?.hooks;

  test('adds a hook once it has a command', async () => {
    const page = mount();
    page.patch('implement', { hooks: undefined });
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: /^Implement/ }));
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Add hook' }));
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Add hook' }));
    await settle();
    expect(hooksOf(page)).toBeUndefined();
    fireEvent.input(page.view.getByLabelText('Command'), { target: { value: 'bun run lint' } });
    fireEvent.click(page.view.getByRole('button', { name: 'Add hook' }));
    await settle();
    expect(hooksOf(page)).toEqual([
      { event: 'onFileMutated', action: 'command', command: 'bun run lint', timeoutMs: 30_000 },
    ]);
  });

  test('removing a hook above the edited one saves to the right hook and keeps its filter', async () => {
    const page = mount();
    const turn = {
      event: 'onTurnCompleted',
      action: 'command',
      matcher: 'migrations/**',
      command: 'echo B',
      timeoutMs: 15_000,
    } as const;
    page.patch('implement', {
      hooks: [
        { event: 'onFileMutated', action: 'command', command: 'echo A', timeoutMs: 10_000 },
        turn,
      ],
    });
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: /^Implement/ }));
    await settle();
    fireEvent.click(page.view.getAllByRole('button', { name: 'Edit hook' })[1] as HTMLElement);
    await settle();
    fireEvent.click(page.view.getAllByRole('button', { name: 'Remove hook' })[0] as HTMLElement);
    await settle();
    fireEvent.input(page.view.getByLabelText('Command'), { target: { value: 'echo C' } });
    fireEvent.click(page.view.getByRole('button', { name: 'Save' }));
    await settle();
    expect(hooksOf(page)).toEqual([{ ...turn, command: 'echo C' }]);
  });
});
