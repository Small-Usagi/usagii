import { describe, expect, test } from 'bun:test';
import type { PreviewTabEvent, PreviewTabSnapshot } from '@usagii/shared';
import {
  createTauriPreviewIpc,
  type PreviewBrokerStatusSnapshot,
  PreviewIpcError,
  type PreviewIpcPort,
  type PreviewRuntimeCapabilities,
  type TauriInvokeFn,
  type TauriListenFn,
} from '../src/lib/preview-ipc';
import { createPreviewTabSession } from '../src/lib/preview-tab-session';
import { createRecordingPreviewTabIpc } from './fixtures/preview-ipc-tabs';

function snapshot(tabId: string, url = 'https://example.test/'): PreviewTabSnapshot {
  return {
    tabId,
    label: tabId,
    url,
    title: 'Example',
    faviconUrl: null,
    generation: 0,
    loading: false,
    canGoBack: false,
    canGoForward: false,
  };
}

function requireTabIpc(port: PreviewIpcPort) {
  const { listTabs, openTab, closeTab, switchTab, setZoom, setTheme, subscribeTabEvents } = port;
  if (
    !listTabs ||
    !openTab ||
    !closeTab ||
    !switchTab ||
    !setZoom ||
    !setTheme ||
    !subscribeTabEvents
  ) {
    throw new Error('Recording IPC is missing required preview tab commands');
  }
  return { ...port, listTabs, openTab, closeTab, switchTab, setZoom, setTheme, subscribeTabEvents };
}

type Args = Record<string, unknown> | undefined;

function recordingInvoke(respond: (cmd: string) => unknown = () => undefined) {
  const calls: Array<{ cmd: string; args: Args }> = [];
  const invoke: TauriInvokeFn = async <T>(cmd: string, args?: Record<string, unknown>) => {
    calls.push({ cmd, args });
    return respond(cmd) as T;
  };
  return { calls, invoke };
}

const sampleTab = snapshot('preview-1', 'https://example.com/');
const bounds = { x: 20, y: 40, width: 800, height: 600 };
const brokerStatus: PreviewBrokerStatusSnapshot = {
  targetId: 'preview',
  kind: 'isolated_webview2',
  url: sampleTab.url,
  isolationVerdict: 'proven',
  certificationKind: 'isolated_webview2_brokered',
  isWebView2Certification: true,
  isRealDeviceCertification: false,
  attachedBy: null,
  navigationGeneration: 1,
};

describe('preview IPC error codes and normalization', () => {
  test.each(['find_unsupported', 'unsupported'])('keeps the preview IPC code %s', (code) => {
    expect(new PreviewIpcError(code).code).toBe(code);
  });

  test('maps an unknown preview IPC code to operation_failed', () => {
    expect(new PreviewIpcError('unknown_preview_code').code).toBe('operation_failed');
  });

  test('normalizes invoke rejections to code-only PreviewIpcError without leaking raw detail', async () => {
    const secretDetail = 'C:\\Users\\demo\\secret\\webview.dll failed with token=abc123';
    const cases: ReadonlyArray<readonly [unknown, string]> = [
      [{ code: 'find_unsupported', message: secretDetail }, 'find_unsupported'],
      [{ code: 'favicon_unsupported', message: secretDetail }, 'favicon_unsupported'],
      [{ code: 'theme_unsupported', message: secretDetail }, 'theme_unsupported'],
      [{ code: 'unsupported', message: secretDetail }, 'unsupported'],
      [{ code: 'forbidden_target', message: secretDetail }, 'forbidden_target'],
      [{ code: 'invalid_url', message: secretDetail }, 'invalid_url'],
      [{ code: 'user_action_required', message: secretDetail }, 'user_action_required'],
      [{ code: 'invalid_color_scheme', message: secretDetail }, 'invalid_color_scheme'],
      [{ code: 'unknown_target', message: secretDetail }, 'unknown_target'],
      ['automation_blocked', 'isolation_blocked'],
      [{ code: 'new_backend_code', message: secretDetail }, 'operation_failed'],
      [secretDetail, 'operation_failed'],
      [new Error(secretDetail), 'operation_failed'],
    ];

    for (const [rejection, expectedCode] of cases) {
      const { calls, invoke } = recordingInvoke(() => {
        throw rejection;
      });
      const ipc = createTauriPreviewIpc(invoke);
      const err: unknown = await ipc.reload?.(sampleTab.tabId).catch((cause: unknown) => cause);

      expect(err).toBeInstanceOf(PreviewIpcError);
      expect(err).toMatchObject({ code: expectedCode, message: expectedCode });
      expect((err as PreviewIpcError).message).not.toContain('secret');
      expect(calls).toStrictEqual([{ cmd: 'tab_reload', args: { tabId: sampleTab.tabId } }]);
    }
  });
});

