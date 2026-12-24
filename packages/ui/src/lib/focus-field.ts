/**
 * `ref` for a text field that appears in place (rename): takes the keyboard with its text selected.
 * The `autofocus` attribute only works while a page loads. Waits one frame, so the menu that opened
 * the field is gone first.
 */
export function focusField(field: HTMLInputElement): void {
  requestAnimationFrame(() => {
    if (!field.isConnected) return;
    field.focus();
    field.select();
  });
}
