import type { JSX } from '@solidjs/web';
import type { createPreviewTabSession } from '../../lib/preview-tab-session';
import { createHotkey, createHotkeys, defineHotkey, HotkeyScope } from '../../primitives/hotkeys';
import { appHotkeys, HOTKEY_SCOPES } from '../../registries/appHotkeys';

type PreviewTabSession = ReturnType<typeof createPreviewTabSession>;

export interface AppShellHotkeysProps {
  readonly engineReconnecting: () => boolean;
  readonly onToggleCommandPalette: () => void;
  readonly onOpenSettings: () => void;
  readonly onNewThread: () => void;
  readonly onToggleSidebar: () => void;
  readonly onToggleTerminal: () => void;
  readonly onToggleInspector: () => void;
  readonly onToggleSplit: () => void;
  readonly onToggleSplitExpand: () => void;
  readonly isBrowserActive: () => boolean;
  readonly ownsNewTabKey: (target: EventTarget | null) => boolean;
  /**
   * True while a chord relayed from the native preview page is dispatching. Such a key was typed
   * in the preview, so `browser.newTab` owns `Mod+T` regardless of where shell DOM focus sits.
   */
  readonly isRelayedKey?: () => boolean;
  readonly previewSession: () => PreviewTabSession;
  readonly onBrowserFocusAddress: () => void;
  readonly onBrowserOpenFind: () => void;
  readonly onBrowserCloseFind: () => void;
  readonly isBrowserFindOpen: () => boolean;
}

function cycleTab(session: PreviewTabSession, delta: number): void {
  const tabs = session.tabs();
  if (tabs.length === 0) return;
  const index = tabs.findIndex((tab) => tab.tabId === session.activeTabId());
  const next = tabs[(index + delta + tabs.length) % tabs.length];
  if (next) void session.switchTab(next.tabId);
}

function BrowserScopeHotkeys(props: AppShellHotkeysProps): JSX.Element {
  const relayed = (): boolean => props.isRelayedKey?.() === true;
  createHotkeys([
    defineHotkey({
      hotkey: appHotkeys['browser.newTab'],
      callback: (event) => {
        if (event && !relayed() && !props.ownsNewTabKey(event.target)) return;
        void props.previewSession().openTab();
      },
      options: {
        enabled: () =>
          relayed() ||
          props.ownsNewTabKey(typeof document !== 'undefined' ? document.activeElement : null),
      },
    }),
    defineHotkey({
      hotkey: appHotkeys['browser.reopenTab'],
      callback: () => {
        void props.previewSession().reopenClosedTab();
      },
    }),
    defineHotkey({
      hotkey: appHotkeys['browser.closeTab'],
      callback: () => {
        const session = props.previewSession();
        const id = session.activeTabId();
        if (id !== null) void session.closeTab(id);
      },
    }),
    defineHotkey({
      hotkey: appHotkeys['browser.focusAddress'],
      callback: () => props.onBrowserFocusAddress(),
    }),
    defineHotkey({
      hotkey: appHotkeys['browser.find'],
      callback: () => props.onBrowserOpenFind(),
    }),
    defineHotkey({
      hotkey: appHotkeys['browser.reload'],
      callback: () => {
        void props.previewSession().reload();
      },
    }),
    defineHotkey({
      hotkey: appHotkeys['browser.hardReload'],
      callback: () => {
        void props.previewSession().hardReload();
      },
    }),
    defineHotkey({
      hotkey: appHotkeys['browser.nextTab'],
      callback: () => cycleTab(props.previewSession(), 1),
    }),
    defineHotkey({
      hotkey: appHotkeys['browser.prevTab'],
      callback: () => cycleTab(props.previewSession(), -1),
    }),
    defineHotkey({
      hotkey: appHotkeys['browser.back'],
      callback: () => {
        void props.previewSession().back();
      },
    }),
    defineHotkey({
      hotkey: appHotkeys['browser.forward'],
      callback: () => {
        void props.previewSession().forward();
      },
    }),
    defineHotkey({
      hotkey: appHotkeys['browser.stopOrCloseFind'],
      callback: () => {
        const session = props.previewSession();
        if (session.activeTab()?.loading) {
          void session.stop();
          return;
        }
        if (props.isBrowserFindOpen()) {
          props.onBrowserCloseFind();
        }
      },
      options: { ignoreDefaultPrevented: true },
    }),
  ]);
  return null;
}

/**
 * Mounts all main-shell app hotkey registrations from the canonical {@link appHotkeys} manifest
 * inside `<HotkeysProvider />`, plus activates the `composer` and `browser` scopes.
 */
export function AppShellHotkeys(props: AppShellHotkeysProps): JSX.Element {
  createHotkey(appHotkeys['palette.toggle'], () => {
    if (props.engineReconnecting()) return;
    props.onToggleCommandPalette();
  });

  createHotkeys([
    defineHotkey({
      hotkey: appHotkeys['settings.open'],
      callback: () => props.onOpenSettings(),
    }),
    defineHotkey({
      hotkey: appHotkeys['thread.new'],
      callback: () => props.onNewThread(),
    }),
    defineHotkey({
      hotkey: appHotkeys['layout.toggleSidebar'],
      callback: () => props.onToggleSidebar(),
    }),
    defineHotkey({
      hotkey: appHotkeys['layout.toggleTerminal'],
      callback: () => props.onToggleTerminal(),
    }),
    defineHotkey({
      hotkey: appHotkeys['layout.toggleInspector'],
      callback: () => props.onToggleInspector(),
    }),
    defineHotkey({
      hotkey: appHotkeys['layout.toggleSplit'],
      callback: () => props.onToggleSplit(),
    }),
    defineHotkey({
      hotkey: appHotkeys['layout.toggleSplitExpand'],
      callback: () => props.onToggleSplitExpand(),
    }),
  ]);

  return (
    <>
      <HotkeyScope scope={HOTKEY_SCOPES.palette} enabled />
      <HotkeyScope scope={HOTKEY_SCOPES.composer} enabled />
      <HotkeyScope scope={HOTKEY_SCOPES.browser} enabled={props.isBrowserActive()}>
        <BrowserScopeHotkeys {...props} />
      </HotkeyScope>
    </>
  );
}