describe('preview IPC transport & optional argument variants', () => {
  test('handles optional-argument variants for openTab, find, setTheme, and pre-tab commands', async () => {
    const { calls, invoke } = recordingInvoke((cmd) => {
      if (cmd === 'tab_open') return sampleTab;
      if (['preview_broker_status', 'preview_open', 'preview_navigate'].includes(cmd)) {
        return brokerStatus;
      }
      return undefined;
    });
    const ipc = createTauriPreviewIpc(invoke);

    await ipc.openTab?.();
    await ipc.find?.('preview-1', 'needle', { matchCase: true, backwards: true });
    await ipc.setTheme?.('light');
    await ipc.setTheme?.('dark');
    await ipc.setTheme?.('system');
    expect(await ipc.openPreview(sampleTab.url)).toStrictEqual(brokerStatus);
    expect(await ipc.openPreview(sampleTab.url, bounds)).toStrictEqual(brokerStatus);
    expect(await ipc.navigate(sampleTab.url)).toStrictEqual(brokerStatus);
    expect(await ipc.navigate(sampleTab.url, bounds)).toStrictEqual(brokerStatus);
    expect(ipc.captureFrozenFrame).toBeUndefined();
    expect(ipc.sendAnnotation).toBeUndefined();

    expect(calls).toStrictEqual([
      { cmd: 'tab_open', args: undefined },
      {
        cmd: 'tab_find',
        args: { tabId: 'preview-1', text: 'needle', opts: { matchCase: true, backwards: true } },
      },
      { cmd: 'tab_set_color_scheme', args: { scheme: 'light' } },
      { cmd: 'tab_set_color_scheme', args: { scheme: 'dark' } },
      { cmd: 'tab_set_color_scheme', args: { scheme: 'system' } },
      { cmd: 'preview_open', args: { url: sampleTab.url } },
      { cmd: 'preview_open', args: { url: sampleTab.url, bounds } },
      { cmd: 'preview_navigate', args: { url: sampleTab.url } },
      { cmd: 'preview_navigate', args: { url: sampleTab.url, bounds } },
    ]);
  });

  test('delivers only schema-valid tab events and detaches the listener on unsubscribe', async () => {
    const channel = 'preview-tab-event';
    const channels: string[] = [];
    const listeners = new Set<(event: { event: string; id: number; payload: unknown }) => void>();
    let unlistenCalls = 0;
    const listen: TauriListenFn = async <T>(
      eventName: string,
      handler: (event: { event: string; id: number; payload: T }) => void,
    ) => {
      channels.push(eventName);
      const listener = (event: { event: string; id: number; payload: unknown }) =>
        handler(event as { event: string; id: number; payload: T });
      listeners.add(listener);
      return () => {
        unlistenCalls += 1;
        listeners.delete(listener);
      };
    };
    const emit = (payload: unknown) => {
      for (const listener of listeners) listener({ event: channel, id: 1, payload });
    };
    const { calls, invoke } = recordingInvoke();
    const ipc = createTauriPreviewIpc(invoke, listen);
    const received: PreviewTabEvent[] = [];
    const unsubscribe = await ipc.subscribeTabEvents?.((event) => received.push(event));

    expect(channels).toStrictEqual([channel]);
    expect(typeof unsubscribe).toBe('function');

    const titleEvent: PreviewTabEvent = {
      tabId: sampleTab.tabId,
      navigationGeneration: 2,
      kind: 'title_changed',
      title: 'Example',
    };
    const historyEvent: PreviewTabEvent = {
      tabId: sampleTab.tabId,
      navigationGeneration: 2,
      kind: 'history_changed',
      canGoBack: true,
      canGoForward: false,
    };
    emit(null);
    emit({ kind: 'title_changed', title: 'Missing envelope fields' });
    emit({ ...titleEvent, navigationGeneration: '2' });
    emit({ ...titleEvent, tabId: 7 });
    emit({ ...titleEvent, kind: 'unknown' });
    emit(titleEvent);
    emit({ ...titleEvent, title: 7 });
    emit({ ...historyEvent, canGoBack: 'yes' });
    emit(historyEvent);
    expect(received).toStrictEqual([titleEvent, historyEvent]);

    unsubscribe?.();
    emit({ ...titleEvent, title: 'After unsubscribe' });
    expect(unlistenCalls).toBe(1);
    expect(received).toStrictEqual([titleEvent, historyEvent]);
    expect(calls).toStrictEqual([]);
  });

  test('never emits devtools or capability probe for main or non-preview labels', async () => {
    const { calls, invoke } = recordingInvoke();
    const ipc = createTauriPreviewIpc(invoke);

    for (const forbidden of ['main', 'preview', '*', '', 'preview-a', 'preview.0']) {
      const devtoolsErr = await ipc.openDevtools?.(forbidden).catch((e: unknown) => e);
      expect(devtoolsErr).toBeInstanceOf(PreviewIpcError);
      expect((devtoolsErr as PreviewIpcError).code).toBe('forbidden_target');

      const capErr = await ipc.getTabCapabilities?.(forbidden).catch((e: unknown) => e);
      expect(capErr).toBeInstanceOf(PreviewIpcError);
      expect((capErr as PreviewIpcError).code).toBe('forbidden_target');
    }

    expect(calls).toEqual([]);
  });

  test('exposes explicit unsupported runtime state for favicon/theme/find on older runtimes', async () => {
    const olderRuntime: PreviewRuntimeCapabilities = {
      favicon: 'unsupported',
      theme: 'unsupported',
      find: 'unsupported',
    };
    const ipc = createTauriPreviewIpc(async <T>(cmd: string) => {
      if (cmd === 'tab_runtime_capabilities') return olderRuntime as T;
      if (cmd === 'tab_find') throw { code: 'find_unsupported' };
      throw { code: 'unsupported' };
    });

    expect(await ipc.getTabCapabilities?.('preview-0')).toEqual(olderRuntime);
    const findErr = await ipc.find?.('preview-0', 'needle', { matchCase: false }).catch((e) => e);
    expect(findErr).toBeInstanceOf(PreviewIpcError);
    expect((findErr as PreviewIpcError).code).toBe('find_unsupported');
  });
});

