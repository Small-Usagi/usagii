/** True on macOS (WebKit reports `MacIntel` / `Macintosh`), where shortcuts use Cmd and windows use traffic lights. */
export function isMacPlatform(): boolean {
  return typeof navigator !== 'undefined' && /mac/i.test(navigator.platform ?? '');
}

/** True when the OS primary shortcut modifier is held (`Meta` on macOS, `Ctrl` on Windows/Linux). */
export function isModKey(event: {
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
}): boolean {
  return isMacPlatform() ? Boolean(event.metaKey) : Boolean(event.ctrlKey);
}
