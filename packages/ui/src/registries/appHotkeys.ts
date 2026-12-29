import { COMPUTER_ABORT_DEFAULT_KEYS } from '@usagii/shared';
import type { CatalogKey } from '../i18n/types';
import {
  type AppHotkey,
  type CustomHotkeys,
  defineAppHotkeys,
  type HotkeyPlatform,
  matchesAppHotkey,
} from '../primitives/hotkeys';

/** Logical groups displayed in Settings → Keybindings and Command Palette metadata. */
export type AppHotkeyGroupId =
  | 'navigation'
  | 'layout'
  | 'threads'
  | 'composer'
  | 'browser'
  | 'computer';

/** Scope names used across `<HotkeysProvider>` and `<HotkeyScope>`. */
export const HOTKEY_SCOPES = {
  global: 'global',
  palette: 'palette',
  composer: 'composer',
  browser: 'browser',
  detached: 'detached',
  modal: 'modal',
} as const;

export type HotkeyScopeId = (typeof HOTKEY_SCOPES)[keyof typeof HOTKEY_SCOPES];

/**
 * @primitive appHotkeys
 * @invariants
 * - Single canonical manifest of all app-owned shortcuts declared via `defineAppHotkeys`.
 * - `SYSTEM_HOTKEY_IDS` belong to the desktop host, which claims them from Windows. They get no DOM listener, but
 *   are checked against every other shortcut like the rest.
 * - Zero cross-platform collisions (`findAppHotkeyConflicts(appHotkeys)` must return `[]`).
 * - Disjoint non-global scopes (`composer`, `browser`, `detached`) allow contextual chords
 *   (`Mod+T` in composer vs browser, `Mod+W` in browser vs detached window) without collisions.
 * - Feeds runtime handlers (`createHotkey`), Command Palette labels/triggers, `aria-keyshortcuts`,
 *   Settings → Keybindings rebinding UI, `@xterm/xterm` passthrough, and WebView2 key relay.
 * - Locale-reactive labels and group headings are resolved through `APP_HOTKEY_I18N` and
 *   `APP_HOTKEY_GROUP_I18N` across `en`, `ja`, `zh-Hans`, and `zh-Hant`.
 * - Removed ids (such as `composer.inlineShell`) are tolerated in saved overrides:
 *   `createHotkeySettings` drops any id missing from this manifest.
 * @consumers `AppShell.tsx`, `AppShellHotkeys.tsx`, `DetachedPanes.tsx`, `CommandPalette.tsx`,
 *   `KeybindingsSettingsPanel.tsx`, `BrowserOverflowMenu.tsx`, `features/terminal/screen.ts`,
 *   `lib/browser-shortcuts.ts`, `lib/hotkey-settings.ts`, `packages/ui/test/hotkeys.test.tsx`
 */
