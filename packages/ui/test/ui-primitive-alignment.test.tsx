import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor, within } from '@solidjs/testing-library';
import type { PendingApprovalItem } from '@usagii/shared';
import { Timeline } from '../src/components/chat/Timeline';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import { registerDefaultChatInlineBlocks } from '../src/features/chat/ChatInlineBlocks';
import { FileExplorerPane } from '../src/features/explorer/FileExplorerPane';
import { InspectorContent, type InspectorSubagentItem } from '../src/features/inspector';
import { registerJitInstallBlock } from '../src/features/tools/JitInstallCard';
import { createI18n } from '../src/i18n/catalog';
import type { ChatSession, HydratedTurn } from '../src/lib/chat-session';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';
import type { WorkspaceSession } from '../src/lib/workspace-session';
import {
  BottomDrawerHost,
  type BottomDrawerTabState,
  MAX_RIGHT_PANES,
  type RightPaneColumnState,
  RightSplitHost,
  resetModalOverlayState,
} from '../src/primitives';
import { createBottomPaneRegistry } from '../src/registries/bottomPaneRegistry';
import { createInlineBlockRegistry } from '../src/registries/inlineBlockRegistry';
import { createRightPaneRegistry } from '../src/registries/rightPaneRegistry';

function makeTurn(index: number, overrides: Partial<HydratedTurn> = {}): HydratedTurn {
  return {
    turnId: `turn-${index}`,
    presetId: 'builder',
    presetVersion: 1,
    route: 'acp',
    harnessId: 'opencode',
    model: 'sonnet',
    effort: 'default',
    permission: 'ask',
    prompt: `User prompt ${index}`,
    parts: [{ ordinal: 0, kind: 'text', text: `User prompt ${index}` }],
    assistantText: `Assistant response number ${index}`,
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
    startedAt: 1_700_000_000_000 + index * 1000,
    endedAt: 1_700_000_000_500 + index * 1000,
    ...overrides,
  };
}

function makeFakeChatSession(options: {
  turns: readonly HydratedTurn[];
  pendingApprovals?: readonly PendingApprovalItem[];
  onRespondApproval?: (requestId: string, decision: string) => void;
}): ChatSession {
  const noop = () => {};
  const asyncNoop = async () => {};
  return {
    harnesses: () => [
      {
        harnessId: 'opencode',
        displayName: 'OpenCode',
        availability: 'available',
        blocker: null,
        verifiedVersion: '2.1.0',
        enforceableReadOnly: true,
        isCustom: false,
        supportsModel: false,
        supportsEffort: false,
        customEndpointStyles: [],
      },
    ],
    modelsByHarness: () => ({}),
    threads: () => [],
    threadFilter: () => 'active',
    activeThreadId: () => 'thread-1',
    activeThread: () => ({
      threadId: 'thread-1',
      title: 'Test Thread',
      archived: false,
      pinned: false,
      turns: options.turns,
    }),
    streamingTextByTurn: () => ({}),
    pendingApprovals: () => options.pendingApprovals ?? [],
    checklistItems: () => [],
    checklistStale: () => false,
    highlightedAnchor: () => null,
    savedNotes: () => [],
    sideChat: () => [],
    thumbsUp: () => ({}),
    setThreadFilter: asyncNoop,
    createThread: async () => 'thread-1',
    openThread: asyncNoop,
    setThreadArchived: asyncNoop,
    setThreadPinned: asyncNoop,
    sendTurn: async () => null,
    stopTurn: asyncNoop,
    retryTurn: asyncNoop,
    respondToApproval: async (requestId: string, decision: string) => {
      options.onRespondApproval?.(requestId, decision);
    },
    toggleChecklistItem: asyncNoop,
    refreshChecklist: asyncNoop,
    commentOnPassage: noop,
    openSideChat: noop,
    addPassageToNotes: noop,
    togglePassageThumbsUp: noop,
    highlightAnchor: noop,
    splitFromTurn: asyncNoop,
    promoteSideChat: asyncNoop,
    discardSideChat: noop,
    clearError: noop,
    error: () => null,
    directRouteConfigured: () => false,
    setOpenRouterKey: async () => false,
    removeOpenRouterKey: asyncNoop,
    setPreset: noop,
    selectedPreset: () => 'builder',
  } as unknown as ChatSession;
}

