import { describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import { createSignal } from 'solid-js';
import { PrimitiveI18nProvider } from '../src/components/primitives/shared';
import { createI18n } from '../src/i18n/catalog';
import { type AppSettings, AppSettingsContext } from '../src/lib/app-settings';
import { createBrowserSettings } from '../src/lib/browser-settings';
import type { OptionalToolsSessionIpc } from '../src/lib/engine-ipc';
import { BrowserPage } from '../src/pages/settings/BrowserPage';
import { flushMacrotasks } from './helpers/timing';

const settle = (): Promise<void> => flushMacrotasks(2);

function mount() {
  const saved: unknown[] = [];
  const [value, setValue] = createSignal({
    screenSize: 'responsive',
    agentControl: true,
    agentPasswords: true,
    agentResize: true,
  });
  const settings = {
    setting: () => ({
      value: () => value(),
      own: () => ({}),
      ready: () => true,
      error: () => null,
      save: async (patch: Record<string, unknown>) => {
        saved.push(patch);
        setValue((prev) => ({ ...prev, ...patch }));
        return true;
      },
      reset: async () => true,
    }),
  } as unknown as AppSettings;
  const memory = new Map<string, string>();
  const browserSettings = createBrowserSettings({
    getItem: (key) => memory.get(key) ?? null,
    setItem: (key, next) => void memory.set(key, next),
  });
  const installed: string[] = [];
  const optionalTools = {
    probeOptionalTool: async (id: string) => ({
      id,
      displayName: id,
      description: '',
      status: 'not_installed',
    }),
    installOptionalTool: async (id: string) => {
      installed.push(id);
      return { id, displayName: id, description: '', status: 'ready' };
    },
  } as unknown as OptionalToolsSessionIpc;
  const view = render(() => (
    <AppSettingsContext value={settings}>
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <BrowserPage settings={browserSettings} optionalTools={optionalTools} />
      </PrimitiveI18nProvider>
    </AppSettingsContext>
  ));
  return { view, saved, browserSettings, installed };
}

describe('BrowserPage', () => {
  test('agent switches save the browser setting and passwords follow browser control', async () => {
    const page = mount();
    await settle();
    fireEvent.click(page.view.getByRole('switch', { name: 'Browser control' }));
    await settle();
    expect(page.saved).toContainEqual({ agentControl: false });
    expect(
      (page.view.getByRole('switch', { name: 'Password requests' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (page.view.getByRole('switch', { name: 'Screen size changes' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  test('homepage saves on Enter and the browser setting keeps it', async () => {
    const page = mount();
    await settle();
    const input = page.view.getByLabelText('Homepage') as HTMLInputElement;
    fireEvent.input(input, { target: { value: 'example.com' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await settle();
    expect(page.browserSettings.homepage()).toBe('https://example.com/');
  });

  test('installing Playwright turns the agent switch on for it', async () => {
    const page = mount();
    await settle();
    const playwrightSwitch = page.view.getByRole('switch', {
      name: 'Playwright for agents',
    }) as HTMLButtonElement;
    expect(playwrightSwitch.disabled).toBe(true);
    const row = page.view.container.querySelector('[data-setting-id="browser.playwright"]');
    fireEvent.click(row?.querySelector('button') as HTMLButtonElement);
    await settle();
    expect(page.installed).toEqual(['playwright-core']);
    expect(playwrightSwitch.disabled).toBe(false);
    fireEvent.click(playwrightSwitch);
    await settle();
    expect(page.browserSettings.playwrightEnabled()).toBe(true);
  });
});
