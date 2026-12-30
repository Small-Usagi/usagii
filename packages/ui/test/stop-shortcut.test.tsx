import { afterEach, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import { COMPUTER_SETTINGS_DEFAULTS } from '@usagii/shared';
import { flush } from 'solid-js';
import { CommandPalette } from '../src/features/command-palette/CommandPalette';
import { createI18n } from '../src/i18n/catalog';
import { type AppRpc, AppRpcContext } from '../src/lib/app-rpc';
import { type AppSettings, AppSettingsContext } from '../src/lib/app-settings';
import { createHotkeySettings } from '../src/lib/hotkey-settings';
import { KeybindingsSettingsPanel } from '../src/pages/KeybindingsSettingsPanel';
import { ComputerPage } from '../src/pages/settings/ComputerPage';
import {
  findAppHotkeyConflicts,
  getHotkeyManager,
  HOTKEY_PLATFORMS,
  HotkeysProvider,
} from '../src/primitives/hotkeys';
import { PrimitiveI18nProvider } from '../src/primitives/shared';
import { appHotkeys, SYSTEM_HOTKEY_IDS } from '../src/registries/appHotkeys';
import { flushMacrotasks } from './helpers/timing';

const settle = async (): Promise<void> => {
  await flushMacrotasks(2);
  flush();
};
afterEach(() => {
  document.body.innerHTML = '';
});

type Overrides = Record<string, string | string[] | null>;

/** The keybindings page and the computer use page over one store, as the shell has them. */
async function mount(saved: Overrides = {}) {
  let stored = { version: 1 as const, overrides: saved };
  const writes: Overrides[] = [];
  const recording: boolean[] = [];
  const checked: string[] = [];
  let problem: string | null = null;
  let refuses = false;
  const store = createHotkeySettings({
    getHotkeySettings: async () => ({ settings: stored }),
    setHotkeySettings: async (settings) => {
      if (refuses) throw new Error('abort_keys_taken');
      writes.push(settings.overrides);
      stored = settings;
      return { settings };
    },
  });
  await store.syncFromEngine();
  const rpc = {
    call: async (method: string, params: { on: boolean; keys: string }) => {
      if (method === 'computer.abortKeys.recording') recording.push(params.on);
      if (method !== 'computer.abortKeys.check') return {};
      checked.push(params.keys);
      return { problem };
    },
    on: () => () => {},
    onReconnect: () => () => {},
  } as unknown as AppRpc;
  const settings = {
    setting: () => ({
      value: () => COMPUTER_SETTINGS_DEFAULTS,
      own: () => ({}),
      ready: () => true,
      error: () => null,
    }),
  } as unknown as AppSettings;
  const i18n = createI18n('en');
  const view = render(() => (
    <AppRpcContext value={rpc}>
      <AppSettingsContext value={settings}>
        <PrimitiveI18nProvider i18n={i18n}>
          <HotkeysProvider
            appHotkeys={appHotkeys}
            defaultOptions={{ platform: 'windows' }}
            customHotkeys={store.customHotkeys()}
            onCustomHotkeysChange={(next) => {
              store.saveOverrides(next);
            }}
          >
            <KeybindingsSettingsPanel store={store} locale="en" />
            <ComputerPage />
          </HotkeysProvider>
        </PrimitiveI18nProvider>
      </AppSettingsContext>
    </AppRpcContext>
  ));
  const row = (id: string) =>
    view.container.querySelector(`[data-setting-id="${id}"]`) as HTMLElement;
  const keysOf = (id: string) => row(id).querySelector('.ura-keys-button') as HTMLButtonElement;
  return {
    view,
    row,
    writes,
    recording,
    checked,
    store,
    say: (next: string | null) => {
      problem = next;
    },
    refuse: () => {
      refuses = true;
    },
    keysOf,
    record: async (id: string, key: KeyboardEventInit) => {
      fireEvent.click(keysOf(id));
      flush();
      press(key);
      await settle();
    },
  };
}
const press = (key: KeyboardEventInit): void => {
  document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...key }));
  flush();
};
const ABORT = 'keybindings.computer.abort';
const F9 = { key: 'F9', code: 'F9', ctrlKey: true, shiftKey: true };

test('the stop shortcut is checked against every other one, and no page listens to it', async () => {
  expect(findAppHotkeyConflicts(appHotkeys, { platforms: HOTKEY_PLATFORMS })).toEqual([]);
  for (const id of ['settings.open', 'composer.effort', 'browser.reload'] as const) {
    const taken = { ...appHotkeys, [id]: { ...appHotkeys[id], hotkey: 'Mod+Alt+Escape' } };
    expect(findAppHotkeyConflicts(taken as typeof appHotkeys).length).toBeGreaterThan(0);
  }
  const { view } = await mount();
  const listening = [...getHotkeyManager().registrations.state.values()];
  expect(
    listening.some(({ options }) => SYSTEM_HOTKEY_IDS.includes(options.appHotkeyId as never)),
  ).toBe(false);
  const event = new KeyboardEvent('keydown', {
    key: 'Escape',
    ctrlKey: true,
    altKey: true,
    bubbles: true,
    cancelable: true,
  });
  document.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(false);
  view.unmount();
});

