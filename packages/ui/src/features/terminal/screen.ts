import { activeClipboard } from '../../lib/own-window';
import { isModKey } from '../../lib/platform';
import { type AppHotkey, getHotkeyManager } from '../../primitives/hotkeys';
import {
  appHotkeys,
  isTerminalPassthroughHotkey,
  type UsagiiHotkeyId,
} from '../../registries/appHotkeys';
import type { TerminalFont, TerminalTheme } from './xtermTheme';

/** Grid size in character cells. */
export interface CellSize {
  readonly cols: number;
  readonly rows: number;
}

/**
 * What the terminal session store needs from a renderer. Implemented by xterm.js in the app
 * ({@link createXtermScreen}) and by a fake in tests.
 */
export interface TerminalScreen {
  /** Moves the renderer into `container` (opening it on first attach). */
  attach(container: HTMLElement): void;
  /** Fits the grid to its container; null when the container has no size (hidden). */
  fit(): CellSize | null;
  size(): CellSize;
  write(data: string): void;
  clear(): void;
  focus(): void;
  hasSelection(): boolean;
  /** Plain text of the last `maxLines` buffer lines (scrollback included), for `@terminal`. */
  readScrollback?(maxLines: number): string;
  onData(listener: (data: string) => void): void;
  setTheme(theme: TerminalTheme): void;
  setFont?(font: TerminalFont): void;
  /** Mounts WebGL renderer when visible; immediately disposes WebGL context when hidden. */
  setVisible?(visible: boolean): void;
  dispose(): void;
}

export interface ScreenOptions {
  readonly theme: TerminalTheme;
  readonly font: TerminalFont;
  readonly openLink?: (url: string) => void;
  /** Return false to let the key bubble (app shortcuts) instead of reaching the shell. */
  readonly onKey?: (event: KeyboardEvent, screen: TerminalScreen) => boolean;
}

export type ScreenFactory = (options: ScreenOptions) => Promise<TerminalScreen>;

/** The slice of xterm's buffer that {@link readBufferTail} reads. */
export interface BufferRows {
  readonly length: number;
  getLine(
    y: number,
  ): { readonly isWrapped: boolean; translateToString(trimRight: boolean): string } | undefined;
}

/** Plain text of the last `maxLines` rows of `buffer`, soft-wrapped rows joined into lines. */
export function readBufferTail(buffer: BufferRows, maxLines: number): string {
  const lines: string[] = [];
  for (let y = Math.max(0, buffer.length - maxLines); y < buffer.length; y += 1) {
    const line = buffer.getLine(y);
    if (!line) continue;
    // A row whose next row soft-wraps from it keeps its trailing spaces: they may separate
    // tokens across the wrap. Only the last row of a logical line is right-trimmed.
    const continues = buffer.getLine(y + 1)?.isWrapped === true;
    const text = line.translateToString(!continues);
    // Soft-wrapped rows continue the previous line. Rows that continue a line which starts
    // above the window are left out: without its start (a credential's label, say) the
    // engine could not tell what the rest of that line is.
    if (line.isWrapped) {
      if (lines.length > 0) lines[lines.length - 1] += text;
      continue;
    }
    lines.push(text);
  }
  return lines.join('\n').replace(/\s+$/, '');
}

interface DisposableAddon {
  dispose(): void;
  onContextLoss?: (listener: () => void) => { dispose(): void };
}

