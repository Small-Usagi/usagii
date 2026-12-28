import './setup-dom';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import type { ThreadListItem } from '@usagii/shared';
import { flush } from 'solid-js';
import { resolveVisibleThreadStatus } from '../src/components/chat/sidebar/session-seen';
import { ThreadSidebar } from '../src/components/chat/ThreadSidebar';
import { createI18n } from '../src/i18n/catalog';
import type { ChatSession } from '../src/lib/chat-session';
import { createSyncedSignal } from '../src/lib/sync-signal';
import { PrimitiveI18nProvider } from '../src/primitives/shared';

function makeSession(initialThreads: readonly ThreadListItem[], initialActive: string | null) {
  const [threads, setThreads] = createSyncedSignal<readonly ThreadListItem[]>(initialThreads);
  const [active, setActive] = createSyncedSignal<string | null>(initialActive);
  const session = {
    threads,
    activeThreadId: active,
    activeThread: () => null,
    pendingApprovals: () => [],
    filter: () => 'active',
    searchQuery: () => '',
    searchHits: () => [],
    search: async () => {},
    clearSearch: () => {},
    selectThread: async (id: string) => {
      setActive(id);
    },
    startNewDraft: () => {},
    pinThread: async () => {},
    archiveThread: async () => {},
    setFilter: async () => {},
    refreshThreads: async () => {},
    renameThread: async () => {},
    newSessionDrafts: () => [],
    activeDraftId: () => null,
    selectDraft: () => {},
    closeDraft: () => {},
  } as unknown as ChatSession;
  return { session, setThreads, setActive };
}