export const appHotkeys = defineAppHotkeys({
  // Navigation & Global Actions
  'palette.toggle': {
    hotkey: 'Mod+K',
    scope: HOTKEY_SCOPES.palette,
    meta: { name: 'Command Palette', group: 'navigation' },
  },
  'settings.open': {
    hotkey: 'Mod+,',
    scope: HOTKEY_SCOPES.global,
    meta: { name: 'Open Settings', group: 'navigation' },
  },

  // Workspace Layout
  'layout.toggleSidebar': {
    hotkey: 'Mod+B',
    scope: HOTKEY_SCOPES.global,
    meta: { name: 'Toggle Sidebar', group: 'layout' },
  },
  'layout.toggleTerminal': {
    hotkey: 'Mod+`',
    scope: HOTKEY_SCOPES.global,
    meta: { name: 'Toggle Bottom Terminal', group: 'layout' },
  },
  'layout.toggleInspector': {
    hotkey: 'Mod+I',
    scope: HOTKEY_SCOPES.global,
    meta: { name: 'Toggle Side Panes', group: 'layout' },
  },
  'layout.toggleSplit': {
    hotkey: 'Mod+\\',
    scope: HOTKEY_SCOPES.global,
    meta: { name: 'Toggle Split View', group: 'layout' },
  },
  'layout.toggleSplitExpand': {
    hotkey: 'Mod+Shift+F',
    scope: HOTKEY_SCOPES.global,
    meta: { name: 'Expand / Restore Split View', group: 'layout' },
  },

  // Threads
  'thread.new': {
    hotkey: 'Mod+N',
    scope: HOTKEY_SCOPES.global,
    meta: { name: 'New Session', group: 'threads' },
  },

  // Composer (scoped so Mod+T does not collide with browser.newTab)
  'composer.effort': {
    hotkey: 'Mod+T',
    scope: HOTKEY_SCOPES.composer,
    meta: { name: 'Cycle Reasoning Effort', group: 'composer' },
  },

  // Browser Preview Pane (scoped to active preview pane)
  'browser.newTab': {
    hotkey: 'Mod+T',
    scope: HOTKEY_SCOPES.browser,
    meta: { name: 'New Browser Tab', group: 'browser' },
  },
  'browser.reopenTab': {
    hotkey: 'Mod+Shift+T',
    scope: HOTKEY_SCOPES.browser,
    meta: { name: 'Reopen Closed Tab', group: 'browser' },
  },
  'browser.closeTab': {
    hotkey: 'Mod+W',
    scope: HOTKEY_SCOPES.browser,
    meta: { name: 'Close Browser Tab', group: 'browser' },
  },
  'browser.focusAddress': {
    hotkey: 'Mod+L',
    scope: HOTKEY_SCOPES.browser,
    meta: { name: 'Focus Address Bar', group: 'browser' },
  },
  'browser.find': {
    hotkey: 'Mod+F',
    scope: HOTKEY_SCOPES.browser,
    meta: { name: 'Find in Page', group: 'browser' },
  },
  'browser.reload': {
    hotkey: { default: 'Mod+R', alternates: ['F5'] },
    scope: HOTKEY_SCOPES.browser,
    meta: { name: 'Reload Page', group: 'browser' },
  },
  'browser.hardReload': {
    hotkey: 'Mod+Shift+R',
    scope: HOTKEY_SCOPES.browser,
    meta: { name: 'Hard Reload Page', group: 'browser' },
  },
  'browser.nextTab': {
    hotkey: 'Mod+Tab',
    scope: HOTKEY_SCOPES.browser,
    meta: { name: 'Next Browser Tab', group: 'browser' },
  },
  'browser.prevTab': {
    hotkey: 'Mod+Shift+Tab',
    scope: HOTKEY_SCOPES.browser,
    meta: { name: 'Previous Browser Tab', group: 'browser' },
  },
  'browser.back': {
    hotkey: 'Alt+ArrowLeft',
    scope: HOTKEY_SCOPES.browser,
    meta: { name: 'Navigate Back', group: 'browser' },
  },
  'browser.forward': {
    hotkey: 'Alt+ArrowRight',
    scope: HOTKEY_SCOPES.browser,
    meta: { name: 'Navigate Forward', group: 'browser' },
  },
  'browser.stopOrCloseFind': {
    hotkey: 'Escape',
    scope: HOTKEY_SCOPES.browser,
    meta: { name: 'Stop Loading / Close Find', group: 'browser' },
  },

  // Detached Window (scoped to role: 'detached')
  'detached.closeTab': {
    hotkey: 'Mod+W',
    scope: HOTKEY_SCOPES.detached,
    meta: { name: 'Close Detached Tab', group: 'layout' },
  },
  'detached.newTab': {
    hotkey: 'Mod+T',
    scope: HOTKEY_SCOPES.detached,
    meta: { name: 'New Detached Tab', group: 'layout' },
  },
  'detached.reopenTab': {
    hotkey: 'Mod+Shift+T',
    scope: HOTKEY_SCOPES.detached,
    meta: { name: 'Reopen Detached Tab', group: 'layout' },
  },
  'detached.nextTab': {
    hotkey: 'Mod+Tab',
    scope: HOTKEY_SCOPES.detached,
    meta: { name: 'Next Detached Tab', group: 'layout' },
  },
  'detached.prevTab': {
    hotkey: 'Mod+Shift+Tab',
    scope: HOTKEY_SCOPES.detached,
    meta: { name: 'Previous Detached Tab', group: 'layout' },
  },

  // Computer use: claimed by the desktop host while an agent controls the computer (`src-tauri/src/hotkey.rs`)
  'computer.abort': {
    hotkey: COMPUTER_ABORT_DEFAULT_KEYS,
    scope: HOTKEY_SCOPES.global,
    meta: { name: 'Stop Everything', group: 'computer' },
  },
});

