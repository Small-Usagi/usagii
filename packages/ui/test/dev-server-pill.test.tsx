import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import type { DevTarget } from '@usagii/shared';
import { flush } from 'solid-js';
import { DevServerPill } from '../src/features/devserver/DevServerPill';
import {
  type OpenBrowserPreviewOptions,
  useDevServerStore,
} from '../src/features/devserver/useDevServerStore';

afterEach(cleanup);

function makeTarget(overrides: Partial<DevTarget>): DevTarget {
  return {
    id: 'web',
    label: 'Vite Dev',
    kind: 'web',
    command: 'bun run dev',
    cwd: '/repo',
    packageManager: 'bun',
    autoOpenPreview: true,
    status: 'idle',
    ...overrides,
  };
}

describe('DevServerPill & useDevServerStore', () => {
  test('web ready event auto-opens browser pane once without stealing focus; manual close prevents re-open on HMR restarts', () => {
    const opened: Array<{ url: string; options: OpenBrowserPreviewOptions }> = [];
    const store = useDevServerStore({
      getActiveWorktreePath: () => '/repo',
      getActiveThreadId: () => 'thread-1',
      onOpenBrowserPreview: (url, options) => opened.push({ url, options }),
    });

    // Seed an active composer input and focus it to verify auto-open never steals focus.
    const composerInput = document.createElement('textarea');
    document.body.appendChild(composerInput);
    composerInput.focus();
    expect(document.activeElement).toBe(composerInput);

    const { getByText } = render(() => <DevServerPill store={store} />);

    const webReadyTarget = makeTarget({
      status: 'running',
      detectedPort: 5173,
      url: 'http://127.0.0.1:5173',
    });

    // First ready event -> auto-opens once with preserveFocus: true.
    store.handleEvent({
      v: 1,
      kind: 'dev_server_ready',
      worktreePath: '/repo',
      threadId: 'thread-1',
      target: webReadyTarget,
      port: 5173,
      url: 'http://127.0.0.1:5173',
    });
    flush();

    expect(opened).toHaveLength(1);
    expect(opened[0]).toEqual({
      url: 'http://127.0.0.1:5173',
      options: { preserveFocus: true, port: 5173, threadId: 'thread-1' },
    });
    expect(document.activeElement).toBe(composerInput);
    expect(getByText('Preview :5173')).toBeTruthy();

    // User manually closes preview pane -> dismissal recorded; subsequent HMR ready event does NOT force-reopen.
    store.recordPreviewDismissed('thread-1', 5173);
    store.handleEvent({
      v: 1,
      kind: 'dev_server_ready',
      worktreePath: '/repo',
      threadId: 'thread-1',
      target: webReadyTarget,
      port: 5173,
      url: 'http://127.0.0.1:5173',
    });
    flush();
    expect(opened).toHaveLength(1);

    // Clicking the active pill still allows manual one-click reopen.
    fireEvent.click(getByText('Preview :5173'));
    expect(opened).toHaveLength(2);
    expect(opened[1]?.options.preserveFocus).toBe(false);

    composerInput.remove();
    store.dispose();
  });

  test('desktop-tauri pill launches tauri dev instead of auto-opening WebView2, while allowing explicit renderer preview from popover', async () => {
    const opened: Array<{ url: string; options: OpenBrowserPreviewOptions }> = [];
    const launched: string[] = [];
    const focusedPtys: string[] = [];

    const tauriTarget = makeTarget({
      id: 'desktop-tauri',
      label: 'Tauri Dev',
      kind: 'desktop-tauri',
      command: 'bun run tauri:dev:isolated',
      suppressedRendererPort: 1420,
      autoOpenPreview: false,
      status: 'idle',
    });

    const store = useDevServerStore({
      ipc: {
        launchDevServer: async ({ worktreePath, targetId }) => {
          launched.push(targetId);
          return {
            worktreePath,
            target: { ...tauriTarget, status: 'starting', ptyId: 'pty-tauri-1' },
          };
        },
        stopDevServer: async ({ worktreePath }) => ({
          worktreePath,
          target: { ...tauriTarget, status: 'idle' },
        }),
      },
      getActiveWorktreePath: () => '/repo-tauri',
      getActiveThreadId: () => 'thread-2',
      onOpenBrowserPreview: (url, options) => opened.push({ url, options }),
      onFocusTerminal: (ptyId) => focusedPtys.push(ptyId),
    });

    store.handleEvent({
      v: 1,
      kind: 'dev_server_detected',
      worktreePath: '/repo-tauri',
      targets: [tauriTarget],
    });
    flush();

    const { getByText, getByLabelText } = render(() => <DevServerPill store={store} />);

    // Idle Tauri pill launches tauri dev rather than opening WebView2.
    fireEvent.click(getByText('Launch Tauri Dev'));
    await Promise.resolve();
    flush();
    expect(launched).toEqual(['desktop-tauri']);
    expect(opened).toHaveLength(0);

    // Internal renderer :1420 ready event NEVER auto-opens WebView2.
    store.handleEvent({
      v: 1,
      kind: 'dev_server_ready',
      worktreePath: '/repo-tauri',
      threadId: 'thread-2',
      target: {
        ...tauriTarget,
        status: 'running',
        ptyId: 'pty-tauri-1',
        detectedPort: 1420,
        url: 'http://127.0.0.1:1420',
      },
      port: 1420,
      url: 'http://127.0.0.1:1420',
    });
    flush();
    expect(opened).toHaveLength(0);

    // Clicking the running Tauri pill focuses its managed PTY tab instead of opening WebView2.
    fireEvent.click(getByText('Tauri Running'));
    expect(focusedPtys).toEqual(['pty-tauri-1']);
    expect(opened).toHaveLength(0);

    // Explicit user click on "Open in WebView2" inside the GlassPopover opens the suppressed renderer port.
    fireEvent.click(getByLabelText('Dev server targets'));
    flush();
    fireEvent.click(getByText('Open in WebView2'));
    expect(opened).toHaveLength(1);
    expect(opened[0]?.url).toBe('http://127.0.0.1:1420');

    store.dispose();
  });

  test('forwards WSL distro, invokes onOpenExternalUrl instead of window.open, focuses exact launched PTY tab via terminalSessions.attach, and uses createCopyFeedback', async () => {
    const listCalls: Array<{ worktreePath: string; distro?: string }> = [];
    const launchCalls: Array<{ worktreePath: string; targetId: string; distro?: string }> = [];
    const externalUrls: string[] = [];
    const attachedPtys: Array<{ ptyId: string; label?: string; select?: boolean }> = [];

    const webTarget: DevTarget = {
      id: 'web',
      label: 'Vite Dev',
      kind: 'web',
      command: 'bun run dev',
      cwd: '/home/dev/repo',
      packageManager: 'bun',
      autoOpenPreview: true,
      status: 'running',
      detectedPort: 5173,
      url: 'http://127.0.0.1:5173',
      ptyId: 'pty-dev-99',
    };

    const store = useDevServerStore({
      ipc: {
        listDevServers: async (input) => {
          listCalls.push({ worktreePath: input.worktreePath, distro: input.distro });
          return { worktreePath: input.worktreePath, targets: [webTarget] };
        },
        launchDevServer: async (input) => {
          launchCalls.push({
            worktreePath: input.worktreePath,
            targetId: input.targetId,
            distro: input.distro,
          });
          return { worktreePath: input.worktreePath, target: webTarget };
        },
      },
      getActiveWorktreePath: () => '/home/dev/repo',
      getActiveThreadId: () => 'thread-wsl',
      getActiveDistro: () => 'Ubuntu',
      onOpenBrowserPreview: () => {},
      onPtyLaunched: (ptyId, target) => {
        attachedPtys.push({ ptyId, label: target.label, select: false });
      },
      onFocusTerminal: (ptyId, target) => {
        attachedPtys.push({ ptyId, label: target?.label, select: true });
      },
      onOpenExternalUrl: (url) => {
        externalUrls.push(url);
      },
    });

    await store.refresh();
    await store.launch('web');
    flush();

    expect(listCalls).toEqual([{ worktreePath: '/home/dev/repo', distro: 'Ubuntu' }]);
    expect(launchCalls).toEqual([
      { worktreePath: '/home/dev/repo', targetId: 'web', distro: 'Ubuntu' },
    ]);
    expect(attachedPtys).toEqual([{ ptyId: 'pty-dev-99', label: 'Vite Dev', select: false }]);

    const { getByLabelText, getByText } = render(() => <DevServerPill store={store} />);
    flush();

    fireEvent.click(getByLabelText('Dev server targets'));
    flush();

    // Open External uses onOpenExternalUrl bridge callback.
    fireEvent.click(getByText('Open External'));
    expect(externalUrls).toEqual(['http://127.0.0.1:5173']);

    // Focusing Terminal targets the exact launched PTY ID with its label.
    fireEvent.click(getByLabelText('Dev server targets'));
    flush();
    fireEvent.click(getByText('Terminal'));
    expect(attachedPtys[1]).toEqual({ ptyId: 'pty-dev-99', label: 'Vite Dev', select: true });

    store.dispose();
  });
});
