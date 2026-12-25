import { describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import {
  BACKUP_SETTINGS_DEFAULTS,
  type BackupSettings,
  UPDATE_SETTINGS_DEFAULTS,
  type UpdateCheck,
  type UpdateSettings,
  type UpdateState,
} from '@usagii/shared';
import { createSignal } from 'solid-js';
import { PrimitiveI18nProvider } from '../src/components/primitives/shared';
import { UpdateTitlebarButton } from '../src/features/updates/UpdateTitlebarButton';
import { createI18n } from '../src/i18n/catalog';
import { type AppRpc, AppRpcContext } from '../src/lib/app-rpc';
import { type AppSettings, AppSettingsContext } from '../src/lib/app-settings';
import { AboutPage } from '../src/pages/settings/AboutPage';
import { UpdatesPage } from '../src/pages/settings/UpdatesPage';
import { litMoonPath } from '../src/primitives';
import { flushMacrotasks } from './helpers/timing';

const RELEASES = [
  {
    version: '0.2.0',
    date: '2026-12-22T00:00:00Z',
    added: [{ title: 'Backups', text: 'Go back to any day.' }, { text: 'A quieter window.' }],
  },
  {
    version: '0.1.0',
    date: '2026-12-04T00:00:00Z',
    improved: [{ text: 'Long chats open faster.' }],
  },
];

const settle = (): Promise<void> => flushMacrotasks(2);

function mount(
  options: {
    page?: 'updates' | 'about' | 'titlebar';
    canInstall?: boolean;
    updatedFrom?: string;
  } = {},
) {
  const info: { last?: UpdateCheck; state: UpdateState } = { state: { phase: 'none', working: 0 } };
  const [updates, setUpdates] = createSignal<UpdateSettings>(UPDATE_SETTINGS_DEFAULTS);
  const [backup, setBackup] = createSignal<BackupSettings>(BACKUP_SETTINGS_DEFAULTS);
  const calls: Array<{ readonly method: string; readonly params: Record<string, unknown> }> = [];
  const settingSaves: unknown[] = [];
  const listeners = new Map<string, Set<(data: unknown) => void>>();
  let backups = [
    {
      id: 'b1',
      createdAt: Date.now() - 24 * 3_600_000,
      reason: 'manual' as const,
      byteLength: 48 * 1024 * 1024,
    },
  ];
  let restored = true;
  const rpc = {
    call: async (method: string, params: Record<string, unknown> = {}) => {
      calls.push({ method, params });
      if (method === 'updates.info')
        return {
          version: options.updatedFrom ? '0.2.0' : '0.1.0',
          releases: RELEASES,
          canInstall: options.canInstall ?? true,
          updatedFrom: options.updatedFrom,
          ...info,
        };
      if (method === 'updates.about')
        return {
          version: '0.1.0',
          os: 'Windows 11 Pro',
          osBuild: '10.0.26300',
          webview: '144.0.1.2',
          channel: 'beta',
        };
      if (/^updates\.(download|cancel|install)$/.test(method)) return {};
      if (method === 'updates.check') return { checkId: 'check-1' };
      if (method === 'updates.open') return {};
      if (method === 'backups.list')
        return {
          folder: 'C:\\Users\\you\\Documents\\Usagii backups',
          backups,
          working: 2,
          restored,
        };
      if (method === 'backups.dismissRestored') {
        restored = false;
        return {};
      }
      if (method === 'backups.openLogs') return {};
      if (method === 'backups.restoreFile')
        throw Object.assign(new Error('backup_too_new'), { code: 'backup_too_new' });
      if (method === 'backups.create') {
        const entry = {
          id: 'b2',
          createdAt: Date.now(),
          reason: 'manual' as const,
          byteLength: 12_000_000,
        };
        backups = [entry, ...backups];
        return { backup: entry };
      }
      if (method === 'backups.restore') return { restarting: false };
      if (method === 'backups.delete') {
        backups = backups.filter((entry) => entry.id !== params.id);
        return {};
      }
      if (method === 'backups.openFolder') return {};
      if (method === 'backups.resetSettings') return { backupId: 'b3' };
      if (method === 'backups.saveReport') return { saved: true, fileName: 'report.json' };
      if (method === 'backups.speedTest') return { ms: 4, ok: true };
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
  const emit = (topic: string, data: unknown): void => {
    if (topic === 'updates.checked') info.last = data as UpdateCheck;
    if (topic === 'updates.state') info.state = data as UpdateState;
    if (topic === 'settings.changed') info.last = undefined;
    for (const listener of listeners.get(topic) ?? []) listener(data);
  };
  const makeSetting = <T extends object>(
    key: string,
    read: () => T,
    write: (next: (current: T) => T) => void,
  ) => ({
    value: () => read(),
    own: () => ({}),
    ready: () => true,
    error: () => null,
    save: async (patch: Partial<T>) => {
      settingSaves.push({ key, patch });
      write((current) => ({ ...current, ...patch }));
      return true;
    },
    reset: async () => true,
  });
  const settings = {
    setting: (key: string) =>
      key === 'updates'
        ? makeSetting('updates', updates, (next) => setUpdates(next(updates())))
        : makeSetting('backup', backup, (next) => setBackup(next(backup()))),
  } as unknown as AppSettings;
  const i18n = createI18n('en');
  const view = render(() => (
    <AppRpcContext value={rpc}>
      <AppSettingsContext value={settings}>
        <PrimitiveI18nProvider i18n={i18n}>
          {options.page === 'titlebar' ? (
            <UpdateTitlebarButton
              onOpen={() => calls.push({ method: 'go to updates', params: {} })}
            />
          ) : options.page === 'about' ? (
            <AboutPage onOpenUpdates={() => calls.push({ method: 'go to updates', params: {} })} />
          ) : (
            <UpdatesPage
              pickDirectory={async () => null}
              pickFile={async () => 'D:\\old.sqlite'}
              locale="en"
              onSettingsReset={() => calls.push({ method: 'window reload', params: {} })}
            />
          )}
        </PrimitiveI18nProvider>
      </AppSettingsContext>
    </AppRpcContext>
  ));
  return { view, calls, settingSaves, emit };
}

describe('UpdatesPage', () => {
  const FOUND: UpdateCheck = {
    status: 'available',
    version: '0.2.0',
    url: 'https://example.com/release',
    checkedAt: Date.UTC(2026, 11, 24),
  };

  test('finds, downloads and installs an update, one step at a time', async () => {
    const page = mount();
    await settle();
    const text = () => page.view.container.textContent ?? '';
    const click = async (name: string): Promise<void> => {
      fireEvent.click(page.view.getByRole('button', { name }));
      await settle();
    };
    expect(text()).toContain('Usagii 0.1.0');
    expect(text()).toContain('Not checked yet.');
    expect(text()).toContain('Your version');
    expect(text()).toContain('Dec 4, 2026');
    await click('Check for updates');
    expect(page.calls.some((call) => call.method === 'updates.check')).toBe(true);
    page.emit('updates.checked', { checkId: 'check-1', ...FOUND });
    await settle();
    expect(text()).toContain('Version 0.2.0 is here');
    expect(text()).toMatch(/Released Dec 2[123], 2026\. You have 0\.1\.0\./);
    // The card shows the new version's notes, so the log below starts with the installed one.
    expect(text().split('Go back to any day.')).toHaveLength(2);
    const [titled, plain] = page.view.container.querySelectorAll('.ura-set-stage-notes ul');
    expect(titled?.querySelector('strong')?.textContent).toBe('Backups');
    expect(plain?.textContent).toBe('A quieter window.');

    await click('Download');
    expect(page.calls.at(-1)?.method).toBe('updates.download');
    const running: UpdateState = { phase: 'downloading', version: '0.2.0', working: 0 };
    page.emit('updates.state', { ...running, received: 12 * 1024 * 1024, total: 48 * 1024 * 1024 });
    await settle();
    expect(text()).toContain('25% of 48.0 MB. You can keep working.');
    expect(page.view.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('27');
    await click('Cancel');
    expect(page.calls.at(-1)?.method).toBe('updates.cancel');

    page.emit('updates.state', { phase: 'ready', version: '0.2.0', working: 2 });
    await settle();
    expect(text()).toContain('2 agents are still working');
    await click('Restart when done');
    expect(page.calls.at(-1)?.params).toEqual({ when: 'idle', stopAgents: false });
    await click('Restart now');
    expect(page.calls.at(-1)?.params).toEqual({ when: 'now', stopAgents: true });
    page.emit('updates.state', { phase: 'ready', version: '0.2.0', working: 0 });
    await settle();
    await click('Restart and update');
    expect(page.calls.at(-1)?.params).toEqual({ when: 'now', stopAgents: false });
    page.emit('updates.state', { phase: 'refused', version: '0.2.0', working: 0 });
    await settle();
    expect(text()).toContain('This download was not safe to install');
    expect(page.view.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  test('a copy that cannot update itself opens the download page', async () => {
    const page = mount({ canInstall: false });
    await settle();
    page.emit('updates.checked', { checkId: 'daily', ...FOUND });
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Download' }));
    await settle();
    expect(page.calls.at(-1)).toEqual({ method: 'updates.open', params: { url: FOUND.url } });
  });

  test('another channel takes back the update that was found', async () => {
    const page = mount();
    await settle();
    page.emit('updates.checked', { checkId: 'check-1', ...FOUND });
    await settle();
    expect(page.view.queryByRole('button', { name: 'Download' })).not.toBeNull();
    page.emit('settings.changed', { key: 'updates', value: { channel: 'stable' }, projects: {} });
    await settle();
    expect(page.view.queryByRole('button', { name: 'Download' })).toBeNull();
    expect(page.view.queryByRole('button', { name: 'Check for updates' })).not.toBeNull();
  });

  test('welcomes after an update, and saves how updates work', async () => {
    const page = mount({ updatedFrom: '0.1.0' });
    await settle();
    expect(page.view.container.textContent).toContain('Welcome to 0.2.0');
    expect(page.view.container.textContent).toContain('Updated from 0.1.0.');
    const [look, install] = page.view.getAllByRole('button', { name: 'Automatically' });
    fireEvent.click(look as HTMLElement);
    fireEvent.click(install as HTMLElement);
    await settle();
    expect(page.settingSaves).toEqual([
      { key: 'updates', patch: { automatic: true } },
      { key: 'updates', patch: { install: 'auto', automatic: true } },
    ]);
    // Only looking when asked can't go with installing by itself.
    fireEvent.click(page.view.getByRole('button', { name: 'When I ask' }));
    await settle();
    expect(page.settingSaves.at(-1)).toEqual({
      key: 'updates',
      patch: { automatic: false, install: 'ask' },
    });
  });

  test('the title bar shows a found or ready update, and only leads to its page', async () => {
    const page = mount({ page: 'titlebar' });
    await settle();
    expect(page.view.queryByRole('button')).toBeNull();
    page.emit('updates.checked', { checkId: 'daily', ...FOUND });
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Version 0.2.0 is here' }));
    expect(page.calls.at(-1)).toEqual({ method: 'go to updates', params: {} });
    expect(page.calls.some(({ method }) => /download|install/.test(method))).toBe(false);
    page.emit('updates.state', { phase: 'downloading', version: '0.2.0', working: 0 });
    await settle();
    expect(page.view.queryByRole('button')).toBeNull();
    page.emit('updates.state', { phase: 'ready', version: '0.2.0', working: 1 });
    await settle();
    expect(
      page.view.queryByRole('button', { name: 'Version 0.2.0 is ready to install.' }),
    ).not.toBeNull();
  });

  test('About names the version and hands its details to a problem report', async () => {
    const page = mount({ page: 'about' });
    await settle();
    const text = () => page.view.container.textContent ?? '';
    expect(text()).toContain('Version 0.1.0');
    expect(text()).toContain('Windows 11 Pro');
    expect(text()).toContain('WebView2 144');
    expect(text()).toContain('Beta');
    page.emit('updates.checked', { checkId: 'daily', ...FOUND });
    await settle();
    expect(text()).toContain('Version 0.2.0 is available.');
    fireEvent.click(page.view.getByRole('button', { name: 'See the update' }));
    expect(page.calls.at(-1)?.method).toBe('go to updates');
    fireEvent.click(page.view.getByRole('button', { name: /Report a problem/ }));
    await settle();
    const url = new URL(String(page.calls.at(-1)?.params.url));
    expect(url.pathname).toBe('/Small-Usagi/usagii/issues/new');
    expect(url.searchParams.get('body')).toContain(
      'Usagii 0.1.0 (beta)\nWindows 11 Pro (10.0.26300)\nWebView2 144.0.1.2',
    );
  });

  test('the moon is dark at 0, a right-hand half at 50 % and full at 100 %', () => {
    expect(litMoonPath(0)).toBe('M0 0');
    expect(litMoonPath(0.5)).toContain('A0 158');
    expect(litMoonPath(0.25)).toContain('A79 158 0 0 0');
    expect(litMoonPath(1)).toContain('A158 158 0 0 1 243 357');
    expect(litMoonPath(7)).toBe(litMoonPath(1));
  });

  test('makes, restores and resets with backups, and runs troubleshooting checks', async () => {
    const page = mount();
    await settle();
    expect(page.view.container.textContent).toContain('Made by you, 48.0 MB');
    fireEvent.click(page.view.getByRole('button', { name: 'Back up now' }));
    await settle();
    expect(page.calls.some((call) => call.method === 'backups.create')).toBe(true);
    expect(page.calls.filter((call) => call.method === 'backups.list').length).toBeGreaterThan(1);

    expect(page.view.container.textContent).toContain('Backed up today at');
    const yesterday = new Date(Date.now() - 24 * 3_600_000);
    fireEvent.click(
      page.view.getByRole('button', {
        name: new Intl.DateTimeFormat('en', { dateStyle: 'long' }).format(yesterday),
      }),
    );
    await settle();
    const restoreButtons = page.view.getAllByRole('button', { name: /Restore the backup from/ });
    fireEvent.click(restoreButtons[restoreButtons.length - 1] as HTMLElement);
    await settle();
    fireEvent.click(page.view.getByRole('button', { name: 'Restore and restart' }));
    await settle();
    expect(page.calls.find((call) => call.method === 'backups.restore')?.params).toEqual({
      id: 'b1',
    });
    expect(page.view.container.textContent).toContain('Restart Usagii to finish restoring.');

    fireEvent.click(page.view.getByRole('button', { name: 'Save report' }));
    await settle();
    expect(page.view.container.textContent).toContain(
      'Saved to your Downloads folder. Nothing was sent.',
    );
    fireEvent.click(page.view.getByRole('button', { name: 'Run test' }));
    await settle();
    expect(page.view.container.textContent).toContain('Reading your data took 4 ms. All good.');
    fireEvent.click(page.view.getByRole('button', { name: 'Open folder' }));
    await settle();
    expect(page.calls.at(-1)?.method).toBe('backups.openLogs');
  });

  test('holding Reset all settings also reloads the settings the window holds', async () => {
    const page = mount();
    await settle();
    const hold = page.view.getByRole('button', { name: 'Hold to reset all settings' });
    fireEvent.pointerDown(hold, { button: 0 });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const methods = page.calls.map((call) => call.method);
    const reset = methods.indexOf('backups.resetSettings');
    expect(reset).toBeGreaterThan(-1);
    expect(methods.indexOf('window reload')).toBeGreaterThan(reset);
  });

  test('restores from a file, says what stops, and why a file is refused', async () => {
    const page = mount();
    await settle();
    const text = () => page.view.container.textContent ?? '';
    expect(text()).toContain('Backup restored');
    fireEvent.click(page.view.getByRole('button', { name: 'Close message' }));
    await settle();
    expect(text()).not.toContain('Backup restored');
    fireEvent.click(page.view.getByRole('button', { name: 'Restore from a file' }));
    await settle();
    expect(text()).toContain('D:\\old.sqlite');
    expect(text()).toContain('stops 2 agents');
    fireEvent.click(page.view.getByRole('button', { name: 'Restore and restart' }));
    await settle();
    expect(text()).toContain('That backup is from a newer Usagii.');
    expect(page.view.getByRole('button', { name: 'Restore from a file' })).toBeTruthy();
  });
});
