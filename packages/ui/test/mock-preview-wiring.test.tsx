import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import {
  DEFAULT_APPEARANCE_SETTINGS,
  encodeMessage,
  type Message,
  PROTOCOL_VERSION,
  type PreviewTabSnapshot,
} from '@usagii/shared';
import { flush } from 'solid-js';
import { AppShell, createNoopChatIpc } from '../src/AppShell';
import { Timeline } from '../src/components/chat/Timeline';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import { createI18n } from '../src/i18n/catalog';
import type { ChatSession, HydratedTurn } from '../src/lib/chat-session';
import {
  type ChatSessionIpc,
  createEngineIpc,
  GENUI_FRAME_EVENT,
  type PayloadOf,
} from '../src/lib/engine-ipc';
import {
  createMockPreviewController,
  resolveMockPreviewUrl,
} from '../src/lib/mock-preview-controller';
import type { PreviewIpcPort } from '../src/lib/preview-ipc';
import { createMemoryLayoutStorage } from '../src/lib/workspace-layout';

const mountedThemeRoots: HTMLElement[] = [];

afterEach(() => {
  cleanup();
  for (const root of mountedThemeRoots.splice(0)) root.remove();
});

describe('engine-ipc subscribeMockPreview dedupe', () => {
  test('delivers each open_mock_preview envelope id once even when both sockets push it', async () => {
    let handler: ((payload: unknown) => void) | undefined;
    const ipc = createEngineIpc(
      async () => undefined,
      async (event, cb) => {
        if (event === GENUI_FRAME_EVENT) handler = cb;
        return () => {
          handler = undefined;
        };
      },
    );
    const received: string[] = [];
    const unsubscribe = ipc.subscribeMockPreview?.((payload) => {
      received.push(`${payload.threadId}:${payload.filePath}`);
    });
    await Promise.resolve();
    expect(handler).toBeDefined();

    const frame = (id: string, filePath: string): string =>
      encodeMessage({
        v: PROTOCOL_VERSION,
        id,
        type: 'open_mock_preview',
        payload: {
          threadId: '11111111-1111-4111-8111-111111111111',
          turnId: '22222222-2222-4222-8222-222222222222',
          url: 'http://127.0.0.1:45123/w/wt-abc/mocks/landing.html',
          title: 'Landing Page',
          filePath,
        },
      } as Message);

    const first = frame('push-1', '.usagii/mocks/a.html');
    handler?.(first);
    handler?.(first);
    handler?.(frame('push-2', '.usagii/mocks/b.html'));
    handler?.(frame('push-2', '.usagii/mocks/b.html'));

    expect(received).toEqual([
      '11111111-1111-4111-8111-111111111111:.usagii/mocks/a.html',
      '11111111-1111-4111-8111-111111111111:.usagii/mocks/b.html',
    ]);
    unsubscribe?.();
  });
});