test('new keys are tried with Windows, saved, and shown wherever the shortcut is', async () => {
  const page = await mount();
  expect(page.row(ABORT).textContent).toContain('CtrlAltEsc');
  expect(page.row('computer.stop').textContent).toContain('CtrlAltEsc');
  const announced = () =>
    page
      .row('computer.stop')
      .querySelector('[aria-keyshortcuts]')
      ?.getAttribute('aria-keyshortcuts');
  expect(announced()).toBe('Control+Alt+Escape');

  await page.record(ABORT, F9);
  expect(page.checked).toEqual(['Mod+Shift+F9']);
  expect(page.writes).toEqual([{ 'computer.abort': 'Mod+Shift+F9' }]);
  expect(page.row('computer.stop').textContent).toContain('CtrlShiftF9');
  expect(announced()).toBe('Control+Shift+F9');
  expect(page.keysOf(ABORT).getAttribute('aria-label')).toContain('Ctrl+Shift+F9');
  // There is no browser storage here, so using it would have failed.
  expect('localStorage' in globalThis).toBe(false);
  page.view.unmount();
});

test('keys that cannot be had are refused with the reason, and nothing changes', async () => {
  const page = await mount();
  await page.record(ABORT, { key: 'k', code: 'KeyK', ctrlKey: true, shiftKey: false });
  expect(page.row(ABORT).textContent).toContain('too easy to press by accident');
  await page.record(ABORT, { key: 'Tab', code: 'Tab', ctrlKey: true, altKey: true });
  expect(page.row(ABORT).textContent).toContain('Windows uses Ctrl+Alt+Tab itself');
  // Judged here, without asking Windows.
  expect(page.checked).toEqual([]);
  page.say('taken');
  await page.record(ABORT, F9);
  expect(page.row(ABORT).textContent).toContain('Another program already uses Ctrl+Shift+F9');
  // Backspace unsets other shortcuts, but this one always has keys.
  await page.record(ABORT, { key: 'Backspace', code: 'Backspace' });
  expect(page.writes).toEqual([]);
  expect(page.row(ABORT).textContent).toContain('CtrlAltEsc');

  // Windows changed its mind between the check and saving: the page goes back to what is saved.
  page.say(null);
  page.refuse();
  await page.record(ABORT, F9);
  await settle();
  expect(page.row(ABORT).textContent).toContain('CtrlAltEsc');
  expect(page.view.container.textContent).toContain('Couldn’t save keybindings');
  page.view.unmount();
});

test('another shortcut cannot take its keys away', async () => {
  const page = await mount({ 'computer.abort': 'Mod+Shift+F9' });
  await page.record('keybindings.settings.open', F9);
  const row = page.row('keybindings.settings.open');
  expect(row.textContent).toContain('already used by Stop everything');
  expect(row.textContent).toContain('always needs keys');
  expect(row.textContent).not.toContain('Use here instead');
  expect(page.writes).toEqual([]);
  page.view.unmount();
});

test('the stop shortcut is on hold only while keys are being recorded', async () => {
  const page = await mount();
  const start = () => {
    page.recording.length = 0;
    fireEvent.click(page.keysOf(ABORT));
    flush();
    expect(page.recording).toEqual([true]);
  };
  start();
  press({ key: 'Escape', code: 'Escape' });
  expect(page.recording).toEqual([true, false]);

  start();
  window.dispatchEvent(new Event('blur'));
  flush();
  expect(page.recording).toEqual([true, false]);

  start();
  await page.record(ABORT, F9);
  expect(page.recording.at(-1)).toBe(false);

  start();
  page.view.unmount();
  flush();
  expect(page.recording).toEqual([true, false]);
});

test('the command palette shows the keys and stops everything', async () => {
  let stopped = 0;
  const none = () => undefined;
  const view = render(() => (
    <PrimitiveI18nProvider i18n={createI18n('en')}>
      <HotkeysProvider
        appHotkeys={appHotkeys}
        defaultOptions={{ platform: 'windows' }}
        customHotkeys={{ 'computer.abort': 'Mod+Shift+F9' }}
      >
        <CommandPalette
          modalId="command-palette"
          onClose={none}
          payload={{
            rightPaneCount: 0,
            splitPanes: [],
            onSplitRight: none,
            onToggleBottomTerminal: none,
            onOpenSettings: none,
            onToggleTheme: none,
            onNewThread: none,
            onStopAll: () => {
              stopped += 1;
            },
            threads: [],
            onSelectThread: none,
            projects: [],
            onSelectProject: none,
          }}
        />
      </HotkeysProvider>
    </PrimitiveI18nProvider>
  ));
  const item = [...view.container.querySelectorAll('[role="option"]')].find((option) =>
    option.textContent?.includes('Stop everything'),
  );
  expect(item?.textContent).toContain('Ctrl+Shift+F9');
  fireEvent.pointerDown(item as HTMLElement, { button: 0 });
  fireEvent.click(item as HTMLElement);
  expect(stopped).toBe(1);
  view.unmount();
});
