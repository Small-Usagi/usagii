import type { DesktopSettingsPort } from './desktop-settings';

const ATTR = 'data-translucent-window';

/** Mirrors the host translucent-window setting onto the theme root element. */
export function applyTranslucentWindow(root: HTMLElement, enabled: boolean): void {
  if (enabled) {
    root.setAttribute(ATTR, 'true');
  } else {
    root.removeAttribute(ATTR);
  }
}

/** Loads the initial backdrop preference from the desktop host and keeps the root attribute in sync. */
export function syncTranslucentWindow(
  port: DesktopSettingsPort | undefined,
  root: HTMLElement,
): void {
  if (!port) {
    applyTranslucentWindow(root, false);
    return;
  }
  applyTranslucentWindow(root, true);
  void port.load().then(
    (settings) => applyTranslucentWindow(root, settings.translucentWindow),
    () => {
      // Keep the default backdrop attribute if the host read fails during boot.
    },
  );
}