describe('mock preview receipt URL re-homing', () => {
  test('replaces the origin while keeping the opaque worktree path, query and hash', () => {
    expect(
      resolveMockPreviewUrl(
        'http://127.0.0.1:45123/w/wt-abc/mocks/landing.html?x=1#top',
        'http://127.0.0.1:51234',
      ),
    ).toBe('http://127.0.0.1:51234/w/wt-abc/mocks/landing.html?x=1#top');
    expect(resolveMockPreviewUrl('http://127.0.0.1:45123/w/wt-abc/mocks/landing.html', null)).toBe(
      'http://127.0.0.1:45123/w/wt-abc/mocks/landing.html',
    );
    expect(resolveMockPreviewUrl('not a url', 'http://127.0.0.1:51234')).toBe('not a url');
  });

  test('controller tracks server.ready origin changes and requestServerBaseUrl refreshes it', async () => {
    let pushReady: ((payload: PayloadOf<'mock_preview.server.ready'>) => void) | undefined;
    let pushPreview: ((payload: PayloadOf<'open_mock_preview'>) => void) | undefined;
    let serverCalls = 0;
    const controller = createMockPreviewController({
      ipc: {
        subscribeMockPreview: (listener) => {
          pushPreview = listener;
          return () => {
            pushPreview = undefined;
          };
        },
        subscribeMockPreviewServer: (listener) => {
          pushReady = listener;
          return () => {
            pushReady = undefined;
          };
        },
        getMockPreviewServer: async () => {
          serverCalls += 1;
          return { baseUrl: `http://127.0.0.1:${52000 + serverCalls}` };
        },
      },
      getActiveThreadId: () => 'thread-1',
      onOpenInRightSplit: () => undefined,
    });

    pushPreview?.({
      threadId: 'thread-1',
      turnId: 'turn-1',
      url: 'http://127.0.0.1:45123/w/wt-abc/mocks/landing.html',
      title: 'Landing Page',
      filePath: '.usagii/mocks/landing.html',
    });
    expect(controller.baseUrl()).toBe('http://127.0.0.1:45123');

    pushReady?.({ baseUrl: 'http://127.0.0.1:50000' });
    expect(controller.baseUrl()).toBe('http://127.0.0.1:50000');
    const receipt = controller.receiptsForTurn('thread-1', 'turn-1')[0];
    expect(receipt).toBeDefined();
    expect(resolveMockPreviewUrl(receipt?.url ?? '', controller.baseUrl())).toBe(
      'http://127.0.0.1:50000/w/wt-abc/mocks/landing.html',
    );

    expect(await controller.requestServerBaseUrl()).toBe('http://127.0.0.1:52001');
    expect(await controller.requestServerBaseUrl()).toBe('http://127.0.0.1:52002');
    expect(controller.baseUrl()).toBe('http://127.0.0.1:52002');
    controller.dispose();
  });

  test('Timeline receipt click resolves against the current base URL and keeps the worktree path', () => {
    const turn: HydratedTurn = {
      turnId: 'turn-1',
      presetId: 'builder',
      presetVersion: 1,
      route: 'acp',
      harnessId: 'opencode',
      model: 'sonnet',
      effort: 'default',
      permission: 'ask',
      prompt: 'Build a landing page',
      parts: [{ ordinal: 0, kind: 'text', text: 'Build a landing page' }],
      assistantText: 'Done.',
      thoughtText: '',
      tools: [],
      activity: [],
      plan: [],
      approvals: [],
      handoffs: [],
      unknownVariants: [],
      status: 'completed',
      reason: 'done',
      needsReview: false,
      lastSeq: '1',
      byteEnd: 0,
      startedAt: 1_700_000_000_000,
      endedAt: 1_700_000_000_500,
    };
    const session = {
      harnesses: () => [],
      modelsByHarness: () => ({}),
      threads: () => [],
      threadFilter: () => 'active',
      activeThreadId: () => 'thread-1',
      activeThread: () => ({
        threadId: 'thread-1',
        title: 'Test Thread',
        archived: false,
        pinned: false,
        turns: [turn],
      }),
      streamingTextByTurn: () => ({}),
      pendingApprovals: () => [],
      checklistItems: () => [],
      checklistStale: () => false,
      highlightedAnchor: () => null,
      savedNotes: () => [],
      sideChat: () => [],
      thumbsUp: () => ({}),
      setThreadFilter: async () => {},
      createThread: async () => 'thread-1',
      openThread: async () => {},
      setThreadArchived: async () => {},
      setThreadPinned: async () => {},
      sendTurn: async () => null,
      stopTurn: async () => {},
      retryTurn: async () => {},
      respondToApproval: async () => {},
      toggleChecklistItem: async () => {},
      refreshChecklist: async () => {},
      commentOnPassage: () => {},
      openSideChat: () => {},
      addPassageToNotes: () => {},
      togglePassageThumbsUp: () => {},
      highlightAnchor: () => {},
      splitFromTurn: async () => {},
      promoteSideChat: async () => {},
      discardSideChat: async () => {},
      clearError: () => {},
      error: () => null,
      directRouteConfigured: () => false,
      setOpenRouterKey: async () => false,
      removeOpenRouterKey: async () => {},
      setPreset: () => {},
      selectedPreset: () => 'builder',
    } as unknown as ChatSession;
    const opened: Array<{ url: string; title: string }> = [];

    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <Timeline
          session={session}
          mockPreviewBaseUrl="http://127.0.0.1:51234"
          mockPreviewReceiptsForTurn={() => [
            {
              threadId: 'thread-1',
              turnId: 'turn-1',
              url: 'http://127.0.0.1:45123/w/wt-abc/mocks/landing.html?x=1',
              title: 'Landing Page',
              filePath: '.usagii/mocks/landing.html',
            },
          ]}
          onOpenMockPreview={(url, title) => opened.push({ url, title })}
        />
      </PrimitiveI18nProvider>
    ));

    fireEvent.click(view.getByRole('button', { name: 'Open mock preview Landing Page' }));
    expect(opened).toEqual([
      {
        url: 'http://127.0.0.1:51234/w/wt-abc/mocks/landing.html?x=1',
        title: 'Landing Page',
      },
    ]);
  });
});

function makeTab(tabId: string, url: string): PreviewTabSnapshot {
  return {
    tabId,
    label: tabId,
    url,
    title: '',
    faviconUrl: null,
    generation: 0,
    loading: false,
    canGoBack: false,
    canGoForward: false,
  };
}

function makePreviewIpc(overrides: Partial<PreviewIpcPort> = {}): PreviewIpcPort {
  const snapshot = {
    targetId: 'preview',
    kind: 'isolated_webview2' as const,
    url: 'http://127.0.0.1:4173/',
    isolationVerdict: 'proven' as const,
    certificationKind: 'isolated_webview2_brokered' as const,
    isWebView2Certification: false,
    isRealDeviceCertification: false,
    attachedBy: null,
    navigationGeneration: 1,
  };
  return {
    getStatus: async () => snapshot,
    openPreview: async () => snapshot,
    navigate: async () => snapshot,
    setVisibility: async () => {},
    focusPreview: async () => {},
    listTabs: async () => ({ tabs: [], activeTabId: null }),
    subscribeTabEvents: () => () => {},
    ...overrides,
  };
}