describe('UI Primitive & Registry Alignment', () => {
  afterEach(() => {
    resetModalOverlayState();
    cleanup();
  });

  test('Timeline collapses long user prompts with or without hydrated parts', () => {
    const longText = 'Long user prompt. '.repeat(20).trim();
    const mixedText = 'One\nTwo\nThree\nFour\nFive';
    const image = {
      kind: 'image',
      digest: 'a'.repeat(64),
      mediaType: 'image/png',
      width: 1,
      height: 1,
      label: 'diagram.png',
    } as const;
    const session = makeFakeChatSession({
      turns: [
        makeTurn(1, { prompt: longText, parts: [{ ordinal: 0, kind: 'text', text: longText }] }),
        makeTurn(2, {
          prompt: `${mixedText}[image: diagram.png]After`,
          parts: [
            { ordinal: 0, kind: 'text', text: mixedText },
            { ordinal: 1, ...image },
            { ordinal: 2, kind: 'text', text: 'After' },
          ],
        }),
        makeTurn(3, { prompt: longText, parts: [] }),
        makeTurn(4),
        makeTurn(5, {
          prompt: `[image: ${longText}]`,
          parts: [{ ordinal: 0, ...image, label: longText }],
        }),
      ],
    });
    const [collapse, setCollapse] = createSignal(true);
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <Timeline session={session} collapseLongUserMessages={collapse()} />
      </PrimitiveI18nProvider>
    ));
    const bubble = (turn: number): HTMLElement => {
      const el = view.container.querySelector(
        `[data-turn-id="turn-${turn}"] .ura-chat-user-bubble`,
      );
      if (!(el instanceof HTMLElement)) throw new Error(`Missing bubble for turn ${turn}`);
      return el;
    };
    const collapsed = (turn: number) => bubble(turn).querySelector('.ura-chat-user-collapsed');
    const disclosureState = (turn: number) => ({
      collapsed: collapsed(turn) !== null,
      showMore: within(bubble(turn)).queryByRole('button', { name: 'Show more' }) !== null,
    });

    expect(bubble(1).textContent).toContain(longText);
    expect({
      textPart: disclosureState(1),
      mixedParts: disclosureState(2),
      legacyPrompt: disclosureState(3),
    }).toEqual({
      textPart: { collapsed: true, showMore: true },
      mixedParts: { collapsed: true, showMore: true },
      legacyPrompt: { collapsed: true, showMore: true },
    });
    expect(within(bubble(4)).queryByRole('button', { name: 'Show more' })).toBeNull();
    expect(within(bubble(5)).queryByRole('button', { name: 'Show more' })).toBeNull();

    const mixed = within(bubble(2));
    fireEvent.click(mixed.getByRole('button', { name: 'Show more' }));
    expect(collapsed(2)).toBeNull();
    expect(bubble(2).textContent).toContain(`${mixedText}[image: diagram.png]After`);
    expect(collapsed(1)).not.toBeNull();
    fireEvent.click(mixed.getByRole('button', { name: 'Show less' }));
    expect(collapsed(2)).not.toBeNull();

    setCollapse(false);
    expect(view.queryAllByRole('button', { name: 'Show more' })).toHaveLength(0);
    expect(view.container.querySelector('.ura-chat-user-collapsed')).toBeNull();
  });

  test('Timeline virtualizes 60-turn streams and dispatches inline blocks via InlineBlockHost', () => {
    const approvalDecisions: Array<{ id: string; decision: string }> = [];
    const customRegistry = createInlineBlockRegistry();
    registerDefaultChatInlineBlocks(customRegistry);
    registerJitInstallBlock(customRegistry, { onInstallAndContinue: async () => {} });

    const turns = Array.from({ length: 60 }, (_, i) =>
      makeTurn(
        i,
        i === 1
          ? {
              thoughtText: 'Evaluating file diffs',
              activity: [{ kind: 'thought', id: 'thought-1', text: 'Evaluating file diffs' }],
              tools: [
                {
                  toolCallId: 'tc-diff-1',
                  title: 'Patch Result',
                  toolKind: 'edit',
                  status: 'completed',
                  summary: '+12 -3 packages/ui/Timeline.tsx',
                  exitCode: 0,
                },
              ],
              approvals: [
                {
                  requestId: 'req-recorded-1',
                  toolCallId: 'tc-rec-1',
                  toolKey: 'shell.exec',
                  title: 'Run tests',
                  toolKind: 'exec',
                  decision: 'allow_once',
                },
              ],
            }
          : {},
      ),
    );

    const session = makeFakeChatSession({
      turns,
      pendingApprovals: [
        {
          requestId: 'req-pending-1',
          turnId: 'turn-0',
          toolCallId: 'tc-pending-1',
          toolKey: 'fs.write',
          title: 'Write configuration',
          toolKind: 'edit',
        },
      ],
      onRespondApproval: (id, decision) => approvalDecisions.push({ id, decision }),
    });

    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <Timeline session={session} inlineBlocks={customRegistry} />
      </PrimitiveI18nProvider>
    ));

    expect(view.container.querySelector('[data-virtualized-timeline="true"]')).toBeTruthy();
    const renderedArticles = view.container.querySelectorAll('article[data-turn-id]');
    expect(renderedArticles.length).toBeGreaterThan(0);
    expect(renderedArticles.length).toBeLessThan(60);

    const pendingHost = view.container.querySelector(
      '[data-inline-block-host="pending-approvals"][data-inline-block-kind="approval-gate"]',
    );
    expect(pendingHost?.querySelector('[data-pending-approval="req-pending-1"]')).toBeTruthy();
    fireEvent.click(within(pendingHost as HTMLElement).getByRole('button', { name: 'Allow once' }));
    expect(approvalDecisions).toEqual([{ id: 'req-pending-1', decision: 'allow_once' }]);

    expect(
      view.container.querySelector(
        '[data-inline-block-host="reasoning-turn-1"][data-inline-block-kind="reasoning-pill"]',
      ),
    ).toBeTruthy();
    const diffHost = view.container.querySelector(
      '[data-inline-block-host="tool-turn-1-tc-diff-1"][data-inline-block-kind="inline-diff"]',
    );
    expect(diffHost?.textContent).toContain('+12 -3 packages/ui/Timeline.tsx');
    expect(
      view.container.querySelector(
        '[data-inline-block-host="approval-turn-1-req-recorded-1"][data-inline-block-kind="approval-gate"]',
      ),
    ).toBeTruthy();
  });

  test('Timeline keeps an offscreen tool turn approval in the mounted gate until scrolled into view', () => {
    const approvalDecisions: Array<{ id: string; decision: string }> = [];
    const toolActivity = (index: number) => [
      {
        kind: 'tool' as const,
        id: `activity-${index}`,
        toolCallId: `tc-activity-${index}`,
        title: 'Run command',
        toolKind: 'exec',
        status: 'completed',
      },
    ];
    const turns = Array.from({ length: 60 }, (_, index) =>
      makeTurn(index, index === 1 || index === 49 ? { activity: toolActivity(index) } : {}),
    );
    const session = makeFakeChatSession({
      turns,
      pendingApprovals: [
        {
          requestId: 'req-mounted',
          turnId: 'turn-1',
          toolCallId: 'tc-mounted',
          toolKey: 'shell.exec',
          title: 'Approval on mounted turn',
          toolKind: 'exec',
        },
        {
          requestId: 'req-offscreen',
          turnId: 'turn-49',
          toolCallId: 'tc-offscreen',
          toolKey: 'fs.write',
          title: 'Approval on offscreen turn',
          toolKind: 'edit',
        },
      ],
      onRespondApproval: (id, decision) => approvalDecisions.push({ id, decision }),
    });
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <Timeline session={session} />
      </PrimitiveI18nProvider>
    ));

    const gate = (): HTMLElement | null =>
      view.container.querySelector<HTMLElement>(
        '[data-inline-block-host="pending-approvals"][data-inline-block-kind="approval-gate"]',
      );
    const reasoning = (turnId: string): HTMLElement | null =>
      view.container.querySelector<HTMLElement>(
        `[data-inline-block-host="reasoning-${turnId}"][data-inline-block-kind="reasoning-pill"]`,
      );
    const hasPending = (host: HTMLElement | null, requestId: string): boolean =>
      Boolean(host?.querySelector(`[data-pending-approval="${requestId}"]`));

    expect(view.container.querySelector('article[data-turn-id="turn-1"]')).not.toBeNull();
    expect(view.container.querySelector('article[data-turn-id="turn-49"]')).toBeNull();
    expect(hasPending(reasoning('turn-1'), 'req-mounted')).toBe(true);
    expect(hasPending(gate(), 'req-mounted')).toBe(false);
    expect(hasPending(gate(), 'req-offscreen')).toBe(true);

    const approvalGate = gate();
    if (!approvalGate) throw new Error('Missing pending approvals gate');
    fireEvent.click(within(approvalGate).getByRole('button', { name: 'Allow once' }));
    expect(approvalDecisions).toEqual([{ id: 'req-offscreen', decision: 'allow_once' }]);

    const feed = view.container.querySelector<HTMLElement>('.ura-chat-feed');
    if (!feed) throw new Error('Missing chat feed viewport');
    Object.defineProperties(feed, {
      scrollHeight: { value: 60 * 244, configurable: true },
      clientHeight: { value: 900, configurable: true },
    });
    feed.scrollTop = 49 * 244;
    fireEvent.scroll(feed);

    expect(view.container.querySelector('article[data-turn-id="turn-49"]')).not.toBeNull();
    expect(view.container.querySelector('article[data-turn-id="turn-1"]')).toBeNull();
    expect(hasPending(reasoning('turn-49'), 'req-offscreen')).toBe(true);
    expect(hasPending(gate(), 'req-offscreen')).toBe(false);
    expect(hasPending(gate(), 'req-mounted')).toBe(true);
  });

  test('Timeline prompt navigator renders 60 dots in its own viewport and hides for 1 turn or when disabled', () => {
    const turns = Array.from({ length: 60 }, (_, index) => makeTurn(index));
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <Timeline session={makeFakeChatSession({ turns })} />
      </PrimitiveI18nProvider>
    ));

    const navigator = view.getByRole('navigation', { name: 'Prompt navigator' });
    const dots = within(navigator).getAllByRole('button');
    expect(dots.map((dot) => dot.getAttribute('aria-label'))).toEqual(
      turns.map((_, index) => `Jump to prompt ${index + 1}`),
    );
    expect(dots[0]?.getAttribute('data-tooltip')).toBe('User prompt 0');
    expect(dots[59]?.getAttribute('data-tooltip')).toBe('User prompt 59');

    const chatFeed = view.container.querySelector('.ura-scrollbar-viewport.ura-chat-feed');
    const viewport = navigator.querySelector<HTMLElement>('.ura-scrollbar-viewport');
    if (!viewport) throw new Error('Missing prompt navigator viewport');
    expect(viewport).not.toBe(chatFeed);
    expect(within(viewport).getAllByRole('button')).toEqual(dots);
    view.unmount();

    for (const [turnCount, enabled] of [
      [1, true],
      [2, false],
    ] as const) {
      const hiddenView = render(() => (
        <PrimitiveI18nProvider i18n={createI18n('en')}>
          <Timeline
            session={makeFakeChatSession({
              turns: Array.from({ length: turnCount }, (_, i) => makeTurn(i)),
            })}
            promptNavigator={enabled}
          />
        </PrimitiveI18nProvider>
      ));
      expect(hiddenView.queryByRole('navigation', { name: 'Prompt navigator' })).toBeNull();
      hiddenView.unmount();
    }
  });

  test('Timeline exposes Jump to new output away from tail and renders inline error alert on auth_expired', () => {
    for (const promptNavigator of [true, false]) {
      const [streamingTextByTurn, setStreamingText] = createSignal<Record<string, string>>({});
      const session = {
        ...makeFakeChatSession({ turns: [makeTurn(0), makeTurn(1, { status: 'open' })] }),
        streamingTextByTurn,
      };
      const view = render(() => (
        <PrimitiveI18nProvider i18n={createI18n('en')}>
          <Timeline session={session} promptNavigator={promptNavigator} />
        </PrimitiveI18nProvider>
      ));
      const feed = view.container.querySelector<HTMLElement>('.ura-chat-feed');
      if (!feed) throw new Error('Missing chat feed');
      Object.defineProperties(feed, {
        scrollHeight: { value: 800 },
        clientHeight: { value: 100 },
      });
      feed.scrollTop = 200;
      fireEvent.scroll(feed);
      setStreamingText({ 'turn-1': 'New response' });

      fireEvent.click(view.getByRole('button', { name: 'Jump to new output' }));
      expect(feed.scrollTop).toBeGreaterThanOrEqual(700);
      setStreamingText({ 'turn-1': 'New response continues' });
      expect(view.queryByRole('button', { name: 'Jump to new output' })).toBeNull();
      view.unmount();
    }

    const errView = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <Timeline
          session={makeFakeChatSession({
            turns: [
              makeTurn(0, {
                status: 'stopped',
                needsReview: true,
                reason: 'interrupted',
                assistantText: '',
                errorCode: 'auth_expired',
                errorMessage:
                  'API key expired or invalid. Update your credentials in Settings → Providers.',
              }),
            ],
          })}
        />
      </PrimitiveI18nProvider>
    ));
    expect(errView.getByRole('alert').textContent).toContain('API key expired or invalid');
  });

  test('RightSplitHost mounts InspectorContent and FileExplorerPane at MAX_RIGHT_PANES and shares PaneTabBar with BottomDrawerHost', async () => {
    const toggledShortcuts: number[] = [];
    const openedDirs: string[] = [];
    const openedFiles: string[] = [];
    const [relPath, setRelPath] = createSignal('');
    const [preview, setPreview] = createSignal<{
      relPath: string;
      isBinary: boolean;
      truncated: boolean;
      content: string;
    } | null>(null);
    const subagents: InspectorSubagentItem[] = [
      {
        id: 'sub-1',
        name: 'Sonnet Reviewer',
        role: 'PR Reviewer',
        model: 'claude-sonnet',
        status: 'running',
      },
    ];
    const session = makeFakeChatSession({ turns: [makeTurn(0)] });
    const workspaceSession = {
      activeWorktreePath: () => 'C:/repo/usagii',
      explorerRelPath: relPath,
      explorerEntries: () => [
        { name: 'src', relPath: 'src', isDir: true, sizeBytes: 0 },
        { name: 'README.md', relPath: 'README.md', isDir: false, sizeBytes: 42 },
      ],
      previewFile: preview,
      openExplorerDir: async (next: string) => {
        openedDirs.push(next);
        setRelPath(next);
      },
      openExplorerFile: async (next: string) => {
        openedFiles.push(next);
        setPreview({ relPath: next, isBinary: false, truncated: false, content: '# usagii' });
      },
    } as unknown as WorkspaceSession;

    const rightRegistry = createRightPaneRegistry([
      {
        kind: 'context-inspector',
        label: 'Inspector',
        allowMultiple: false,
        component: () => <InspectorContent session={session} subagents={subagents} />,
      },
      {
        kind: 'file-explorer',
        label: 'Explorer',
        allowMultiple: false,
        component: () => <FileExplorerPane session={workspaceSession} />,
      },
      {
        kind: 'terminal',
        label: 'Terminal',
        allowMultiple: true,
        component: () => <div data-testid="right-terminal">Side Terminal</div>,
      },
    ]);
    const bottomRegistry = createBottomPaneRegistry([
      {
        kind: 'terminal',
        label: 'Bottom Terminal',
        allowMultiple: false,
        component: () => <div data-testid="bottom-terminal">Bottom Terminal View</div>,
      },
    ]);

    const [panes, setPanes] = createSignal<readonly RightPaneColumnState[]>([
      {
        id: 'pane-1',
        activeTabId: 't-insp',
        tabs: [{ id: 't-insp', kind: 'context-inspector', closable: true }],
      },
      {
        id: 'pane-2',
        activeTabId: 't-exp',
        tabs: [{ id: 't-exp', kind: 'file-explorer', closable: true }],
      },
      {
        id: 'pane-3',
        activeTabId: 't-term',
        tabs: [{ id: 't-term', kind: 'terminal', closable: true }],
      },
    ]);
    const [bottomOpen, setBottomOpen] = createSignal(true);
    const [bottomTabs, setBottomTabs] = createSignal<readonly BottomDrawerTabState[]>([
      { id: 'bt-1', kind: 'terminal', closable: true },
    ]);

    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <div>
          <RightSplitHost
            panes={panes()}
            registry={rightRegistry}
            onSelectTab={() => {}}
            onCloseTab={(paneId, tabId) =>
              setPanes((prev) =>
                prev
                  .slice(0, MAX_RIGHT_PANES)
                  .map((p) =>
                    p.id === paneId ? { ...p, tabs: p.tabs.filter((t) => t.id !== tabId) } : p,
                  ),
              )
            }
            onSpawnTab={() => {}}
            onSplitRight={() => {}}
          />
          <BottomDrawerHost
            open={bottomOpen()}
            tabs={bottomTabs()}
            activeTabId="bt-1"
            registry={bottomRegistry}
            onSelectTab={() => {}}
            onCloseTab={(tabId) => {
              setBottomTabs((prev) => prev.filter((t) => t.id !== tabId));
              setBottomOpen(false);
            }}
            onSpawnTab={() => {}}
            onToggleShortcut={() => toggledShortcuts.push(1)}
          />
        </div>
      </PrimitiveI18nProvider>
    ));

    expect(MAX_RIGHT_PANES).toBe(2);
    expect(view.container.querySelectorAll('[data-right-pane-id]')).toHaveLength(2);
    expect(view.queryByTestId('right-terminal')).toBeNull();
    expect(view.getByText('Sonnet Reviewer')).toBeTruthy();

    const subagentsToggle = view.getByRole('button', { name: /Subagents/i });
    expect(subagentsToggle.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(subagentsToggle);
    expect(subagentsToggle.getAttribute('aria-expanded')).toBe('false');

    expect(view.container.querySelector('[data-file-explorer-pane="true"]')).toBeTruthy();
    fireEvent.click(
      view.container.querySelector('[data-explorer-entry="src"]') as HTMLButtonElement,
    );
    expect(openedDirs).toEqual(['src']);
    fireEvent.click(
      view.container.querySelector('[data-explorer-entry="README.md"]') as HTMLButtonElement,
    );
    await waitFor(() => {
      expect(openedFiles).toEqual(['README.md']);
      expect(
        view.container.querySelector('[data-explorer-preview="README.md"]')?.textContent,
      ).toContain('# usagii');
    });

    fireEvent.click(
      view.container.querySelector(
        '[data-right-pane-id="pane-1"] [data-pane-more-trigger="true"]',
      ) as HTMLButtonElement,
    );
    expect(
      (view.container.querySelector('[data-split-right-trigger="true"]') as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    expect(view.getByTestId('bottom-terminal')).toBeTruthy();
    fireEvent.keyDown(
      view.container.querySelector('[data-bottom-drawer-host="true"]') as HTMLElement,
      { key: '`', ctrlKey: true },
    );
    expect(toggledShortcuts).toHaveLength(1);

    const pane2 = view.container.querySelector('[data-right-pane-id="pane-2"]') as HTMLElement;
    fireEvent.click(within(pane2).getByRole('button', { name: /close/i }));
    await waitFor(() => {
      expect(view.container.querySelectorAll('[data-right-pane-id]')).toHaveLength(1);
    });
  });
});