/** xterm.js-backed screen. Loaded lazily so xterm (and its CSS) only ship when a terminal opens. */
export const createXtermScreen: ScreenFactory = async (options) => {
  const [{ Terminal }, { FitAddon }, { WebLinksAddon }, { Unicode11Addon }] = await Promise.all([
    import('@xterm/xterm'),
    import('@xterm/addon-fit'),
    import('@xterm/addon-web-links'),
    import('@xterm/addon-unicode11'),
    import('@xterm/xterm/css/xterm.css'),
  ]);
  const term = new Terminal({
    allowProposedApi: true,
    cursorBlink: true,
    cursorStyle: 'bar',
    cursorWidth: 2,
    // Unfocused: a hollow block, so it is obvious which terminal has the keyboard.
    cursorInactiveStyle: 'outline',
    fontFamily: options.font.fontFamily,
    fontSize: options.font.fontSize,
    fontWeight: '400',
    fontWeightBold: '600',
    lineHeight: 1.25,
    // Shell colors stay readable on both surfaces (the VS Code default).
    minimumContrastRatio: 4.5,
    scrollback: 5000,
    theme: options.theme,
    macOptionIsMeta: true,
  });
  const fitAddon = new FitAddon();
  term.loadAddon(fitAddon);
  term.loadAddon(
    new WebLinksAddon((event, uri) => {
      event.preventDefault();
      options.openLink?.(uri);
    }),
  );
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = '11';

  const host = document.createElement('div');
  host.className = 'ura-terminal-screen';
  let opened = false;
  let openedIn: Document | undefined;
  let visible = false;
  let disposed = false;
  let webglAddon: DisposableAddon | null = null;
  let webglUnavailable = false;
  let webglMountGen = 0;

  const disposeWebgl = (): void => {
    webglMountGen++;
    if (!webglAddon) return;
    const current = webglAddon;
    webglAddon = null;
    try {
      current.dispose();
    } catch {
      // Ignore WebGL context disposal errors on teardown.
    }
  };

  const ensureWebgl = (): void => {
    if (disposed || !opened || !visible || webglAddon || webglUnavailable) return;
    const gen = ++webglMountGen;
    // A literal specifier so Vite emits the addon as its own lazy chunk (a `@vite-ignore`d bare
    // specifier is left unresolved in the bundle and always fails to load).
    void import('@xterm/addon-webgl')
      .then((mod: { WebglAddon?: new () => DisposableAddon }) => {
        if (disposed || !opened || !visible || gen !== webglMountGen || webglAddon) return;
        const WebglAddonCtor = mod.WebglAddon;
        if (typeof WebglAddonCtor !== 'function') {
          webglUnavailable = true;
          return;
        }
        try {
          const addon = new WebglAddonCtor();
          addon.onContextLoss?.(() => {
            if (webglAddon === addon) {
              disposeWebgl();
            }
          });
          term.loadAddon(addon as unknown as Parameters<typeof term.loadAddon>[0]);
          webglAddon = addon;
        } catch {
          // Graceful fallback to xterm DOM renderer if WebGL2 context creation fails.
          webglUnavailable = true;
        }
      })
      .catch(() => {
        webglUnavailable = true;
      });
  };

  /** Tells xterm which window it is in now: it measures, focuses and draws through that window. */
  const followWindow = (): void => {
    if (!opened || openedIn === host.ownerDocument) return;
    openedIn = host.ownerDocument;
    term.open(host);
  };

  const screen: TerminalScreen = {
    attach(container) {
      if (host.parentElement !== container) container.append(host);
      if (!opened) {
        term.open(host);
        opened = true;
        openedIn = host.ownerDocument;
      }
      followWindow();
      if (visible) {
        ensureWebgl();
      }
    },
    fit() {
      if (!opened || host.clientWidth === 0 || host.clientHeight === 0) return null;
      followWindow();
      const dims = fitAddon.proposeDimensions();
      if (!dims || !Number.isFinite(dims.cols) || !Number.isFinite(dims.rows)) return null;
      fitAddon.fit();
      return { cols: term.cols, rows: term.rows };
    },
    size: () => ({ cols: term.cols, rows: term.rows }),
    write: (data) => term.write(data),
    clear: () => term.clear(),
    focus: () => term.focus(),
    hasSelection: () => term.hasSelection(),
    readScrollback: (maxLines) => readBufferTail(term.buffer.active, maxLines),
    onData(listener) {
      term.onData(listener);
    },
    setTheme(theme) {
      term.options.theme = theme;
    },
    setFont(font) {
      term.options.fontFamily = font.fontFamily;
      term.options.fontSize = font.fontSize;
    },
    setVisible(nextVisible) {
      if (visible === nextVisible) return;
      visible = nextVisible;
      if (visible) {
        followWindow();
        ensureWebgl();
      } else {
        disposeWebgl();
      }
    },
    dispose() {
      disposed = true;
      visible = false;
      disposeWebgl();
      term.dispose();
      host.remove();
    },
  };

  term.attachCustomKeyEventHandler((event) => {
    if (event.type !== 'keydown') return true;
    const mod = isModKey(event);
    // Copy with a selection (Ctrl+C / Cmd+C); any other Ctrl+C still interrupts the shell.
    if (mod && !event.altKey && event.key.toLowerCase() === 'c' && term.hasSelection()) {
      void activeClipboard()?.writeText(term.getSelection());
      term.clearSelection();
      event.preventDefault();
      return false;
    }
    // Paste: let the browser fire `paste` on xterm's textarea (xterm forwards it as input).
    if (mod && !event.altKey && event.key.toLowerCase() === 'v') return false;
    // App-owned chords declared in the canonical appHotkeys manifest (including user overrides)
    // propagate out to @tanstack/solid-hotkeys while shell chords (Ctrl+C, Ctrl+D, Ctrl+L, Ctrl+R)
    // stay owned by the PTY.
    if (isXtermAppShortcutPassthrough(event)) return false;
    return options.onKey ? options.onKey(event, screen) : true;
  });

  return screen;
};

/**
 * Returns `true` when `event` matches an app-owned shortcut from the live `appHotkeys` manifest
 * that should propagate out of `@xterm/xterm` (`attachCustomKeyEventHandler` returns `false`).
 */
export function isXtermAppShortcutPassthrough(event: KeyboardEvent): boolean {
  const published = getHotkeyManager().appHotkeys.state?.appHotkeys as
    | Readonly<Record<UsagiiHotkeyId, AppHotkey>>
    | undefined;
  const detached = event.target instanceof Node && event.target.ownerDocument !== document;
  return isTerminalPassthroughHotkey(event, published ?? appHotkeys, undefined, detached);
}

/** Resolves on the next frame, once the browser has laid the page out. */
export const nextFrame = (): Promise<void> =>
  new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve());
    else setTimeout(resolve, 0);
  });
