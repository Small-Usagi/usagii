import { describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import { NOTIFICATION_SETTINGS_DEFAULTS, type NotificationSettings } from '@usagii/shared';
import { createSignal } from 'solid-js';
import { PrimitiveI18nProvider } from '../src/components/primitives/shared';
import { createI18n } from '../src/i18n/catalog';
import { type AppSettings, AppSettingsContext } from '../src/lib/app-settings';
import { NotificationsPage } from '../src/pages/settings/NotificationsPage';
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
  const i18n = createI18n('en');
  const view = render(() => (
    <AppSettingsContext value={settings}>
      <PrimitiveI18nProvider i18n={i18n}>
        <NotificationsPage />
      </PrimitiveI18nProvider>
    </AppSettingsContext>
  ));
  return { view, saves };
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
    expect(page.view.container.textContent).toContain('Fix the login redirect');
    expect(page.view.container.textContent).toContain(
      'Done. The redirect works and all 14 tests pass.',
    );
    fireEvent.click(page.view.getByRole('button', { name: 'Close notification' }));
    await settle();
    expect(page.view.queryByRole('button', { name: 'Close notification' })).toBeNull();
  });
});