/** Union of all canonical app hotkey IDs declared in {@link appHotkeys}. */
export type UsagiiHotkeyId = keyof typeof appHotkeys;

/** Typed custom overrides map keyed by {@link UsagiiHotkeyId}. */
export type UsagiiCustomHotkeys = CustomHotkeys<typeof appHotkeys>;

/** Ordered list of all canonical app hotkey IDs. */
export const APP_HOTKEY_IDS = Object.keys(appHotkeys) as readonly UsagiiHotkeyId[];

/**
 * Shortcuts the desktop host claims for the whole computer. Never pass one to `createHotkey`: the host stops the
 * agents itself. They always have keys, and Windows has to accept new ones.
 */
export const SYSTEM_HOTKEY_IDS: readonly UsagiiHotkeyId[] = ['computer.abort'];

/** Ordered list of groups for Settings → Keybindings. */
export const APP_HOTKEY_GROUP_ORDER: readonly AppHotkeyGroupId[] = [
  'navigation',
  'layout',
  'threads',
  'composer',
  'browser',
  'computer',
];

/** Locale-reactive i18n message key for each hotkey group heading. */
export const APP_HOTKEY_GROUP_I18N: Readonly<Record<AppHotkeyGroupId, CatalogKey>> = {
  navigation: 'settings.keybindings.group.navigation',
  layout: 'settings.keybindings.group.layout',
  threads: 'settings.keybindings.group.threads',
  composer: 'settings.keybindings.group.composer',
  browser: 'settings.keybindings.group.browser',
  computer: 'computer.title',
};

/** Locale-reactive i18n message key for each canonical app hotkey label. */
export const APP_HOTKEY_I18N: Readonly<Record<UsagiiHotkeyId, CatalogKey>> = {
  'palette.toggle': 'hotkeys.action.paletteToggle',
  'settings.open': 'hotkeys.action.settingsOpen',
  'layout.toggleSidebar': 'hotkeys.action.toggleSidebar',
  'layout.toggleTerminal': 'hotkeys.action.toggleTerminal',
  'layout.toggleInspector': 'hotkeys.action.toggleInspector',
  'layout.toggleSplit': 'hotkeys.action.toggleSplit',
  'layout.toggleSplitExpand': 'hotkeys.action.toggleSplitExpand',
  'thread.new': 'hotkeys.action.newThread',
  'composer.effort': 'hotkeys.action.composerEffort',
  'browser.newTab': 'hotkeys.action.browserNewTab',
  'browser.reopenTab': 'hotkeys.action.browserReopenTab',
  'browser.closeTab': 'hotkeys.action.browserCloseTab',
  'browser.focusAddress': 'hotkeys.action.browserFocusAddress',
  'browser.find': 'hotkeys.action.browserFind',
  'browser.reload': 'hotkeys.action.browserReload',
  'browser.hardReload': 'hotkeys.action.browserHardReload',
  'browser.nextTab': 'hotkeys.action.browserNextTab',
  'browser.prevTab': 'hotkeys.action.browserPrevTab',
  'browser.back': 'hotkeys.action.browserBack',
  'browser.forward': 'hotkeys.action.browserForward',
  'browser.stopOrCloseFind': 'hotkeys.action.browserStopOrCloseFind',
  'detached.closeTab': 'hotkeys.action.detachedCloseTab',
  'detached.newTab': 'hotkeys.action.detachedNewTab',
  'detached.reopenTab': 'hotkeys.action.detachedReopenTab',
  'detached.nextTab': 'hotkeys.action.detachedNextTab',
  'detached.prevTab': 'hotkeys.action.detachedPrevTab',
  'computer.abort': 'computer.stop.keys.label',
};

