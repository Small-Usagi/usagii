import { describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import type { PluginItem } from '@usagii/shared';
import { createI18n } from '../src/i18n/catalog';
import { type AppRpc, AppRpcContext } from '../src/lib/app-rpc';
import { type AppSettings, AppSettingsContext } from '../src/lib/app-settings';
import { PluginsPage } from '../src/pages/settings/PluginsPage';
import { PrimitiveI18nProvider } from '../src/primitives/shared';
import { flushMacrotasks } from './helpers/timing';

const settle = (): Promise<void> => flushMacrotasks(2);

const PLUGIN: PluginItem = {
  id: 'standup-notes',
  name: 'Standup notes',
  version: '0.4.1',
  description: 'Turns chats into a short update.',
  commands: [{ name: 'standup', description: 'Writes the update.' }],
  skills: [{ name: 'standup-summary', description: 'Writes a short team update.' }],
  unused: [],
};

function mount(
  initial: readonly PluginItem[] = [],
  pickDirectory?: (title: string) => Promise<string | null>,
  failedLoads = 0,
) {
  let failuresLeft = failedLoads;
  let plugins = [...initial];
  const calls: Array<{ readonly method: string; readonly params: Record<string, unknown> }> = [];
  const settingSaves: unknown[] = [];
  const listeners = new Map<string, Set<(data: unknown) => void>>();
  const emit = (topic: string, data: unknown): void => {
    for (const listener of listeners.get(topic) ?? []) listener(data);
  };
  const rpc = {
    call: async (method: string, params: Record<string, unknown> = {}) => {
      calls.push({ method, params });
      if (method === 'plugins.list') {
        if (failuresLeft-- > 0) throw new Error('offline');
        return { plugins };
      }
      if (method === 'plugins.lookUp') return { lookupId: 'look-1' };
      if (method === 'plugins.install') {
        plugins = [...plugins, PLUGIN];
        return { id: PLUGIN.id };
      }
      if (method === 'plugins.remove') {
        plugins = plugins.filter((plugin) => plugin.id !== params.id);
        return {};
      }
      if (method === 'plugins.openFolder') return {};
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
  const settings = {
    setting: () => ({
      value: () => ({ enabled: {}, projectEnabled: {} }),
      own: () => ({}),
      ready: () => true,
      error: () => null,
      save: async (patch: unknown) => {
        settingSaves.push(patch);
        return true;
      },
      reset: async () => true,
    }),
  } as unknown as AppSettings;
  const i18n = createI18n('en');
  const view = render(() => (
    <AppRpcContext value={rpc}>
      <AppSettingsContext value={settings}>
        <PrimitiveI18nProvider i18n={i18n}>
          <PluginsPage {...(pickDirectory ? { pickDirectory } : {})} />
        </PrimitiveI18nProvider>
      </AppSettingsContext>
    </AppRpcContext>
  ));
  return { view, calls, settingSaves, emit };
}

describe('PluginsPage', () => {
  test('starts empty with an add button, lists plugins and switches one off', async () => {
    const empty = mount();
    await settle();
    expect(empty.view.container.textContent).toContain('No plugins yet.');
    expect(empty.view.container.textContent).toContain('Add one from a folder or a web address.');

    const page = mount([PLUGIN]);
    await settle();
    expect(page.view.container.textContent).toContain('Standup notes');
    expect(page.view.container.textContent).toContain('Turns chats into a short update.');
    fireEvent.click(page.view.getByRole('button', { name: 'Open folder' }));
    await settle();
    expect(page.calls.some((call) => call.method === 'plugins.openFolder')).toBe(true);
    fireEvent.click(page.view.getByRole('switch', { name: 'Use Standup notes' }));
    await settle();
    expect(page.settingSaves).toEqual([{ enabled: { 'standup-notes': false } }]);
  });

  test('opens a plugin to show what it can do and the remove button', async () => {
    const page = mount([PLUGIN]);
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: /Standup notes/ }));
    await settle();
    expect(page.view.container.textContent).toContain('What it can do');
    expect(page.view.container.textContent).toContain('/standup');
    expect(page.view.container.textContent).toContain('standup-summary');
    expect(page.view.getByRole('button', { name: /Hold to remove/ })).toBeTruthy();
  });

  test('looks up an address, shows the result and installs it', async () => {
    const page = mount();
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Add plugin' }));
    await settle();
    const address = page.view.getByLabelText('Plugin address') as HTMLInputElement;
    fireEvent.input(address, { target: { value: 'https://github.com/name/plugin' } });
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Look up' }));
    await settle();
    expect(page.calls.find((call) => call.method === 'plugins.lookUp')?.params).toEqual({
      address: 'https://github.com/name/plugin',
    });
    page.emit('plugins.found', { lookupId: 'look-1', plugin: PLUGIN });
    await settle();
    expect(page.view.container.textContent).toContain('Standup notes 0.4.1');
    expect(page.view.container.textContent).toContain('/standup');
    fireEvent.click(page.view.getByRole('button', { name: 'Install' }));
    await settle();
    expect(page.calls.find((call) => call.method === 'plugins.install')?.params).toEqual({
      lookupId: 'look-1',
    });
    expect(page.view.container.textContent).toContain('Standup notes');
  });

  test('shows a lookup error and looks up a chosen folder', async () => {
    let pickedTitle = '';
    const page = mount([], async (title) => {
      pickedTitle = title;
      return 'C:\\plugins\\mine';
    });
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Add plugin' }));
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Choose folder' }));
    await settle();
    expect(pickedTitle).toBe('Choose folder');
    expect(page.calls.find((call) => call.method === 'plugins.lookUp')?.params).toEqual({
      folder: 'C:\\plugins\\mine',
    });
    page.emit('plugins.found', { lookupId: 'look-1', code: 'invalid_manifest' });
    await settle();
    expect(page.view.container.textContent).toContain(
      'That folder or link does not have a valid plugin.',
    );
  });

  test('says the list could not be loaded and loads it again', async () => {
    const page = mount([PLUGIN], undefined, 1);
    await settle();
    expect(page.view.getByRole('alert').textContent).toContain("Couldn't load your plugins.");
    fireEvent.click(page.view.getByRole('button', { name: 'Try again' }));
    await settle();
    expect(page.view.queryByRole('alert')).toBeNull();
    expect(page.view.container.textContent).toContain('Standup notes');
  });
});
