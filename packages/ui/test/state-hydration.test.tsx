import { afterEach, describe, expect, test } from 'bun:test';
import { render } from '@solidjs/web';
import { type BootstrapSnapshot, STATE_SCHEMA_VERSION } from '@usagii/shared';
import { For, flush, Show } from 'solid-js';
import {
  createHydratedWorkspaceStore,
  extractLegacyLocalStorageSeed,
  type StatePersistenceTransport,
  StatePersister,
} from '../src/state';

function buildFixtureBootstrap(overrides?: {
  readonly bottomDrawerOpen?: boolean;
}): BootstrapSnapshot {
  return {
    schemaVersion: STATE_SCHEMA_VERSION,
    activeProfile: {
      id: 'work',
      name: 'Work',
      icon: 'briefcase',
      color: 'sky',
      isDefault: false,
      createdAt: 1_700_000_000_000,
    },
    profiles: [
      {
        id: 'default',
        name: 'Default',
        icon: 'user',
        color: 'honey',
        isDefault: true,
        createdAt: 1_700_000_000_000,
      },
      {
        id: 'work',
        name: 'Work',
        icon: 'briefcase',
        color: 'sky',
        isDefault: false,
        createdAt: 1_700_000_000_000,
      },
    ],
    mergedSettings: {
      defaultThreadScope: { value: 'profile', source: 'default' },
      theme: { value: 'dark', source: 'global' },
    },
    projects: [
      {
        id: 'ws-1',
        name: 'Usagii',
        rootPath: '/workspace/usagii',
        scope: 'profile',
        updatedAt: 1_700_000_001_000,
      },
    ],
    threads: [
      {
        id: 'thread-1',
        projectId: 'ws-1',
        title: 'Persistence Architecture',
        scope: 'profile',
        lastActiveProfileId: 'work',
        modelConfig: {
          harnessId: 'claude-code',
          providerId: 'anthropic',
          modelId: 'claude-sonnet-4-5',
          reasoningEffort: 'high',
          approvalMode: 'on-request',
        },
        updatedAt: 1_700_000_002_000,
      },
    ],
    uiState: {
      activeWorkspaceId: 'ws-1',
      activeThreadId: 'thread-1',
      sidebarOpen: true,
      sidebarWidth: 300,
      sidebarActiveDrawer: 'threads',
      sidebarFilter: 'needs_review',
      expandedProjectIds: ['ws-1'],
    },
    activeWorkspaceId: 'ws-1',
    workspaceLayout: {
      schemaVersion: STATE_SCHEMA_VERSION,
      workspaceId: 'ws-1',
      activePaneId: 'primary',
      columnWeights: [0.55, 0.45],
      panes: [
        {
          id: 'primary',
          role: 'primary',
          tabs: [
            {
              id: 'chat-1',
              kind: 'chat',
              title: 'Persistence Architecture',
              meta: { threadId: 'thread-1' },
            },
          ],
          activeTabId: 'chat-1',
        },
        {
          id: 'right-1',
          role: 'right',
          tabs: [
            {
              id: 'browser-active',
              kind: 'browser',
              title: 'Active Preview',
              meta: { url: 'http://localhost:3000' },
            },
            {
              id: 'browser-inactive',
              kind: 'browser',
              title: 'Inactive Docs',
              meta: { url: 'https://docs.example.com' },
            },
          ],
          activeTabId: 'browser-active',
        },
      ],
      bottomDrawer: {
        open: overrides?.bottomDrawerOpen ?? false,
        savedTerminalHeight: 260,
        tabs: [
          { id: 'term-1', title: 'PowerShell', cwd: '/workspace/usagii', shellProfileId: 'pwsh' },
          { id: 'term-2', title: 'WSL', cwd: '/home/dev/usagii', shellProfileId: 'wsl' },
        ],
        activeTabId: 'term-1',
      },
    },
    activeThreadId: 'thread-1',
    draftsByThreadId: {
      'thread-1': {
        threadId: 'thread-1',
        text: 'Unsent draft text preserved across restarts',
        attachments: [
          { id: 'chip-1', prefix: '!', kind: 'diff', ref: '!diff', label: 'Working tree diff' },
        ],
        updatedAt: 1_700_000_003_000,
      },
    },
    needsLegacyMigration: false,
  };
}

let dispose: (() => void) | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  dispose?.();
  dispose = null;
  container?.remove();
  container = null;
});

