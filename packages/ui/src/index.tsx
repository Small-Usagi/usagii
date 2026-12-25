import { render } from '@solidjs/web';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Loading, lazy } from 'solid-js';
// Allo (SIL OFL 1.1): the default interface font, as the full variable font (opsz, wght, ROND).
import 'allo-font/allo.css';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import '@fontsource/jetbrains-mono/600.css';
import { AppShell } from './AppShell';
import { DetachedPaneShell } from './DetachedPaneShell';
import { resolveLocale } from './i18n/catalog';
import { createAppCloseBridge } from './lib/app-close';
import { createAppRpc } from './lib/app-rpc';
import { createDesktopSettingsPort } from './lib/desktop-settings';
import { createTauriDetachedPaneIpc, type DetachedWindowPayload } from './lib/detached-pane';
import { shouldShowDiagnostics } from './lib/diagnostics-gate';
import { createEngineIpc } from './lib/engine-ipc';
import { createDirectoryPicker, createFilePicker, createTauriFileDrags } from './lib/file-picker';
import { migrateLegacyLocalStorageKeys } from './lib/legacy-storage-migration';
import { createTauriPreviewIpc } from './lib/preview-ipc';
import { openProfileStorage, storageProfile } from './lib/profile-storage';
import { createStoragePendingDeleteStore } from './lib/undoable-thread-delete';
import { installSpringTokens } from './primitives/motion/springs';
import { paneRegistry } from './registries';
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

const showDiagnostics = shouldShowDiagnostics({
  DEV: import.meta.env.DEV,
});

const inTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

const isComponentKitFixture =
  import.meta.env.DEV &&
  typeof window !== 'undefined' &&
  (new URLSearchParams(window.location.search).get('dev') === 'kit' ||
    window.location.href.startsWith('usagii://fixture/component-kit') ||
    window.location.pathname === '/fixture/component-kit');

const detachedWindowLabel =
  typeof window !== 'undefined'
    ? new URLSearchParams(window.location.search).get('detached')
    : null;

/**
 * Detaching panes to OS windows stays off until a detached window can host real views. Today it cannot:
 * its webview has no Tauri capability (`capabilities/default.json` covers `main` only, so `listen` and the
 * window controls are denied), it gets no engine IPC, and it would resolve tabs through the empty
 * `paneRegistry` singleton instead of the shell's registrations. With no port, `AppShell` offers no detach
 * action at all, so nothing can strand a tab in a blank window.
 */
const DETACHED_PANES_ENABLED = false;

const detachedPaneIpc = inTauri
  ? createTauriDetachedPaneIpc(
      (cmd, args) => invoke(cmd, args),
      (event, handler) => listen<unknown>(event, (e) => handler(e.payload as never)),
    )
  : undefined;

/** The UI side of the close handshake: registered work (pending deletes) finishes, then Rust is told. */
const appClose = detachedWindowLabel
  ? undefined
  : createAppCloseBridge({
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
  if (!inTauri || detachedWindowLabel) return;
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
  if (detachedWindowLabel && detachedPaneIpc) {
    const payload: DetachedWindowPayload | null = await detachedPaneIpc
      .getDetachedPayload(detachedWindowLabel)
      .catch(() => null);
    clearBootShell();
    return render(
      () => (
        <DetachedPaneShell
          windowLabel={detachedWindowLabel}
          initialTabs={payload?.tabs ?? [{ id: 'detached-empty', kind: 'new-tab' }]}
          initialActiveTabId={payload?.activeTabId ?? payload?.tabs[0]?.id ?? 'detached-empty'}
          registry={paneRegistry}
          ipc={detachedPaneIpc}
        />
      ),
      root,
    );
  }

  clearBootShell();
  return render(
    () =>
      LazyComponentKitShowcase ? (
        <Loading fallback={null}>
          <LazyComponentKitShowcase />
        </Loading>
      ) : (
        <AppShell
          showDiagnostics={showDiagnostics}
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
          detachedPaneIpc={DETACHED_PANES_ENABLED ? detachedPaneIpc : undefined}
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
                  listen<unknown>(event, (e) => handler(e.payload)),
                )
              : undefined,
          )}
          pickDirectory={createDirectoryPicker()}
          mediaPort={window}
          themeRoot={document.documentElement}
          locale={resolveLocale(navigator.language)}
        />
      ),
    root,
  );
}

let dispose: (() => void) | undefined;
void bootstrap().then((fn) => {
  dispose = fn;
});

if (inTauri && !detachedWindowLabel) {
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
    appClose?.dispose();
  });
}