function mountShell(overrides: { chatIpc?: ChatSessionIpc; previewIpc?: PreviewIpcPort }) {
  const appearance = { settings: DEFAULT_APPEARANCE_SETTINGS, themes: [] };
  const themeRoot = document.createElement('div');
  document.body.appendChild(themeRoot);
  mountedThemeRoots.push(themeRoot);
  const view = render(() => (
    <AppShell
      ipc={{
        attach: async () => ({
          pid: 1,
          engineVersion: '0.1.0',
          reattached: false,
          pipeName: 'test',
        }),
        getAppearance: async () => appearance,
        updateSettings: async (settings) => ({ ...appearance, settings }),
        scanThemes: async () => [],
        importTheme: async () => {
          throw new Error('unused');
        },
      }}
      {...(overrides.chatIpc ? { chatIpc: overrides.chatIpc } : {})}
      {...(overrides.previewIpc ? { previewIpc: overrides.previewIpc } : {})}
      layoutStorage={createMemoryLayoutStorage()}
      mediaPort={{
        matchMedia: (media) => ({
          media,
          matches: false,
          addEventListener: () => {},
          removeEventListener: () => {},
        }),
      }}
      pickFile={async () => null}
      themeRoot={themeRoot}
      locale="en"
    />
  ));
  return { view, themeRoot };
}

describe('AppShell mock preview wiring', () => {
  test('requests the mock preview server base URL once the engine connection is ready and keeps the subscription', async () => {
    let serverCalls = 0;
    let pushReady: ((payload: PayloadOf<'mock_preview.server.ready'>) => void) | undefined;
    const chatIpc: ChatSessionIpc = {
      ...createNoopChatIpc(),
      getMockPreviewServer: async () => {
        serverCalls += 1;
        return { baseUrl: 'http://127.0.0.1:51234' };
      },
      subscribeMockPreviewServer: (listener) => {
        pushReady = listener;
        return () => {
          pushReady = undefined;
        };
      },
    };

    const { view } = mountShell({ chatIpc });
    await waitFor(() => expect(serverCalls).toBe(1));
    expect(pushReady).toBeDefined();
    view.unmount();
  });

  test('opens a mock preview through the pane tab session alone when tab previews are available', async () => {
    const threadId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const turnId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    let pushMockPreview: ((payload: PayloadOf<'open_mock_preview'>) => void) | undefined;
    let openedThread = false;
    let activeThreadReady = false;
    const openTabCalls: string[] = [];
    const previewNavigateCalls: string[] = [];
    const previewOpenCalls: string[] = [];
    const chatIpc: ChatSessionIpc = {
      ...createNoopChatIpc(),
      listThreads: async () => ({
        items: [
          {
            threadId,
            title: 'Mock Thread',
            archived: false,
            pinned: false,
            activeTurnId: null,
            lastSeq: '1',
            updatedAt: 1000,
          },
        ],
        nextCursor: null,
      }),
      openThread: async (id) => {
        openedThread = true;
        return {
          threadId: id,
          title: 'Mock Thread',
          archived: false,
          pinned: false,
          rows: [],
          nextAfterSeq: null,
        };
      },
      readAttachment: async (id, refId) => {
        activeThreadReady = true;
        return { threadId: id, refId, granted: false };
      },
      subscribeMockPreview: (listener) => {
        pushMockPreview = listener;
        return () => {
          pushMockPreview = undefined;
        };
      },
    };
    const previewIpc = makePreviewIpc({
      openTab: async (url) => {
        openTabCalls.push(url ?? '');
        return makeTab('preview-1', url ?? '');
      },
      navigateTab: async () => {},
      openPreview: async (url) => {
        previewOpenCalls.push(url);
        return {
          targetId: 'preview',
          kind: 'isolated_webview2',
          url,
          isolationVerdict: 'proven',
          certificationKind: 'isolated_webview2_brokered',
          isWebView2Certification: false,
          isRealDeviceCertification: false,
          attachedBy: null,
          navigationGeneration: 1,
        };
      },
      navigate: async (url) => {
        previewNavigateCalls.push(url);
        return {
          targetId: 'preview',
          kind: 'isolated_webview2',
          url,
          isolationVerdict: 'proven',
          certificationKind: 'isolated_webview2_brokered',
          isWebView2Certification: false,
          isRealDeviceCertification: false,
          attachedBy: null,
          navigationGeneration: 1,
        };
      },
    });

    const { view } = mountShell({ chatIpc, previewIpc });
    await waitFor(() => expect(pushMockPreview).toBeDefined());
    await waitFor(() => expect(openedThread).toBe(true));
    await waitFor(() => expect(activeThreadReady).toBe(true));
    await flush();
    pushMockPreview?.({
      threadId,
      turnId,
      url: 'http://127.0.0.1:45123/w/wt-abc/mocks/landing.html',
      title: 'Landing Page',
      filePath: '.usagii/mocks/landing.html',
    });
    await waitFor(() =>
      expect(openTabCalls).toContain('http://127.0.0.1:45123/w/wt-abc/mocks/landing.html'),
    );
    expect(previewOpenCalls).toEqual([]);
    expect(previewNavigateCalls).toEqual([]);
    view.unmount();
  });
});
