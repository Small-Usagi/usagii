import { render } from '@solidjs/testing-library';
import { type AppearanceState, DEFAULT_APPEARANCE_SETTINGS } from '@usagii/shared';
import { createComponent } from 'solid-js';
import { AppShell } from '../../src/AppShell';
import type { AppearanceSessionIpc } from '../../src/lib/appearance-session';
import type { LayoutStoragePort } from '../../src/lib/workspace-layout';
import type { MediaQueryListLike, MediaQueryPort } from '../../src/theme/media-queries';
import { flushMacrotasks } from './timing';

/** Returns a static `MediaQueryPort` where every media query evaluates to `false`. */
export function createStaticMediaPort(): MediaQueryPort {
  const list = (media: string): MediaQueryListLike => ({
    media,
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  });
  return { matchMedia: list };
}

/** Returns a minimal in-memory `AppearanceSessionIpc` fake seeded with default settings. */
export function createFakeAppearanceIpc(
  initialState?: Partial<AppearanceState>,
): AppearanceSessionIpc {
  const state: AppearanceState = {
    settings: { ...DEFAULT_APPEARANCE_SETTINGS, ...initialState?.settings },
    themes: initialState?.themes ? [...initialState.themes] : [],
  };
  return {
    attach: async () => ({ pid: 1, engineVersion: '0.1.0', reattached: false, pipeName: 'test' }),
    getAppearance: async () => state,
    updateSettings: async (settings) => ({ ...state, settings }),
    scanThemes: async () => [],
    importTheme: async () => {
      throw new Error('unused');
    },
  };
}

/** Mounts `<AppShell />` with fake appearance IPC, static media port, and a custom layout storage. */
export async function mountLayoutShell(
  layoutStorage: LayoutStoragePort,
  restoreSidePaneOnLaunch = true,
): Promise<{ view: ReturnType<typeof render>; dispose: () => void }> {
  const themeRoot = document.createElement('div');
  document.body.appendChild(themeRoot);
  const view = render(() =>
    createComponent(AppShell, {
      showDiagnostics: false,
      ipc: createFakeAppearanceIpc(),
      pickFile: async () => null,
      mediaPort: createStaticMediaPort(),
      themeRoot,
      locale: 'en',
      layoutStorage,
      restoreSidePaneOnLaunch,
    }),
  );
  await flushMacrotasks();
  return {
    view,
    dispose: () => {
      view.unmount();
      themeRoot.remove();
    },
  };
}
