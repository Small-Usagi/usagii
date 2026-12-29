/** Opens an http(s) URL via Tauri `openExternal` (ShellExecuteW on Windows), falling back to `window.open`. */
export async function openInBrowser(
  previewIpc: { readonly openExternal?: (url: string) => Promise<void> },
  url: string,
): Promise<boolean> {
  if (!/^https?:\/\//i.test(url)) return false;
  if (previewIpc.openExternal) {
    return previewIpc.openExternal(url).then(
      () => true,
      () => false,
    );
  }
  return window.open(url, '_blank', 'noopener,noreferrer') !== null;
}
