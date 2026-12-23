import { describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import {
  BACKUP_SETTINGS_DEFAULTS,
  type BackupSettings,
  UPDATE_SETTINGS_DEFAULTS,
  type UpdateSettings,
} from '@usagii/shared';
import { createSignal } from 'solid-js';
import { PrimitiveI18nProvider } from '../src/components/primitives/shared';
import { createI18n } from '../src/i18n/catalog';
import { type AppRpc, AppRpcContext } from '../src/lib/app-rpc';
import { type AppSettings, AppSettingsContext } from '../src/lib/app-settings';
import { UpdatesPage } from '../src/pages/settings/UpdatesPage';
import { flushMacrotasks } from './helpers/timing';

const RELEASES = [
  { version: '0.2.0', date: '2026-12-22T00:00:00Z', added: ['Backups you can go back to.'] },
  { version: '0.1.0', date: '2026-12-04T00:00:00Z', improved: ['Long chats open faster.'] },
];

const settle = (): Promise<void> => flushMacrotasks(2);

function mount() {
  const [updates, setUpdates] = createSignal<UpdateSettings>(UPDATE_SETTINGS_DEFAULTS);
  const [backup, setBackup] = createSignal<BackupSettings>(BACKUP_SETTINGS_DEFAULTS);
  const calls: Array<{ readonly method: string; readonly params: Record<string, unknown> }> = [];
  const settingSaves: unknown[] = [];
  const listeners = new Map<string, Set<(data: unknown) => void>>();
  let backups = [
    {
      id: 'b1',
      createdAt: Date.UTC(2026, 11, 22, 10, 30),
      reason: 'manual' as const,
      byteLength: 48 * 1024 * 1024,
    },
  ];
  let restored = true;
  const rpc = {
    call: async (method: string, params: Record<string, unknown> = {}) => {
      calls.push({ method, params });
      if (method === 'updates.info') return { version: '0.1.0', releases: RELEASES };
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
          <UpdatesPage
            pickDirectory={async () => null}
            pickFile={async () => 'D:\\old.sqlite'}
            locale="en"
            onSettingsReset={() => calls.push({ method: 'window reload', params: {} })}
          />
        </PrimitiveI18nProvider>
      </AppSettingsContext>
    </AppRpcContext>
  ));
  return { view, calls, settingSaves, emit };
}

describe('UpdatesPage', () => {
  test('checks for an update, opens the download and switches install mode', async () => {
    const page = mount();
    await settle();
    expect(page.view.container.textContent).toContain('Usagii 0.1.0');
    expect(page.view.container.textContent).toContain('Your version');
    expect(page.view.container.textContent).toContain('Not checked yet.');
    expect(page.view.container.textContent).toContain('December 4, 2026');
    fireEvent.click(page.view.getByRole('button', { name: 'Check for updates' }));
    await settle();
    expect(page.calls.some((call) => call.method === 'updates.check')).toBe(true);
    page.emit('updates.checked', {
      checkId: 'check-1',
      status: 'available',
      version: '0.2.0',
      url: 'https://example.com/release',
    });
    await settle();
    expect(page.view.container.textContent).toContain('Version 0.2.0 is available.');
    fireEvent.click(page.view.getByRole('button', { name: 'Download' }));
    await settle();
    expect(page.calls.find((call) => call.method === 'updates.open')?.params).toEqual({
      url: 'https://example.com/release',
    });
    fireEvent.click(page.view.getByRole('button', { name: 'Automatically' }));
    await settle();
    expect(page.settingSaves).toContainEqual({ key: 'updates', patch: { automatic: true } });
  });

  test('makes, restores and resets with backups, and runs troubleshooting checks', async () => {
    const page = mount();
    await settle();
    expect(page.view.container.textContent).toContain('Made by you, 48.0 MB');
    fireEvent.click(page.view.getByRole('button', { name: 'Back up' }));
    await settle();
    expect(page.calls.some((call) => call.method === 'backups.create')).toBe(true);
    expect(page.calls.filter((call) => call.method === 'backups.list').length).toBeGreaterThan(1);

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
    fireEvent.click(page.view.getByRole('button', { name: 'Choose file' }));
    await settle();
    expect(text()).toContain('D:\\old.sqlite');
    expect(text()).toContain('stops 2 agents');
    fireEvent.click(page.view.getByRole('button', { name: 'Restore and restart' }));
    await settle();
    expect(text()).toContain('That backup is from a newer Usagii.');
    expect(page.view.getByRole('button', { name: 'Choose file' })).toBeTruthy();
  });
});
