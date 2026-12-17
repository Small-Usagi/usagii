/** True on macOS (WebKit reports `MacIntel` / `Macintosh`), where shortcuts use Cmd and windows use traffic lights. */
export function isMacPlatform(): boolean {
  return typeof navigator !== 'undefined' && /mac/i.test(navigator.platform ?? '');
}
