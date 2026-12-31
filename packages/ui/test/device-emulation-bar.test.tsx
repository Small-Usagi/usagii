import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, within } from '@solidjs/testing-library';
import {
  BROWSER_DEVICE_PRESETS,
  DEFAULT_BAR_DEVICES,
  type DeviceDescriptor,
  FOLDABLE_DEVICES,
  RESPONSIVE_DEVICE,
} from '@usagii/shared';
import { DeviceEmulationBar } from '../src/features/browser/DeviceEmulationBar';
import { createI18n } from '../src/i18n/catalog';
import { type AppSettings, AppSettingsContext } from '../src/lib/app-settings';
import { createDeviceControl } from '../src/lib/preview-session';
import { createSyncedSignal } from '../src/lib/sync-signal';
import { PrimitiveI18nProvider } from '../src/primitives/shared';

afterEach(cleanup);

function mount(barDevices: readonly string[] = DEFAULT_BAR_DEVICES) {
  const [device, setDevice] = createSyncedSignal<DeviceDescriptor>(RESPONSIVE_DEVICE);
  const [value, setValue] = createSyncedSignal({ barDevices });
  const settings = {
    setting: () => ({
      value,
      ready: () => true,
      save: async (patch: { barDevices: readonly string[] }) => {
        setValue(patch);
        return true;
      },
    }),
  } as unknown as AppSettings;
  const view = render(() => (
    <AppSettingsContext value={settings}>
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <DeviceEmulationBar
          id="bar"
          control={createDeviceControl(device, setDevice)}
          fitScale={1}
          disabled={false}
          scheme="system"
          schemeDisabled={false}
          onSchemeChange={() => undefined}
        />
      </PrimitiveI18nProvider>
    </AppSettingsContext>
  ));
  const button = (name: string) => view.getByRole('button', { name });
  /** Names of the devices a group shows in the bar. */
  const inBar = (group: string): (string | null)[] =>
    [...(button(group).parentElement?.querySelectorAll('.ura-choice-bar-option') ?? [])].map((el) =>
      el.getAttribute('aria-label'),
    );
  const openList = () => {
    fireEvent.click(button('All devices'));
    return within(view.container.querySelector<HTMLElement>('.ura-choice-bar-list') as HTMLElement);
  };
  return { view, device, setDevice, value, button, inBar, openList };
}

describe('DeviceEmulationBar', () => {
  test('a group opens on its first starred device, then on the last one chosen there', () => {
    const bar = mount();
    fireEvent.click(bar.button('Phones'));
    expect(bar.device().presetId).toBe('iphone-duo');
    fireEvent.click(bar.button('iPhone SE'));
    fireEvent.click(bar.button('Tablets'));
    expect(bar.device().presetId).toBe('ipad-mini');
    expect(bar.button('Phones').getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(bar.button('Phones'));
    expect(bar.device().presetId).toBe('iphone-se');
    fireEvent.click(bar.button('Fit'));
    expect(bar.device().presetId).toBe('responsive');
  });

  test('clicking the open group keeps a rotated device as it is', () => {
    const bar = mount();
    fireEvent.click(bar.button('Phones'));
    fireEvent.click(bar.button('Rotate orientation'));
    fireEvent.click(bar.button('Phones'));
    expect(bar.device()).toMatchObject({ viewportWidth: 678, viewportHeight: 466 });
  });

  test('a foldable is one entry with a button that switches its screens', () => {
    const bar = mount();
    expect(bar.view.queryByRole('button', { name: 'Unfold' })).toBeNull();
    fireEvent.click(bar.button('Phones'));
    fireEvent.click(bar.button('Unfold'));
    expect(bar.device()).toMatchObject({
      presetId: 'iphone-duo-unfolded',
      viewportWidth: 951,
      viewportHeight: 669,
      orientation: 'landscape',
    });
    expect(bar.button('iPhone Duo').getAttribute('aria-pressed')).toBe('true');
    expect(bar.button('Unfold').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(bar.button('Unfold'));
    expect(bar.device().presetId).toBe('iphone-duo');
    expect(bar.openList().queryByRole('button', { name: /unfolded/i })).toBeNull();
  });

  test('the full list picks any device, closes and shows it in the bar', () => {
    const bar = mount();
    expect(bar.inBar('Phones')).not.toContain('iPhone 14 Pro Max');
    const list = bar.openList();
    fireEvent.click(list.getByRole('button', { name: 'iPhone 14 Pro Max' }));
    expect(bar.device().presetId).toBe('iphone-14-pro-max');
    expect(bar.button('All devices').getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement === bar.button('All devices')).toBe(true);
    expect(bar.inBar('Phones')).toEqual([
      'iPhone Duo',
      'iPhone SE',
      'iPhone 14',
      'iPhone 14 Pro Max',
    ]);
  });

  test('stars are saved, and the bar shows at most four per group', () => {
    const bar = mount();
    const list = bar.openList();
    fireEvent.click(list.getByRole('button', { name: 'Keep iPhone 14 Pro Max in the bar' }));
    expect(bar.value().barDevices).toContain('iphone-14-pro-max');
    expect(bar.inBar('Phones')).toHaveLength(4);
    fireEvent.click(list.getByRole('button', { name: 'Keep iPhone SE in the bar' }));
    expect(bar.value().barDevices).not.toContain('iphone-se');
    expect(bar.inBar('Phones')).toEqual([
      'iPhone Duo',
      'iPhone 14',
      'iPhone 14 Pro Max',
      'Pixel 7',
    ]);
  });

  test('a group without stars still opens, and a saved device that is gone is ignored', () => {
    const bar = mount(['no-such-device']);
    expect(bar.inBar('Tablets')).toEqual([]);
    fireEvent.click(bar.button('Tablets'));
    expect(bar.device().presetId).toBe('ipad-mini');
    expect(bar.inBar('Tablets')).toEqual(['iPad mini']);
  });

  test('every default and foldable names a real preset', () => {
    const known = new Set(BROWSER_DEVICE_PRESETS.map(({ presetId }) => presetId));
    const named = [
      ...DEFAULT_BAR_DEVICES,
      ...FOLDABLE_DEVICES.flatMap(({ folded, unfolded }) => [folded, unfolded]),
    ];
    expect(named.filter((id) => !known.has(id))).toEqual([]);
  });
});
