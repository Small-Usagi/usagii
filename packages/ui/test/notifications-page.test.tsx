import { describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import { NOTIFICATION_SETTINGS_DEFAULTS, type NotificationSettings } from '@usagii/shared';
import { createSignal } from 'solid-js';
import { createI18n } from '../src/i18n/catalog';
import { type AppRpc, AppRpcContext } from '../src/lib/app-rpc';
import { type AppSettings, AppSettingsContext } from '../src/lib/app-settings';
import { NotificationsPage } from '../src/pages/settings/NotificationsPage';
import { PrimitiveI18nProvider } from '../src/primitives/shared';
import { flushMacrotasks } from './helpers/timing';

const settle = (): Promise<void> => flushMacrotasks(2);

function mount() {
  const [value, setValue] = createSignal<NotificationSettings>(NOTIFICATION_SETTINGS_DEFAULTS);
  const saves: unknown[] = [];
  const settings = {
    setting: () => ({
      value: () => value(),
      own: () => ({}),
      ready: () => true,
      error: () => null,
      save: async (patch: Partial<NotificationSettings>) => {
        saves.push(patch);
        setValue((current) => ({ ...current, ...patch }));
        return true;
      },
      reset: async () => {
        setValue(NOTIFICATION_SETTINGS_DEFAULTS);
        return true;
      },
    }),
  } as unknown as AppSettings;
  const calls: unknown[] = [];
  const rpc = {
    call: async (method: string, params: unknown) => {
      calls.push([method, params]);
      return { shown: 'system' };
    },
  } as unknown as AppRpc;
  const i18n = createI18n('en');
  const view = render(() => (
    <AppRpcContext value={rpc}>
      <AppSettingsContext value={settings}>
        <PrimitiveI18nProvider i18n={i18n}>
          <NotificationsPage />
        </PrimitiveI18nProvider>
      </AppSettingsContext>
    </AppRpcContext>
  ));
  return { view, saves, calls };
}

describe('NotificationsPage', () => {
  test('changes when notifications show and what they say', async () => {
    const page = mount();
    await settle();
    expect(page.view.container.textContent).toContain("Only when you aren't looking at the chat.");
    fireEvent.click(page.view.getByRole('button', { name: 'Never' }));
    await settle();
    expect(page.saves).toEqual([{ when: 'never' }]);
    expect(page.view.container.textContent).toContain(
      'Nothing pops up. Sounds and the taskbar still work.',
    );
    expect(
      (page.view.getByRole('button', { name: 'Send test' }) as HTMLButtonElement).disabled,
    ).toBe(true);

    fireEvent.click(page.view.getByRole('button', { name: 'Always' }));
    await settle();
    fireEvent.click(page.view.getByRole('combobox', { name: 'Notification text' }));
    await settle();
    fireEvent.click(page.view.getByRole('option', { name: 'Project only' }));
    await settle();
    expect(page.saves).toContainEqual({ content: 'project' });
    expect(page.view.container.textContent).toContain(
      'What happened and where. Good when others see your screen.',
    );
  });

  test('toggles taskbar and event switches, plays a test, and resets', async () => {
    const page = mount();
    await settle();
    fireEvent.click(page.view.getByRole('switch', { name: 'Unread count' }));
    await settle();
    expect(page.saves).toEqual([{ badge: false }]);
    fireEvent.click(page.view.getByRole('switch', { name: 'A plan runs low' }));
    await settle();
    expect(page.saves[1]).toEqual({
      events: { ...NOTIFICATION_SETTINGS_DEFAULTS.events, limits: true },
    });

    fireEvent.click(page.view.getByRole('button', { name: 'Send test' }));
    await settle();
    expect(page.calls).toEqual([
      [
        'notifications.test',
        {
          title: 'Fix the login redirect',
          body: 'Done. The redirect works and all 14 tests pass.',
        },
      ],
    ]);
    fireEvent.click(page.view.getByRole('switch', { name: 'System notifications' }));
    await settle();
    expect(page.saves[2]).toEqual({ system: false });
    expect(page.view.container.textContent).toContain('Only inside Usagii.');
  });

  test('a choice about a notification shows on its own line, only while that one is on', async () => {
    const page = mount();
    await settle();
    const lowAt = { name: 'Notify when this much is left' };
    expect(page.view.queryByRole('combobox', lowAt)).toBeNull();
    fireEvent.click(page.view.getByRole('switch', { name: 'A plan runs low' }));
    await settle();
    const choice = page.view.getByRole('combobox', lowAt);
    const row = page.view.getByRole('switch', { name: 'A plan runs low' }).closest('.ura-prop-row');
    expect(row?.contains(choice)).toBe(false);

    const shortest = { name: 'Shortest reply to notify about' };
    expect(page.view.getByRole('combobox', shortest)).toBeTruthy();
    fireEvent.click(page.view.getByRole('switch', { name: 'Agent is done' }));
    await settle();
    expect(page.view.queryByRole('combobox', shortest)).toBeNull();
  });

  test('the volume number sits beside the slider, not above it', async () => {
    const page = mount();
    await settle();
    const slider = page.view.getByRole('slider', { name: 'Volume' });
    expect(slider.nextElementSibling?.textContent).toBe(
      `${NOTIFICATION_SETTINGS_DEFAULTS.volume}%`,
    );
    expect(slider.previousElementSibling).toBeNull();
  });
});