describe('preview tool wiring in tab session', () => {
  test('surfaces find_unsupported in the tab session when the IPC port rejects find', async () => {
    const tab = snapshot('preview-1', 'https://example.test');
    const { port } = createRecordingPreviewTabIpc(({ cmd }) => {
      if (cmd === 'tab_list') return { tabs: [tab], activeTabId: tab.tabId };
      if (cmd === 'tab_find') throw { code: 'find_unsupported' };
      return undefined;
    });
    const session = createPreviewTabSession({ ipc: requireTabIpc(port) });
    try {
      await session.loadTabs();
      expect(await session.find('Example', { matchCase: false })).toBe(false);
      expect(session.errorCode()).toBe('find_unsupported');
    } finally {
      session.dispose();
    }
  });

  test('tool commands and broker status track the active tab after a switch', async () => {
    const first = snapshot('preview-0', 'https://example.test/first');
    const second = snapshot('preview-1', 'https://example.test/second');
    const { port, calls } = createRecordingPreviewTabIpc(({ cmd }) => {
      if (cmd === 'tab_list') return { tabs: [first, second], activeTabId: first.tabId };
      if (cmd === 'preview_broker_status') {
        return {
          ...brokerStatus,
          targetId: 'preview-1',
          url: second.url,
          isWebView2Certification: false,
          navigationGeneration: 2,
        };
      }
      return undefined;
    });
    const session = createPreviewTabSession({ ipc: requireTabIpc(port) });
    try {
      await session.loadTabs();
      expect(await session.switchTab('preview-1')).toBe(true);
      expect(await session.openDevtools()).toBe(true);
      expect(await session.find('needle', { matchCase: false })).toBe(true);
      expect(await session.hardReload()).toBe(true);
      expect(await session.setZoom('preview-1', 1.5)).toBe(true);
      const status = await port.getStatus();
      expect(status.targetId).toBe('preview-1');

      expect(calls).toContainEqual({ cmd: 'tab_switch', args: { tabId: 'preview-1' } });
      expect(calls).toContainEqual({ cmd: 'tab_open_devtools', args: { tabId: 'preview-1' } });
      expect(calls).toContainEqual({
        cmd: 'tab_find',
        args: { tabId: 'preview-1', text: 'needle', opts: { matchCase: false } },
      });
      expect(calls).toContainEqual({ cmd: 'tab_hard_reload', args: { tabId: 'preview-1' } });
      expect(calls).toContainEqual({
        cmd: 'tab_set_zoom',
        args: { tabId: 'preview-1', factor: 1.5 },
      });
    } finally {
      session.dispose();
    }
  });
});
