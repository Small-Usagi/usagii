/** Where a floating surface opened from `originEl` mounts: its modal host or isolated root, else `body`. */
export function resolvePortalMount(
  explicitMount: Node | undefined,
  originEl: HTMLElement | undefined,
): Node | undefined {
  if (explicitMount) return explicitMount;
  if (typeof document === 'undefined') return undefined;
  if (originEl?.isConnected) {
    const modalHost = originEl.closest('[data-modal-host="true"]');
    if (modalHost) {
      return modalHost;
    }
    let cursor: HTMLElement | null = originEl;
    while (cursor?.parentElement && cursor.parentElement !== document.body) {
      cursor = cursor.parentElement;
    }
    if (cursor && cursor.parentElement === document.body && cursor.id !== 'root') {
      return cursor;
    }
  }
  return document.body;
}
