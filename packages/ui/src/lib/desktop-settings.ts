/** Settings the desktop host obeys itself (`src-tauri/src/desktop_settings.rs`), not the engine. */
export interface DesktopSettings {
  /** Windows starts Usagii at sign-in, hidden in the tray. */
  readonly openAtStartup: boolean;
  /** The close button hides the window; Quit in the tray menu closes the app. */
  readonly closeToTray: boolean;
  /** Uses the OS translucent window backdrop (Mica Alt on Windows 11, vibrancy on macOS). */
  readonly translucentWindow: boolean;
}

/** Reads and changes the host settings. Absent in a browser build, which has no tray and no startup entry. */
export interface DesktopSettingsPort {
  readonly load: () => Promise<DesktopSettings>;
  /** Changes the given settings and resolves to what is really in effect afterwards. */
  readonly update: (patch: Partial<DesktopSettings>) => Promise<DesktopSettings>;
}

function parse(raw: unknown): DesktopSettings {
  const value = raw as Partial<DesktopSettings> | null;
  if (typeof value?.openAtStartup !== 'boolean' || typeof value.closeToTray !== 'boolean') {
    throw new Error('desktop settings: unexpected answer');
  }
  return {
    openAtStartup: value.openAtStartup,
    closeToTray: value.closeToTray,
    translucentWindow:
      typeof value.translucentWindow === 'boolean' ? value.translucentWindow : true,
  };
}

/** The port over Tauri's `invoke`. */
export function createDesktopSettingsPort(
  invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>,
): DesktopSettingsPort {
  return {
    load: async () => parse(await invoke('desktop_settings_get')),
    update: async (patch) => parse(await invoke('desktop_settings_set', { patch })),
  };
}
