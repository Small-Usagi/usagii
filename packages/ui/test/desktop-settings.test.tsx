import { describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import { createI18n, translate } from '../src/i18n/catalog';
import { createDesktopSettingsPort, type DesktopSettings } from '../src/lib/desktop-settings';
import { applyTranslucentWindow, syncTranslucentWindow } from '../src/lib/translucent-window';
import { DesktopSettingsSection } from '../src/pages/DesktopSettingsSection';
import { TranslucentWindowRow } from '../src/pages/TranslucentWindowRow';
import { PrimitiveI18nProvider } from '../src/primitives/shared';
import { flushMacrotasks } from './helpers/timing';

/** A host that behaves like `desktop_settings_get` / `desktop_settings_set`. */
function fakeHost(start: DesktopSettings) {
  const host = {
    state: start,
    fail: false,
    calls: [] as { cmd: string; args: unknown }[],
    invoke: async (cmd: string, args?: Record<string, unknown>): Promise<unknown> => {
      host.calls.push({ cmd, args });
      if (host.fail) throw 'operation_failed';
      if (cmd === 'desktop_settings_set') {
        host.state = { ...host.state, ...(args?.patch as Partial<DesktopSettings>) };
      }
      return host.state;
    },
  };
  return host;
}

async function mount(host: ReturnType<typeof fakeHost>) {
  const port = createDesktopSettingsPort(host.invoke);
  const view = render(() => (
    <PrimitiveI18nProvider i18n={createI18n('en')}>
      <DesktopSettingsSection id="app" port={port} />
    </PrimitiveI18nProvider>
  ));
  await flushMacrotasks();
  const toggle = (label: string): HTMLInputElement =>
    view.getByRole('switch', { name: label }) as HTMLInputElement;
  return { ...view, toggle };
}

const isOn = (el: HTMLInputElement): boolean =>
  el.getAttribute('aria-checked') === 'true' || el.checked === true;

const STARTUP = translate('en', 'general.openAtStartup.label');
const TRAY = translate('en', 'general.closeToTray.label');
const TRANSLUCENT = translate('en', 'appearance.translucentWindow.label');

describe('DesktopSettingsSection', () => {
  test('shows what the host reports and changes one setting at a time', async () => {
    const host = fakeHost({ openAtStartup: true, closeToTray: false, translucentWindow: true });
    const view = await mount(host);
    expect(isOn(view.toggle(STARTUP))).toBe(true);
    expect(isOn(view.toggle(TRAY))).toBe(false);
    expect(view.container.textContent).toContain(translate('en', 'general.closeToTray.off'));

    fireEvent.click(view.toggle(TRAY));
    await flushMacrotasks();
    expect(host.calls.at(-1)).toEqual({
      cmd: 'desktop_settings_set',
      args: { patch: { closeToTray: true } },
    });
    expect(isOn(view.toggle(TRAY))).toBe(true);
    expect(view.container.textContent).toContain(translate('en', 'general.closeToTray.on'));
  });

  test('a change that fails goes back and says so', async () => {
    const host = fakeHost({ openAtStartup: false, closeToTray: false, translucentWindow: true });
    const view = await mount(host);
    host.fail = true;
    fireEvent.click(view.toggle(STARTUP));
    await flushMacrotasks();
    expect(isOn(view.toggle(STARTUP))).toBe(false);
    expect(view.container.textContent).toContain(translate('en', 'general.desktop.saveFailed'));
  });

  test('stays locked when the host cannot be read, until a retry works', async () => {
    const host = fakeHost({ openAtStartup: true, closeToTray: true, translucentWindow: true });
    host.fail = true;
    const view = await mount(host);
    expect(view.container.textContent).toContain(translate('en', 'general.desktop.loadFailed'));
    host.fail = false;
    fireEvent.click(view.getByRole('button', { name: translate('en', 'appearance.retry') }));
    await flushMacrotasks();
    expect(view.container.textContent).not.toContain(translate('en', 'general.desktop.loadFailed'));
    expect(isOn(view.toggle(TRAY))).toBe(true);
  });
});

describe('createDesktopSettingsPort', () => {
  test('defaults translucentWindow to true when older host omits it', async () => {
    const port = createDesktopSettingsPort(async () => ({
      openAtStartup: false,
      closeToTray: true,
    }));
    const loaded = await port.load();
    expect(loaded).toEqual({
      openAtStartup: false,
      closeToTray: true,
      translucentWindow: true,
    });
  });
});

describe('syncTranslucentWindow', () => {
  test('ignores a stale boot load after a newer explicit toggle', async () => {
    const root = document.createElement('div');
    let resolveLoad!: (value: DesktopSettings) => void;
    const port = {
      load: () =>
        new Promise<DesktopSettings>((resolve) => {
          resolveLoad = resolve;
        }),
      update: async () => ({ openAtStartup: false, closeToTray: false, translucentWindow: false }),
    };

    syncTranslucentWindow(port, root);
    // Stays opaque until the host read resolves.
    expect(root.getAttribute('data-translucent-window')).toBeNull();

    applyTranslucentWindow(root, true);
    expect(root.getAttribute('data-translucent-window')).toBe('true');

    resolveLoad({ openAtStartup: false, closeToTray: false, translucentWindow: false });
    await flushMacrotasks();
    expect(root.getAttribute('data-translucent-window')).toBe('true');
  });

  test('fails closed to opaque when the boot load rejects', async () => {
    const root = document.createElement('div');
    root.setAttribute('data-translucent-window', 'true');
    const port = {
      load: () => Promise.reject(new Error('host unavailable')),
      update: async () => ({ openAtStartup: false, closeToTray: false, translucentWindow: false }),
    };

    syncTranslucentWindow(port, root);
    expect(root.getAttribute('data-translucent-window')).toBeNull();

    await flushMacrotasks();
    expect(root.getAttribute('data-translucent-window')).toBeNull();
  });
});

describe('TranslucentWindowRow', () => {
  test('mirrors the setting onto the theme root and reverts on save failure', async () => {
    const root = document.createElement('div');
    const host = fakeHost({ openAtStartup: false, closeToTray: false, translucentWindow: true });
    const port = createDesktopSettingsPort(host.invoke);
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <TranslucentWindowRow port={port} themeRoot={root} />
      </PrimitiveI18nProvider>
    ));
    await flushMacrotasks();
    const toggle = view.getByRole('switch', { name: TRANSLUCENT }) as HTMLInputElement;
    expect(isOn(toggle)).toBe(true);
    expect(root.getAttribute('data-translucent-window')).toBe('true');

    fireEvent.click(toggle);
    await flushMacrotasks();
    expect(host.calls.at(-1)).toEqual({
      cmd: 'desktop_settings_set',
      args: { patch: { translucentWindow: false } },
    });
    expect(isOn(toggle)).toBe(false);
    expect(root.getAttribute('data-translucent-window')).toBeNull();

    host.fail = true;
    fireEvent.click(toggle);
    await flushMacrotasks();
    expect(isOn(toggle)).toBe(false);
    expect(root.getAttribute('data-translucent-window')).toBeNull();
    expect(view.container.textContent).toContain(translate('en', 'general.desktop.saveFailed'));
  });

  test('shows load failure and recovers on retry', async () => {
    const root = document.createElement('div');
    const host = fakeHost({ openAtStartup: false, closeToTray: false, translucentWindow: false });
    host.fail = true;
    const port = createDesktopSettingsPort(host.invoke);
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <TranslucentWindowRow port={port} themeRoot={root} />
      </PrimitiveI18nProvider>
    ));
    await flushMacrotasks();
    expect(view.container.textContent).toContain(translate('en', 'general.desktop.loadFailed'));

    host.fail = false;
    fireEvent.click(view.getByRole('button', { name: translate('en', 'appearance.retry') }));
    await flushMacrotasks();
    expect(view.container.textContent).not.toContain(translate('en', 'general.desktop.loadFailed'));
    const toggle = view.getByRole('switch', { name: TRANSLUCENT }) as HTMLInputElement;
    expect(isOn(toggle)).toBe(false);
    expect(root.getAttribute('data-translucent-window')).toBeNull();
  });
});
