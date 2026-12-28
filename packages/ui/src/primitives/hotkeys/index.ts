/**
 * @primitive hotkeys
 * @invariants
 * - Single authorized seam for `@tanstack/solid-hotkeys` (`@tanstack/hotkeys`) in `@usagii/ui`;
 *   direct imports outside `packages/ui/src/primitives/hotkeys/**` are forbidden by `biome.json`
 *   and `scripts/check-ui-tokens.ts`.
 * - Zero imports from `features/*`, `adapters/*`, or domain schemas.
 * - Re-exports only the Solid 2.0 primitives, manifest helpers, recorder, conflict detection,
 *   formatting, and ARIA helpers needed by Usagii, plus `triggerAppHotkey` and `matchesAppHotkey`.
 * - IME composition safety (`isComposing`, `keyCode === 229`, `key === 'Process'`) is enforced
 *   by the underlying `@tanstack/hotkeys` normalizer and `ignoreInputs: 'auto'` defaults.
 * @consumers `packages/ui/src/registries/appHotkeys.ts`, `<ModalHost />`, `AppShell.tsx`,
 *   `DetachedPaneShell.tsx`, `<CommandPalette />`, `<KeybindingsSettingsPanel />`,
 *   `features/terminal/screen.ts`, `lib/browser-shortcuts.ts`, `<BrowserOverflowMenu />`,
 *   `<ModelEffortCapsule />`, `<AppShellHotkeys />`
 */

import {
  type AppHotkey,
  getHotkeyManager,
  type HotkeyPlatform,
  matchesKeyboardEvent,
  type RegisteredAppHotkeys,
  resolveHotkeys,
  useAppHotkeys,
} from '@tanstack/solid-hotkeys';

export {
  type AppHotkey,
  type AppHotkeyBinding,
  type AppHotkeyConflict,
  type AppHotkeyId,
  type AppHotkeyListItem,
  type AppHotkeys,
  areHotkeysEqual,
  type CreateAppHotkeyOptions,
  type CreateHotkeyCommonOptions,
  type CreateHotkeyDefinition,
  type CreateHotkeyOptions,
  type CustomHotkeys,
  createAppHotkeyList,
  createFormatForAria,
  createFormatForDisplay,
  createHotkey,
  createHotkeyRecorder,
  createHotkeyRegistrations,
  createHotkeyScopesState,
  createHotkeys,
  defineAppHotkeys,
  defineHotkey,
  detectPlatform,
  findAppHotkeyConflicts,
  findHotkeyConflicts,
  formatForAria,
  formatForDisplay,
  getHotkeyManager,
  HOTKEY_PLATFORMS,
  type Hotkey,
  type HotkeyChord,
  type HotkeyMeta,
  type HotkeyPlatform,
  type HotkeySequence,
  HotkeysProvider,
  type HotkeysProviderOptions,
  type HotkeysProviderProps,
  isCustomHotkey,
  matchesKeyboardEvent,
  type RecordedKeyPresses,
  type Register,
  type RegisteredAppHotkeyListItem,
  type RegisteredAppHotkeys,
  resolveAppHotkey,
  resolveHotkeys,
  type SolidHotkeyRecorder,
  type UseCustomHotkeysResult,
  useAppHotkeys,
  useCustomHotkeys,
  useDefaultHotkeysOptions,
  useHotkeysContext,
} from '@tanstack/solid-hotkeys';

export { HotkeyScope, type HotkeyScopeProps } from './HotkeyScope';

/**
 * Triggers the first active registration matching `appHotkeyId` in the global `HotkeyManager`.
 * Used by Command Palette actions and child WebView2 relayed chords so every surface dispatches
 * through one runtime registration table instead of duplicating switch statements.
 */
export function triggerAppHotkey(appHotkeyId: string, event?: KeyboardEvent): boolean {
  const manager = getHotkeyManager();
  for (const reg of manager.registrations.state.values()) {
    if (reg.options.appHotkeyId === appHotkeyId) {
      if (!manager.isScopeActive(reg.options.scope)) continue;
      if (manager.trigger(reg.id, event)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Returns `true` when `event` matches any resolved chord of `appHotkey` on `platform`.
 * Used by embedded focus-owner bridges (such as `@xterm/xterm`'s `attachCustomKeyEventHandler`)
 * to let manifest-owned app chords pass through without duplicating key tables.
 */
export function matchesAppHotkey(
  event: KeyboardEvent,
  appHotkey: AppHotkey,
  platform?: HotkeyPlatform,
): boolean {
  if (appHotkey.hotkey === null) return false;
  const resolved = resolveHotkeys(appHotkey.hotkey, platform);
  for (const entry of resolved) {
    if (typeof entry === 'string' && matchesKeyboardEvent(event, entry, platform)) {
      return true;
    }
  }
  return false;
}

/** A shortcut as shown (`Ctrl+Shift+F`) to its key caps; a trailing `+` is the plus key itself. */
export const splitKeys = (shown: string): string[] => shown.split(/\+(?!$)/);

/**
 * Safe variant of `useAppHotkeys()` for components that may also be mounted standalone
 * in tests or dev fixtures outside `<HotkeysProvider appHotkeys={...} />`.
 */
export function useOptionalAppHotkeys(): () => RegisteredAppHotkeys | undefined {
  try {
    return useAppHotkeys();
  } catch {
    return () => undefined;
  }
}
