import { render } from '@solidjs/web';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Loading, lazy } from 'solid-js';
// Allo (SIL OFL 1.1): the default interface font, as the full variable font (opsz, wght, ROND).
import 'allo-font/allo.css';
import '@fontsource/inter/300.css';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import '@fontsource/jetbrains-mono/600.css';
import { AppShell } from './AppShell';
import { loadCatalog } from './i18n/catalog';
import { startLocale } from './i18n/saved-locale';
import { createAppCloseBridge } from './lib/app-close';
import { createAppRpc } from './lib/app-rpc';
import { createDesktopSettingsPort } from './lib/desktop-settings';
import { createTauriDetachedWindowPort } from './lib/detached-pane';
import { createEngineIpc } from './lib/engine-ipc';
import { createDirectoryPicker, createFilePicker, createTauriFileDrags } from './lib/file-picker';
import { migrateLegacyLocalStorageKeys } from './lib/legacy-storage-migration';
import { createTauriPreviewIpc } from './lib/preview-ipc';
import { openProfileStorage, storageProfile } from './lib/profile-storage';
import { createStoragePendingDeleteStore } from './lib/undoable-thread-delete';
import { installSpringTokens } from './primitives/motion/springs';
import './styles/index.css';

const rootEl = document.getElementById('root');
if (rootEl === null) {
  throw new Error('missing #root element');
}
const root: HTMLElement = rootEl;

try {
  migrateLegacyLocalStorageKeys(localStorage);
  const cachedMode = localStorage.getItem('usagii.theme.mode.v1');
  if (cachedMode === 'light' || cachedMode === 'dark' || cachedMode === 'hc') {
    document.documentElement.setAttribute('data-mode', cachedMode);
  }
} catch {
  // Ignore unavailable storage during bootstrap.
}

// One spring model for CSS and motion/mini: publish --ura-spring-* easings before first paint.
installSpringTokens(document.documentElement);

const inTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

const isComponentKitFixture =
  import.meta.env.DEV &&
  typeof window !== 'undefined' &&
  (new URLSearchParams(window.location.search).get('dev') === 'kit' ||
    window.location.href.startsWith('usagii://fixture/component-kit') ||
    window.location.pathname === '/fixture/component-kit');

/** Panes in windows of their own; this page draws them, so windows left from an earlier load are closed first. */
const detachedWindows = inTauri
  ? createTauriDetachedWindowPort({
      invoke: (cmd, args) => invoke(cmd, args),
      listen: (event, handler) => listen<unknown>(event, (e) => handler(e.payload)),
      nativeWindow: async (label) =>
        (await import('@tauri-apps/api/window')).Window.getByLabel(label),
      openWindow: (url) => window.open(url),
    })
  : undefined;
if (inTauri) void invoke('pane_detach_close').catch(() => undefined);

/** The UI side of the close handshake: registered work (pending deletes) finishes, then Rust is told. */
const appClose = createAppCloseBridge({
  listen: inTauri ? (event, handler) => listen(event, () => handler()) : undefined,
  ack: inTauri ? () => invoke('app_close_flush_ack') : undefined,
  target: window,
});

/** Unconfirmed session deletes, kept across launches; storage that can't be reached only loses that. */
const pendingDeleteStore = (() => {
  try {
    return createStoragePendingDeleteStore(localStorage);
  } catch {
    return undefined;
  }
})();

const LazyComponentKitShowcase = isComponentKitFixture
  ? lazy(() =>
      import('./dev/ComponentKitShowcase').then((mod) => ({
        default: mod.ComponentKitShowcase,
      })),
    )
  : undefined;

/**
 * Solid's `render()` appends after existing children, so the static boot shell inlined in
 * `index.html` must be removed first; doing it right before the synchronous mount keeps it on
 * screen until the real shell paints in the same frame.
 */
function clearBootShell(): void {
  root.replaceChildren();
}

/**
 * Gives the window the open profile's stored state before the app reads it. Only someone with more than one profile
 * waits for the engine here; a switch reloads the window when the engine is already up.
 */
async function openStoredProfile(): Promise<void> {
  if (!inTauri) return;
  try {
    const wait = storageProfile(localStorage) !== undefined;
    const profileId = await invoke<string | null>('open_profile_id', { wait });
    if (profileId) openProfileStorage(localStorage, profileId);
  } catch (error) {
    console.warn("the profile's window state could not be opened", error);
  }
}

async function bootstrap(): Promise<() => void> {
  await openStoredProfile();
  const locale = startLocale();
  await loadCatalog(locale);
  clearBootShell();
  return render(
    () =>
      LazyComponentKitShowcase ? (
        <Loading fallback={null}>
          <LazyComponentKitShowcase />
        </Loading>
      ) : (
        <AppShell
          ipc={createEngineIpc(
            (cmd, args) => invoke(cmd, args),
            inTauri
              ? (event, handler) => listen<unknown>(event, (e) => handler(e.payload))
              : undefined,
          )}
          ahpPort={
            inTauri
              ? {
                  invoke: (cmd, args) => invoke(cmd, args),
                  listen: (event, handler) => listen<unknown>(event, (e) => handler(e.payload)),
                }
              : undefined
          }
          previewIpc={createTauriPreviewIpc((cmd, args) => invoke(cmd, args))}
          detachedWindows={detachedWindows}
          appRpc={createAppRpc(
            (cmd, args) => invoke(cmd, args),
            inTauri
              ? (event, handler) => listen<unknown>(event, (e) => handler(e.payload))
              : undefined,
          )}
          appClose={appClose}
          desktopSettings={
            inTauri ? createDesktopSettingsPort((cmd, args) => invoke(cmd, args)) : undefined
          }
          pendingDeleteStore={pendingDeleteStore}
          pickFile={createFilePicker(
            undefined,
            inTauri ? (cmd, args) => invoke(cmd, args) : undefined,
            inTauri
              ? createTauriFileDrags((event, handler) =>
                  listen<unknown>(event, (e) => handler(e.payload), {
                    target: { kind: 'WebviewWindow', label: 'main' },
                  }),
                )
              : undefined,
          )}
          pickDirectory={createDirectoryPicker()}
          mediaPort={window}
          themeRoot={document.documentElement}
          locale={locale}
        />
      ),
    root,
  );
}

let dispose: (() => void) | undefined;
void bootstrap().then((fn) => {
  dispose = fn;
});

if (inTauri) {
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      // The shell reveals the window only once the engine is attached too ("no engine = no shell").
      void invoke('shell_ready').catch(() => undefined);
    });
  });
}

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    dispose?.();
    appClose.dispose();
  });
}
