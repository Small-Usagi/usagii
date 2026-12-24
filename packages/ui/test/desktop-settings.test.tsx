import { describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import { PrimitiveI18nProvider } from '../src/components/primitives/shared';
import { createI18n, translate } from '../src/i18n/catalog';
import { createDesktopSettingsPort, type DesktopSettings } from '../src/lib/desktop-settings';
import { DesktopSettingsSection } from '../src/pages/DesktopSettingsSection';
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

describe('DesktopSettingsSection', () => {
  test('shows what the host reports and changes one setting at a time', async () => {
    const host = fakeHost({ openAtStartup: true, closeToTray: false });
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
    const host = fakeHost({ openAtStartup: false, closeToTray: false });
    const view = await mount(host);
    host.fail = true;
    fireEvent.click(view.toggle(STARTUP));
    await flushMacrotasks();
    expect(isOn(view.toggle(STARTUP))).toBe(false);
    expect(view.container.textContent).toContain(translate('en', 'general.desktop.saveFailed'));
  });

  test('stays locked when the host cannot be read, until a retry works', async () => {
    const host = fakeHost({ openAtStartup: true, closeToTray: true });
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