describe('UI Single-Shot Bootstrap Hydration & StatePersister', () => {
  test('1. Single-pass mount restores panes, tabs, sidebar, active model, and composer draft with 0 background PTY spawns and 0 inactive WebView2 mounts', () => {
    const store = createHydratedWorkspaceStore();
    const mountedWebViews: string[] = [];
    const spawnedPtys: string[] = [];

    store.hydrate(buildFixtureBootstrap({ bottomDrawerOpen: false }));

    container = document.createElement('div');
    document.body.appendChild(container);

    dispose = render(() => {
      const snap = () => store.state();
      return (
        <Show when={snap()}>
          {(s) => (
            <div
              data-testid="hydrated-shell"
              data-sidebar-open={String(s().uiState.sidebarOpen)}
              data-sidebar-width={String(s().uiState.sidebarWidth)}
              data-sidebar-filter={s().uiState.sidebarFilter}
              data-active-model={s().activeModelConfig?.modelId ?? ''}
              data-draft-text={s().draftsByThreadId['thread-1']?.text ?? ''}
            >
              <For each={s().workspaceLayout.panes}>
                {(pane) => (
                  <div data-pane-id={pane.id}>
                    <For each={pane.tabs}>
                      {(tab) => (
                        <Show
                          when={
                            tab.kind === 'browser' && store.shouldMountBrowserTab(pane.id, tab.id)
                          }
                          fallback={<div data-tab-descriptor={tab.id}>{tab.title}</div>}
                        >
                          {(() => {
                            mountedWebViews.push(tab.id);
                            return <div data-webview-mounted={tab.id} />;
                          })()}
                        </Show>
                      )}
                    </For>
                  </div>
                )}
              </For>
              <For each={s().workspaceLayout.bottomDrawer.tabs}>
                {(termTab) => (
                  <Show
                    when={store.shouldSpawnTerminalTab(termTab.id)}
                    fallback={<div data-term-descriptor={termTab.id}>{termTab.title}</div>}
                  >
                    {(() => {
                      spawnedPtys.push(termTab.id);
                      return <div data-pty-spawned={termTab.id} />;
                    })()}
                  </Show>
                )}
              </For>
            </div>
          )}
        </Show>
      );
    }, container);
    flush();

    const shell = container.querySelector('[data-testid="hydrated-shell"]');
    expect(shell).not.toBeNull();
    expect(shell?.getAttribute('data-sidebar-open')).toBe('true');
    expect(shell?.getAttribute('data-sidebar-width')).toBe('300');
    expect(shell?.getAttribute('data-sidebar-filter')).toBe('needs_review');
    expect(shell?.getAttribute('data-active-model')).toBe('claude-sonnet-4-5');
    expect(shell?.getAttribute('data-draft-text')).toBe(
      'Unsent draft text preserved across restarts',
    );

    // Strictly 0 background PTY spawns when bottom drawer is closed!
    expect(spawnedPtys).toEqual([]);
    expect(container.querySelectorAll('[data-term-descriptor]').length).toBe(2);

    // Strictly 0 inactive WebView2 mounts — ONLY `browser-active` mounted!
    expect(mountedWebViews).toEqual(['browser-active']);
    expect(container.querySelector('[data-webview-mounted="browser-active"]')).not.toBeNull();
    expect(container.querySelector('[data-webview-mounted="browser-inactive"]')).toBeNull();

    // One-time legacy localStorage seed helper extracts without mutating storage
    const fakeStorage = {
      getItem: (k: string) =>
        k === 'usagii.layout.v1'
          ? JSON.stringify({ leftOpen: false, leftWidthPx: 290, terminalHeightPx: 310 })
          : null,
    };
    const seed = extractLegacyLocalStorageSeed(fakeStorage, 'ws-1');
    expect(seed?.uiPatch.sidebarOpen).toBe(false);
    expect(seed?.uiPatch.sidebarWidth).toBe(290);
    expect(seed?.layout.bottomDrawer.savedTerminalHeight).toBe(310);
  });

  test('2. app:before-close flushes pending debounced draft and layout changes immediately via state:flush', async () => {
    const flushedPayloads: Array<{
      readonly uiPatch?: unknown;
      readonly layout?: unknown;
      readonly drafts?: unknown;
    }> = [];
    let ackCount = 0;

    const transport: StatePersistenceTransport = {
      setUi: () => {},
      setWorkspaceLayout: () => {},
      setThreadDraft: () => {},
      flush: (payload) => {
        flushedPayloads.push(payload);
      },
    };

    const persister = new StatePersister({
      transport,
      debounceMs: 300,
      onFlushAck: () => {
        ackCount += 1;
      },
    });

    const beforeCloseHandlers: Array<() => void> = [];
    const unbind = persister.bindLifecycleFlush({
      subscribeBeforeClose: (handler) => {
        beforeCloseHandlers.push(handler);
        return () => {
          beforeCloseHandlers.length = 0;
        };
      },
    });

    try {
      const snap = buildFixtureBootstrap();
      persister.scheduleWorkspaceLayout(snap.workspaceLayout);
      persister.scheduleThreadDraft({
        threadId: 'thread-1',
        text: 'Pending unsent draft before close',
        attachments: [],
      });
      persister.scheduleUiPatch({ sidebarWidth: 333 });

      expect(persister.hasPendingWrites()).toBe(true);
      expect(flushedPayloads).toHaveLength(0);

      // Simulate Rust emitting `app:before-close` before 300ms debounce expires
      expect(beforeCloseHandlers).toHaveLength(1);
      beforeCloseHandlers[0]?.();
      await Promise.resolve();

      expect(persister.hasPendingWrites()).toBe(false);
      expect(flushedPayloads).toHaveLength(1);
      expect(flushedPayloads[0]?.layout).toBeDefined();
      expect(flushedPayloads[0]?.drafts).toHaveLength(1);
      expect(flushedPayloads[0]?.uiPatch).toEqual({ sidebarWidth: 333 });
      expect(ackCount).toBe(1);
    } finally {
      unbind();
      persister.dispose();
    }
  });
});