/** Locale-reactive i18n message key for each hotkey's one-line description. */
export const APP_HOTKEY_DESCRIPTION_I18N: Readonly<Record<UsagiiHotkeyId, CatalogKey>> = {
  'palette.toggle': 'hotkeys.description.paletteToggle',
  'settings.open': 'hotkeys.description.settingsOpen',
  'layout.toggleSidebar': 'hotkeys.description.toggleSidebar',
  'layout.toggleTerminal': 'hotkeys.description.toggleTerminal',
  'layout.toggleInspector': 'hotkeys.description.toggleInspector',
  'layout.toggleSplit': 'hotkeys.description.toggleSplit',
  'layout.toggleSplitExpand': 'hotkeys.description.toggleSplitExpand',
  'thread.new': 'hotkeys.description.newThread',
  'composer.effort': 'hotkeys.description.composerEffort',
  'browser.newTab': 'hotkeys.description.browserNewTab',
  'browser.reopenTab': 'hotkeys.description.browserReopenTab',
  'browser.closeTab': 'hotkeys.description.browserCloseTab',
  'browser.focusAddress': 'hotkeys.description.browserFocusAddress',
  'browser.find': 'hotkeys.description.browserFind',
  'browser.reload': 'hotkeys.description.browserReload',
  'browser.hardReload': 'hotkeys.description.browserHardReload',
  'browser.nextTab': 'hotkeys.description.browserNextTab',
  'browser.prevTab': 'hotkeys.description.browserPrevTab',
  'browser.back': 'hotkeys.description.browserBack',
  'browser.forward': 'hotkeys.description.browserForward',
  'browser.stopOrCloseFind': 'hotkeys.description.browserStopOrCloseFind',
  'detached.closeTab': 'hotkeys.description.detachedCloseTab',
  'detached.newTab': 'hotkeys.description.detachedNewTab',
  'detached.reopenTab': 'hotkeys.description.detachedReopenTab',
  'detached.nextTab': 'hotkeys.description.detachedNextTab',
  'detached.prevTab': 'hotkeys.description.detachedPrevTab',
  'computer.abort': 'computer.stop.keys.info',
};

/**
 * Manifest IDs that should pass through a focused `@xterm/xterm` terminal so app chrome
 * shortcuts work while shell keys (`Ctrl+C`, `Ctrl+D`, `Ctrl+L`, `Ctrl+R`, etc.) stay PTY-owned.
 */
export const TERMINAL_PASSTHROUGH_HOTKEY_IDS: readonly UsagiiHotkeyId[] = [
  'palette.toggle',
  'settings.open',
  'layout.toggleSidebar',
  'layout.toggleTerminal',
  'layout.toggleInspector',
  'layout.toggleSplit',
  'layout.toggleSplitExpand',
  'thread.new',
];

/**
 * Shortcuts that act on the main window wherever they are pressed: a separate window brings the main one to the
 * front and runs them there. Browser and composer shortcuts are left out, since they would act on something unseen.
 */
export const MAIN_WINDOW_HOTKEY_IDS = TERMINAL_PASSTHROUGH_HOTKEY_IDS;

/** Tab shortcuts a terminal in a separate window gives up; its shell keeps `Ctrl+W`, which deletes a word. */
const DETACHED_TERMINAL_PASSTHROUGH_IDS: readonly UsagiiHotkeyId[] = [
  'detached.newTab',
  'detached.reopenTab',
  'detached.nextTab',
  'detached.prevTab',
];

/** The first of `ids` whose keys, with the user's overrides when supplied, match `event`. */
export function findPressedHotkey(
  event: KeyboardEvent,
  ids: readonly UsagiiHotkeyId[],
  effectiveHotkeys: Readonly<Partial<Record<UsagiiHotkeyId, AppHotkey>>> = appHotkeys,
  platform?: HotkeyPlatform,
): UsagiiHotkeyId | undefined {
  return ids.find((id) => {
    const entry = effectiveHotkeys[id];
    return entry !== undefined && matchesAppHotkey(event, entry, platform);
  });
}

/**
 * Returns `true` when `event` matches any manifest chord that should pass out of `@xterm/xterm`
 * to `@tanstack/solid-hotkeys` (taking user custom overrides into account when supplied).
 * `detached`: the terminal is in a separate window, which also owns its tab shortcuts.
 */
export function isTerminalPassthroughHotkey(
  event: KeyboardEvent,
  effectiveHotkeys: Readonly<Record<UsagiiHotkeyId, AppHotkey>> = appHotkeys,
  platform?: HotkeyPlatform,
  detached = false,
): boolean {
  const ids = detached
    ? [...TERMINAL_PASSTHROUGH_HOTKEY_IDS, ...DETACHED_TERMINAL_PASSTHROUGH_IDS]
    : TERMINAL_PASSTHROUGH_HOTKEY_IDS;
  return findPressedHotkey(event, ids, effectiveHotkeys, platform) !== undefined;
}
