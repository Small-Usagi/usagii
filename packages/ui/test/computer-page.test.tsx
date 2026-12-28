import { describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import { COMPUTER_SETTINGS_DEFAULTS, type ComputerSettings } from '@usagii/shared';
import { createSignal } from 'solid-js';
import { createI18n } from '../src/i18n/catalog';
import { type AppRpc, AppRpcContext } from '../src/lib/app-rpc';
import { type AppSettings, AppSettingsContext } from '../src/lib/app-settings';
import { ComputerPage } from '../src/pages/settings/ComputerPage';
import { PrimitiveI18nProvider } from '../src/primitives/shared';
import { flushMacrotasks } from './helpers/timing';

const settle = (): Promise<void> => flushMacrotasks(2);

function mount() {
  const [value, setValue] = createSignal<ComputerSettings>(COMPUTER_SETTINGS_DEFAULTS);
  const saves: unknown[] = [];
  const calls: string[] = [];
  const rpc = {
    call: async (method: string) => {
      calls.push(method);
      if (method === 'computer.openApps') {
        return {
          apps: [
            { id: 'figma', name: 'Figma', path: 'c:\\figma\\figma.exe' },
            { id: 'excel', name: 'Excel' },
          ],
        };
      }
      throw new Error(`unexpected ${method}`);
    },
    on: () => () => {},
    onReconnect: () => () => {},
  } as unknown as AppRpc;
  const settings = {
    setting: () => ({
      value: () => value(),
      own: () => ({}),
      ready: () => true,
      error: () => null,
      save: async (patch: Partial<ComputerSettings>) => {
        saves.push(patch);
        setValue((current) => ({ ...current, ...patch }));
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
          <ComputerPage />
        </PrimitiveI18nProvider>
      </AppSettingsContext>
    </AppRpcContext>
  ));
  return { view, saves, calls };
}

describe('ComputerPage', () => {
  test('starts off, turns on, and switches between look and control', async () => {
    const page = mount();
    await settle();
    expect(page.view.container.textContent).toContain(
      'Lets agents work in other apps on this computer.',
    );
    expect(page.view.container.textContent).toContain('No app rules yet.');
    const add = page.view.getByRole('button', { name: 'Add app' });
    expect((add as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(page.view.getByRole('switch', { name: 'Computer use' }));
    await settle();
    expect(page.saves).toEqual([{ enabled: true }]);
    fireEvent.click(page.view.getByRole('button', { name: 'Only look' }));
    await settle();
    expect(page.saves).toContainEqual({ control: false });
    expect(page.view.container.textContent).toContain(
      'See a window, but not change anything in it.',
    );
  });

  test('lists open apps, adds one with a rule, changes its policy and removes it', async () => {
    const page = mount();
    await settle();
    fireEvent.click(page.view.getByRole('switch', { name: 'Computer use' }));
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Add app' }));
    await settle();
    expect(page.calls).toContain('computer.openApps');
    expect(page.view.container.textContent).toContain('Open apps');
    fireEvent.click(page.view.getByRole('button', { name: 'Add Figma' }));
    await settle();
    expect(page.saves).toContainEqual({
      apps: [{ id: 'figma', name: 'Figma', policy: 'allow', path: 'c:\\figma\\figma.exe' }],
    });
    expect(page.view.container.textContent).toContain('Figma');

    fireEvent.click(page.view.getByRole('combobox', { name: 'Figma' }));
    await settle();
    fireEvent.click(page.view.getByRole('option', { name: 'Never' }));
    await settle();
    expect(page.saves).toContainEqual({
      apps: [{ id: 'figma', name: 'Figma', policy: 'deny', path: 'c:\\figma\\figma.exe' }],
    });

    fireEvent.click(page.view.getByRole('button', { name: 'Remove the rule for Figma' }));
    await settle();
    expect(page.saves).toContainEqual({ apps: [] });
  });
});