describe('Session list status indicators & attention popover', () => {
  beforeEach(() => {
    window.localStorage?.clear();
    window.localStorage?.setItem('usagii.session.outcomesSince.v1', '0');
  });

  afterEach(() => {
    cleanup();
    window.localStorage?.clear();
  });

  test('renders attention, running, complete, and error indicators on the right side', () => {
    const i18n = createI18n('en');
    const items: ThreadListItem[] = [
      {
        threadId: 't-attn',
        title: 'Needs approval',
        archived: false,
        pinned: false,
        updatedAt: 1000,
        activeTurnId: 'turn-1',
        reviewStatus: 'needs_input',
        attention: {
          kind: 'permission',
          title: 'Run shell command',
          detail: 'bash: bun test',
          count: 2,
        },
      },
      {
        threadId: 't-run',
        title: 'In progress',
        archived: false,
        pinned: false,
        updatedAt: 1000,
        activeTurnId: 'turn-2',
        reviewStatus: 'running',
      },
      {
        threadId: 't-done',
        title: 'Finished cleanly',
        archived: false,
        pinned: false,
        updatedAt: 1000,
        activeTurnId: null,
        reviewStatus: 'completed',
      },
      {
        threadId: 't-err',
        title: 'Failed turn',
        archived: false,
        pinned: false,
        updatedAt: 1000,
        activeTurnId: null,
        reviewStatus: 'error',
      },
    ];
    const { session } = makeSession(items, null);

    render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <ThreadSidebar session={session} envKind="local" onToggleEnv={() => {}} />
      </PrimitiveI18nProvider>
    ));

    expect(screen.getByRole('img', { name: 'Requires attention' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Running' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Complete' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Error' })).toBeTruthy();
  });

  test('clears complete and error indicators once the user views the session', () => {
    const i18n = createI18n('en');
    const items: ThreadListItem[] = [
      {
        threadId: 't-done',
        title: 'Finished cleanly',
        archived: false,
        pinned: false,
        updatedAt: 2000,
        activeTurnId: null,
        reviewStatus: 'completed',
      },
      {
        threadId: 't-err',
        title: 'Failed turn',
        archived: false,
        pinned: false,
        updatedAt: 2000,
        activeTurnId: null,
        reviewStatus: 'error',
      },
    ];
    const { session, setActive } = makeSession(items, null);

    render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <ThreadSidebar session={session} envKind="local" onToggleEnv={() => {}} />
      </PrimitiveI18nProvider>
    ));

    expect(screen.queryByRole('img', { name: 'Complete' })).toBeTruthy();
    expect(screen.queryByRole('img', { name: 'Error' })).toBeTruthy();

    setActive('t-done');
    flush();
    expect(screen.queryByRole('img', { name: 'Complete' })).toBeNull();
    expect(screen.queryByRole('img', { name: 'Error' })).toBeTruthy();

    setActive('t-err');
    flush();
    expect(screen.queryByRole('img', { name: 'Error' })).toBeNull();

    // Switching away keeps already-viewed outcomes cleared for the same updatedAt.
    setActive(null);
    flush();
    expect(screen.queryByRole('img', { name: 'Complete' })).toBeNull();
    expect(screen.queryByRole('img', { name: 'Error' })).toBeNull();
  });

  test('hovering a session requiring attention shows a GlassPopover preview of what is required', () => {
    const i18n = createI18n('en');
    const items: ThreadListItem[] = [
      {
        threadId: 't-attn',
        title: 'Needs approval',
        archived: false,
        pinned: false,
        updatedAt: 1000,
        activeTurnId: 'turn-1',
        reviewStatus: 'needs_input',
        attention: {
          kind: 'permission',
          title: 'Run shell command',
          detail: 'bash: bun test',
          count: 2,
        },
      },
    ];
    const { session, setThreads } = makeSession(items, null);

    render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <ThreadSidebar session={session} envKind="local" onToggleEnv={() => {}} />
      </PrimitiveI18nProvider>
    ));

    const row = document.querySelector<HTMLLIElement>('li[data-sb-id="t-attn"]');
    expect(row).toBeTruthy();
    fireEvent.pointerEnter(row as HTMLLIElement);
    flush();

    const tooltip = screen.getByRole('tooltip');
    expect(tooltip.textContent).toContain('Permission needed');
    expect(tooltip.textContent).toContain('+1 more');
    expect(tooltip.textContent).toContain('Run shell command');
    expect(tooltip.textContent).toContain('bash: bun test');
    expect(tooltip.textContent).toContain('Click session to respond');

    // Answered elsewhere while the pointer still rests on the row.
    setThreads(items.map((item) => ({ ...item, attention: undefined, reviewStatus: 'running' })));
    flush();
    expect(document.querySelector('li[data-sb-id="t-attn"] [aria-describedby]')).toBeNull();

    // The hover ended with the answer: a later question must not open the preview by itself.
    setThreads(items);
    flush();
    expect(document.querySelector('li[data-sb-id="t-attn"] [aria-describedby]')).toBeNull();
  });

  test('outcomes from before the first run stay quiet, newer ones show', () => {
    window.localStorage?.clear();
    const base = { archived: false, pinned: false, activeTurnId: null } as const;
    const { session } = makeSession(
      [
        { ...base, threadId: 't-old', title: 'Old', updatedAt: 1000, reviewStatus: 'completed' },
        {
          ...base,
          threadId: 't-new',
          title: 'New',
          updatedAt: 1000,
          outcomeAt: Date.now() + 1000,
          reviewStatus: 'completed',
        },
      ],
      null,
    );
    render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <ThreadSidebar session={session} envKind="local" onToggleEnv={() => {}} />
      </PrimitiveI18nProvider>
    ));
    expect(document.querySelector('li[data-sb-id="t-old"] [data-status="completed"]')).toBeNull();
    expect(document.querySelector('li[data-sb-id="t-new"] [data-status="completed"]')).toBeTruthy();
  });

  test('pinning a viewed session keeps it cleared; a later failed check shows again', () => {
    const item: ThreadListItem = {
      threadId: 't-1',
      title: 'Viewed',
      archived: false,
      pinned: false,
      updatedAt: 1000,
      outcomeAt: 2000,
      activeTurnId: null,
      reviewStatus: 'completed',
    };
    const seen = { 't-1': 2000 };
    const status = (next: Partial<ThreadListItem>) => {
      const merged = { ...item, ...next };
      return resolveVisibleThreadStatus(merged, merged.reviewStatus ?? 'idle', seen, false);
    };
    expect(status({ pinned: true, updatedAt: 9000 })).toBe('idle');
    expect(status({ reviewStatus: 'error', outcomeAt: 3000 })).toBe('error');
  });
});
