import { afterEach, describe, expect, it, mock } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
import { isXtermAppShortcutPassthrough } from '../src/features/terminal/screen';
import { createHotkeySettings, type HotkeySettingsIpcPort } from '../src/lib/hotkey-settings';
import { KeybindingsSettingsPanel } from '../src/pages/KeybindingsSettingsPanel';
import {
  createHotkey,
  findAppHotkeyConflicts,
  HOTKEY_PLATFORMS,
  HotkeyScope,
  HotkeysProvider,
} from '../src/primitives/hotkeys';
import { ModalHost } from '../src/primitives/modal/ModalHost';
import { appHotkeys, HOTKEY_SCOPES } from '../src/registries/appHotkeys';
import { createModalRegistry } from '../src/registries/modalRegistry';

describe('appHotkeys manifest & @tanstack/solid-hotkeys integration', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('has zero cross-platform conflicts across all HOTKEY_PLATFORMS', () => {
    const conflicts = findAppHotkeyConflicts(appHotkeys, { platforms: HOTKEY_PLATFORMS });
    expect(conflicts).toEqual([]);
  });

  it('suppresses shortcuts during IME composition (isComposing and keyCode 229)', () => {
    let fired = 0;
    const { unmount } = render(() => (
      <HotkeysProvider appHotkeys={appHotkeys} defaultOptions={{ platform: 'windows' }}>
        <HotkeyScope scope={HOTKEY_SCOPES.palette} enabled>
          {(() => {
            createHotkey(appHotkeys['palette.toggle'], () => {
              fired += 1;
            });
            return <div data-testid="stage" />;
          })()}
        </HotkeyScope>
      </HotkeysProvider>
    ));

    // Active IME composition (`isComposing: true`)
    const composing = new KeyboardEvent('keydown', {
      key: 'k',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
      isComposing: true,
    });
    document.dispatchEvent(composing);
    expect(fired).toBe(0);

    // Trailing CJK IME commit (`isComposing: false`, `keyCode: 229`)
    const keyCode229 = new KeyboardEvent('keydown', {
      key: 'k',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
      isComposing: false,
    });
    Object.defineProperty(keyCode229, 'keyCode', { value: 229 });
    document.dispatchEvent(keyCode229);
    expect(fired).toBe(0);

    // Normal press fires cleanly
    const normal = new KeyboardEvent('keydown', {
      key: 'k',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    document.dispatchEvent(normal);
    expect(fired).toBe(1);
    unmount();
  });

  it('ignoreInputs: auto blocks single-key shortcuts inside inputs while keeping Mod+* and Escape active', () => {
    let singleKeyFired = 0;
    let modKeyFired = 0;
    let escapeFired = 0;

    const { getByTestId, unmount } = render(() => (
      <HotkeysProvider appHotkeys={appHotkeys} defaultOptions={{ platform: 'windows' }}>
        <HotkeyScope scope={HOTKEY_SCOPES.palette} enabled>
          {(() => {
            createHotkey('J', () => {
              singleKeyFired += 1;
            });
            createHotkey(appHotkeys['palette.toggle'], () => {
              modKeyFired += 1;
            });
            createHotkey('Escape', () => {
              escapeFired += 1;
            });
            return <input data-testid="editor-input" type="text" />;
          })()}
        </HotkeyScope>
      </HotkeysProvider>
    ));

    const input = getByTestId('editor-input') as HTMLInputElement;
    input.focus();

    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'j', bubbles: true, cancelable: true }),
    );
    expect(singleKeyFired).toBe(0);

    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }),
    );
    expect(modKeyFired).toBe(1);

    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
    expect(escapeFired).toBe(1);
    unmount();
  });

  it('ModalHost exclusive scope blocks background shortcuts while open and restores them on close', () => {
    let backgroundFired = 0;
    const [open, setOpen] = createSignal(false);
    const registry = createModalRegistry([
      {
        id: 'test-modal',
        title: 'Test Modal',
        size: 'sm',
        dismissible: true,
        component: () => <div data-testid="modal-body">Inside Modal</div>,
      },
    ]);

    const { unmount } = render(() => (
      <HotkeysProvider appHotkeys={appHotkeys} defaultOptions={{ platform: 'windows' }}>
        {(() => {
          createHotkey(appHotkeys['layout.toggleSidebar'], () => {
            backgroundFired += 1;
          });
          return (
            <ModalHost
              stack={open() ? [{ instanceId: 'm1', modalId: 'test-modal' }] : []}
              registry={registry}
              onClose={() => setOpen(false)}
            />
          );
        })()}
      </HotkeysProvider>
    ));

    // Before modal opens: background shortcut fires
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, bubbles: true, cancelable: true }),
    );
    expect(backgroundFired).toBe(1);

    // Open modal -> exclusive scope suspends global scope
    setOpen(true);
    flush();
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, bubbles: true, cancelable: true }),
    );
    expect(backgroundFired).toBe(1);

    // Close modal -> background shortcut resumes
    setOpen(false);
    flush();
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, bubbles: true, cancelable: true }),
    );
    expect(backgroundFired).toBe(2);
    unmount();
  });

  it('rebinding rejects conflicts and persists valid overrides via SQLite IPC without localStorage', async () => {
    const savedSnapshots: Array<Record<string, unknown>> = [];
    const ipc: HotkeySettingsIpcPort = {
      getHotkeySettings: mock(async () => ({
        settings: { version: 1 as const, overrides: {} },
        isDefault: true,
      })),
      setHotkeySettings: mock(async (settings) => {
        savedSnapshots.push({ ...settings.overrides });
        return { settings, isDefault: false };
      }),
    };

    const store = createHotkeySettings(ipc);
    await store.syncFromEngine();

    const { container, unmount } = render(() => (
      <HotkeysProvider
        appHotkeys={appHotkeys}
        defaultOptions={{ platform: 'windows' }}
        customHotkeys={store.customHotkeys()}
        onCustomHotkeysChange={(next) => {
          store.saveOverrides(next);
        }}
      >
        <KeybindingsSettingsPanel store={store} locale="en" />
      </HotkeysProvider>
    ));

    // Find the "Command Palette" row and click its keys
    const paletteRow = container.querySelector('[data-setting-id="keybindings.palette.toggle"]');
    expect(paletteRow).not.toBeNull();
    const recordBtn = paletteRow?.querySelector('button') as HTMLButtonElement;
    expect(recordBtn).not.toBeNull();
    fireEvent.click(recordBtn);

    // Attempt conflicting chord: Ctrl+B (already bound to layout.toggleSidebar)
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'b',
        code: 'KeyB',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    flush();
    expect(paletteRow?.textContent).toContain('Ctrl+B is already used by Toggle sidebar.');
    expect(savedSnapshots.length).toBe(0);
    const inRow = (text: string) =>
      Array.from(paletteRow?.querySelectorAll('button') ?? []).find(
        (button) => button.textContent?.trim() === text,
      ) as HTMLButtonElement;
    fireEvent.click(inRow('Cancel'));
    expect(savedSnapshots.length).toBe(0);

    // Now record a free chord: Ctrl+Shift+P
    fireEvent.click(paletteRow?.querySelector('button') as HTMLButtonElement);
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'P',
        code: 'KeyP',
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    flush();
    await Promise.resolve();

    expect(savedSnapshots.length).toBe(1);
    expect(savedSnapshots[0]).toEqual({ 'palette.toggle': 'Mod+Shift+P' });
    unmount();
  });

  it('drops persisted overrides for removed hotkey ids (composer.inlineShell) on load and save', async () => {
    const saved: Array<Record<string, unknown>> = [];
    const ipc: HotkeySettingsIpcPort = {
      getHotkeySettings: mock(async () => ({
        settings: {
          version: 1 as const,
          overrides: { 'composer.inlineShell': 'Mod+Shift+J', 'palette.toggle': 'Mod+P' },
        },
        isDefault: false,
      })),
      setHotkeySettings: mock(async (settings) => {
        saved.push({ ...settings.overrides });
        return { settings, isDefault: false };
      }),
    };
    const store = createHotkeySettings(ipc);
    await store.syncFromEngine();
    expect(store.hydrated()).toBe(true);
    expect(store.customHotkeys()).toEqual({ 'palette.toggle': 'Mod+P' });

    const { container, unmount } = render(() => (
      <HotkeysProvider
        appHotkeys={appHotkeys}
        defaultOptions={{ platform: 'windows' }}
        customHotkeys={store.customHotkeys()}
        onCustomHotkeysChange={(next) => {
          store.saveOverrides(next);
        }}
      >
        <KeybindingsSettingsPanel store={store} locale="en" />
      </HotkeysProvider>
    ));
    expect(container.querySelector('[data-setting-id="keybindings.composer.inlineShell"]')).toBe(
      null,
    );

    const result = store.saveOverrides({
      ...(store.settings().overrides as Record<string, string>),
      'thread.new': 'Mod+Shift+N',
    } as never);
    expect(result).toBe('saved');
    await Promise.resolve();
    await Promise.resolve();
    expect(saved.at(-1)).toEqual({ 'palette.toggle': 'Mod+P', 'thread.new': 'Mod+Shift+N' });
    unmount();
  });

  it('xterm passthrough lets manifest app chords pass while keeping PTY shell chords terminal-owned', () => {
    const mk = (key: string, ctrlKey = true, shiftKey = false, altKey = false) =>
      new KeyboardEvent('keydown', { key, ctrlKey, shiftKey, altKey });

    // App-owned chords pass through (xterm attachCustomKeyEventHandler returns false)
    expect(isXtermAppShortcutPassthrough(mk('`'))).toBe(true);
    expect(isXtermAppShortcutPassthrough(mk('k'))).toBe(true);
    expect(isXtermAppShortcutPassthrough(mk('b'))).toBe(true);
    expect(isXtermAppShortcutPassthrough(mk('\\'))).toBe(true);

    // Shell PTY chords stay terminal-owned
    expect(isXtermAppShortcutPassthrough(mk('c'))).toBe(false);
    expect(isXtermAppShortcutPassthrough(mk('d'))).toBe(false);
    expect(isXtermAppShortcutPassthrough(mk('l'))).toBe(false);
    expect(isXtermAppShortcutPassthrough(mk('r'))).toBe(false);
    expect(isXtermAppShortcutPassthrough(mk('z'))).toBe(false);

    // A terminal in a separate window gives up the tab keys too, except the shell's own Ctrl+W.
    const from = (doc: Document, key: string): boolean => {
      const event = mk(key);
      doc.body.dispatchEvent(event);
      return isXtermAppShortcutPassthrough(event);
    };
    const separate = document.implementation.createHTMLDocument('separate window');
    expect(from(document, 't')).toBe(false);
    expect(from(separate, 't')).toBe(true);
    expect(from(separate, 'Tab')).toBe(true);
    expect(from(separate, 'w')).toBe(false);
  });
});
