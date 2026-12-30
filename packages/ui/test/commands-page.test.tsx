import { describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import type { AppCommand } from '@usagii/shared';
import { createI18n } from '../src/i18n/catalog';
import { AppCallError, type AppRpc, AppRpcContext } from '../src/lib/app-rpc';
import { AppSettingsContext, createAppSettings } from '../src/lib/app-settings';
import { CommandsPage } from '../src/pages/settings/CommandsPage';
import { PrimitiveI18nProvider } from '../src/primitives/shared';
import { flushMacrotasks } from './helpers/timing';

const settle = (): Promise<void> => flushMacrotasks(2);

function fakeRpc(initial: AppCommand[]) {
  let commands = [...initial];
  let enabled: Record<string, boolean> = {};
  let rev = 0;
  const calls: Array<{ readonly method: string; readonly params: Record<string, unknown> }> = [];
  const listeners = new Map<string, Set<(data: unknown) => void>>();
  const nextRevision = (): string => (++rev).toString(16).padStart(64, '0');
  const rpc = {
    call: async (method: string, params: Record<string, unknown> = {}) => {
      calls.push({ method, params });
      if (method === 'settings.get') {
        return { value: { enabled, projectEnabled: {} }, projects: {} };
      }
      if (method === 'settings.set') {
        const patch = (params.value ?? {}) as { enabled?: Record<string, boolean> };
        if (patch.enabled) enabled = { ...patch.enabled };
        return { value: { enabled, projectEnabled: {} }, projects: {} };
      }
      if (method === 'commands.list') return { commands };
      if (method === 'commands.create') {
        const revision = nextRevision();
        commands = [
          ...commands,
          {
            name: String(params.name),
            source: 'custom',
            description: String(params.description ?? ''),
            template: String(params.prompt ?? ''),
            ...(params.group ? { group: String(params.group) } : {}),
            origin: 'own',
            revision,
          },
        ];
        return { revision };
      }
      if (method === 'commands.save') {
        const current = commands.find((command) => command.name === params.from);
        if (!current || current.revision !== params.revision) {
          throw new AppCallError('conflict');
        }
        const revision = nextRevision();
        const saved: AppCommand = {
          name: String(params.name),
          source: 'custom',
          description: String(params.description ?? ''),
          template: String(params.prompt ?? ''),
          ...(params.group ? { group: String(params.group) } : {}),
          origin: 'own',
          revision,
        };
        commands = commands
          .filter((command) => command.name !== params.from)
          .concat(saved)
          .sort((a, b) => a.name.localeCompare(b.name));
        return { revision };
      }
      if (method === 'commands.delete') {
        commands = commands.filter((command) => command.name !== params.name);
        return {};
      }
      throw new Error(`unexpected ${method}`);
    },
    on: (topic: string, listener: (data: unknown) => void) => {
      const set = listeners.get(topic) ?? new Set();
      set.add(listener);
      listeners.set(topic, set);
      return () => set.delete(listener);
    },
    onReconnect: () => () => {},
  } as unknown as AppRpc;
  return { rpc, calls };
}

function mount(initial: AppCommand[]) {
  const fake = fakeRpc(initial);
  const settings = createAppSettings(fake.rpc);
  const i18n = createI18n('en');
  const view = render(() => (
    <AppRpcContext value={fake.rpc}>
      <AppSettingsContext value={settings}>
        <PrimitiveI18nProvider i18n={i18n}>
          <CommandsPage />
        </PrimitiveI18nProvider>
      </AppSettingsContext>
    </AppRpcContext>
  ));
  return { ...fake, view };
}

const COMMAND: AppCommand = {
  name: 'standup',
  source: 'custom',
  description: 'What changed since yesterday.',
  template: 'Summarize my commits since yesterday.',
  origin: 'own',
  revision: 'a'.repeat(64),
};

describe('CommandsPage', () => {
  test('lists saved commands and opens one for editing', async () => {
    const page = mount([COMMAND]);
    await settle();
    expect(page.view.container.textContent).toContain('/standup');
    expect(page.view.container.textContent).toContain('What changed since yesterday.');
    fireEvent.click(page.view.getByRole('button', { name: /\/standup/ }));
    await settle();
    const prompt = page.view.getByLabelText('Prompt') as HTMLTextAreaElement;
    expect(prompt.value).toBe('Summarize my commits since yesterday.');
    expect(page.view.queryByRole('button', { name: 'Save' })).toBeNull();
    fireEvent.input(prompt, { target: { value: 'Summarize in three points.' } });
    fireEvent.focusOut(prompt);
    await settle();
    // Nothing is written until Save.
    expect(page.calls.some((call) => call.method === 'commands.save')).toBe(false);
    fireEvent.click(page.view.getByRole('button', { name: 'Save' }));
    await settle();
    const save = page.calls.find((call) => call.method === 'commands.save');
    expect(save?.params).toEqual({
      from: 'standup',
      name: 'standup',
      description: 'What changed since yesterday.',
      prompt: 'Summarize in three points.',
      revision: 'a'.repeat(64),
    });
  });

  test('lists the app commands without a page, and own ones under their group', async () => {
    const page = mount([
      { ...COMMAND, group: 'Git' },
      { ...COMMAND, name: 'loose' },
    ]);
    await settle();
    const names = (label: string) =>
      [
        ...page.view.getByRole('list', { name: label }).querySelectorAll('.ura-set-harness-name'),
      ].map((el) => el.textContent?.trim());
    expect(names('Usagii')).toEqual(['/automate', '/compact', '/rewind', '/sh', '/spawn:role']);
    expect(page.view.queryByRole('button', { name: /\/compact/ })).toBeNull();
    expect(names('Git')).toEqual(['/standup']);
    expect(names('Your commands')).toEqual(['/loose']);

    // Out of the group again; the group goes away with its last command.
    fireEvent.click(page.view.getByRole('button', { name: /\/standup/ }));
    await settle();
    fireEvent.click(page.view.getByRole('combobox', { name: /^Group/ }));
    await settle();
    fireEvent.click(page.view.getByRole('option', { name: 'No group' }));
    await settle();
    const save = page.calls.find((call) => call.method === 'commands.save');
    expect(save?.params).toMatchObject({ from: 'standup', name: 'standup' });
    expect(save?.params).not.toHaveProperty('group');
  });

  test('renames a command from the name field', async () => {
    const page = mount([COMMAND]);
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: /\/standup/ }));
    await settle();
    const name = page.view.getByLabelText('Name') as HTMLInputElement;
    fireEvent.input(name, { target: { value: 'daily' } });
    fireEvent.keyDown(name, { key: 's', ctrlKey: true });
    await settle();
    const save = page.calls.find((call) => call.method === 'commands.save');
    expect(save?.params).toMatchObject({ from: 'standup', name: 'daily' });
    expect((page.view.getByLabelText('Name') as HTMLInputElement).value).toBe('daily');
    // The rename was saved once, with the next save continuing from the new name.
    expect(page.calls.filter((call) => call.method === 'commands.save')).toHaveLength(1);
  });

  test('choosing a group keeps text that is being edited, and Discard takes it back', async () => {
    const page = mount([COMMAND, { ...COMMAND, name: 'loose', group: 'Git' }]);
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: /\/standup/ }));
    await settle();
    fireEvent.input(page.view.getByLabelText('Prompt'), { target: { value: 'Half written' } });
    fireEvent.click(page.view.getByRole('combobox', { name: /^Group/ }));
    await settle();
    fireEvent.click(page.view.getByRole('option', { name: /^Git/ }));
    await settle();
    const saves = () => page.calls.filter((call) => call.method === 'commands.save');
    expect(saves()[0]?.params).toMatchObject({ prompt: COMMAND.template, group: 'Git' });
    const prompt = page.view.getByLabelText('Prompt') as HTMLTextAreaElement;
    expect(prompt.value).toBe('Half written');
    fireEvent.click(page.view.getByRole('button', { name: 'Save' }));
    await settle();
    // It goes on from the file the group made, and stays in the group.
    expect(saves()[1]?.params).toMatchObject({
      prompt: 'Half written',
      group: 'Git',
      revision: '1'.padStart(64, '0'),
    });
    expect(page.view.container.textContent).not.toContain('changed somewhere else');
    fireEvent.input(prompt, { target: { value: 'Oops' } });
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Discard' }));
    await settle();
    expect(prompt.value).toBe('Half written');
    expect(saves()).toHaveLength(2);
  });

  test('adds a command and refuses an empty prompt', async () => {
    const page = mount([]);
    await settle();
    expect(page.view.container.textContent).toContain('No commands yet.');
    fireEvent.click(page.view.getByRole('button', { name: 'New command' }));
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Save command' }));
    await settle();
    expect(page.calls.some((call) => call.method === 'commands.create')).toBe(false);
    expect(page.view.container.textContent).toContain('Write what the agent should do.');
    expect(page.view.container.textContent).toContain(
      'Use letters, numbers and dashes, like fix-tests.',
    );
    fireEvent.input(page.view.getByLabelText('Name'), { target: { value: '/Fix-Tests' } });
    fireEvent.input(page.view.getByLabelText('Description'), {
      target: { value: 'Runs the tests.' },
    });
    fireEvent.input(page.view.getByLabelText('Prompt'), {
      target: { value: 'Run the tests and fix what fails. $ARGUMENTS' },
    });
    fireEvent.click(page.view.getByRole('button', { name: 'Save command' }));
    await settle();
    const create = page.calls.find((call) => call.method === 'commands.create');
    expect(create?.params).toEqual({
      name: 'fix-tests',
      description: 'Runs the tests.',
      prompt: 'Run the tests and fix what fails. $ARGUMENTS',
    });
  });
});
