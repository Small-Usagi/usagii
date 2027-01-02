import type { DesktopSettingsPort } from './desktop-settings';

const ATTR = 'data-translucent-window';
const revisions = new WeakMap<HTMLElement, number>();

function setAttribute(root: HTMLElement, enabled: boolean): void {
  if (enabled) {
    root.setAttribute(ATTR, 'true');
  } else {
    root.removeAttribute(ATTR);
  }
}

/** Mirrors the host translucent-window setting onto the theme root element. */
export function applyTranslucentWindow(root: HTMLElement, enabled: boolean): void {
  revisions.set(root, (revisions.get(root) ?? 0) + 1);
  setAttribute(root, enabled);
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
  const startRevision = (revisions.get(root) ?? 0) + 1;
  revisions.set(root, startRevision);
  // Stay opaque until the host confirms translucency is enabled.
  setAttribute(root, false);
  void port.load().then(
    (settings) => {
      // Ignore stale boot reads if a newer toggle or sync already updated this root.
      if (revisions.get(root) !== startRevision) return;
      setAttribute(root, settings.translucentWindow);
    },
    () => {
      // Fail closed to opaque if the host read fails during boot.
      if (revisions.get(root) !== startRevision) return;
      setAttribute(root, false);
    },
  );
}
