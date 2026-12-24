import { BROWSER_DEVICE_PRESETS, type DeviceState, RESPONSIVE_DEVICE_ID } from '@usagii/shared';

/** The device a new browser tab starts with: the chosen preset, or `null` for fitting the pane. */
export function defaultBrowserDevice(screenSize: string): DeviceState | null {
  if (screenSize === RESPONSIVE_DEVICE_ID) return null;
  const preset = BROWSER_DEVICE_PRESETS.find((entry) => entry.presetId === screenSize);
  return preset ? { ...preset } : null;
}
