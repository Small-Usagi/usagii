import './setup-dom';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import type { SubagentRunState, ThreadListItem } from '@usagii/shared';
import { flush } from 'solid-js';
import { ThreadSidebar, type ThreadSidebarSubagents } from '../src/components/chat/ThreadSidebar';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import { createI18n } from '../src/i18n/catalog';
import type { ChatSession } from '../src/lib/chat-session';
import { createSyncedSignal } from '../src/lib/sync-signal';

const thread = (threadId: string, title: string, subagentCount?: number): ThreadListItem => ({
  threadId,
  title,
  archived: false,
  pinned: false,
  updatedAt: Date.now(),
  activeTurnId: null,
  ...(subagentCount ? { subagentCount } : {}),
});

const run = (runId: string, overrides: Partial<SubagentRunState> = {}): SubagentRunState => ({
  runId,
  profileId: 'explore',
  profileName: `Explorer ${runId}`,
  status: 'completed',
  currentStep: 3,
  totalSteps: 3,
  steps: [{ index: 1, label: 'Search', status: 'completed' }],
  startedAt: 1,
  ...overrides,
});

function renderSidebar() {
  const [threads] = createSyncedSignal<readonly ThreadListItem[]>([
    thread('t-parent', 'Parent session', 2),
    thread('t-plain', 'Plain session'),
  ]);
  const [active, setActive] = createSyncedSignal<string | null>(null);
  const session = {
    threads,
    activeThreadId: active,
    activeThread: () => null,
    pendingApprovals: () => [],
    filter: () => 'active',
    searchQuery: () => '',
    searchHits: () => [],
    search: async () => {},
    setFilter: async () => {},
    selectThread: async (id: string) => setActive(id),
    pinThread: async () => {},
    archiveThread: async () => {},
    createAndOpenThread: async () => 't-new',
    startNewSession: () => setActive(null),
  } as unknown as ChatSession;

  const [runs, setRuns] = createSyncedSignal<ReadonlyMap<string, readonly SubagentRunState[]>>(
    new Map(),
  );
  const loads: string[] = [];
  const opened: [string, string][] = [];
  const subagents: ThreadSidebarSubagents = {
    runsFor: (threadId) => runs().get(threadId) ?? [],
    load: (threadId) => {
      loads.push(threadId);
      setRuns(
        new Map([
          [
            threadId,
            [run('run-a'), run('run-b', { status: 'running', currentStep: 1, startedAt: 2 })],
          ],
        ]),
      );
    },
    activeRunId: () => null,
    open: (threadId, runId) => opened.push([threadId, runId]),
  };

  const i18n = createI18n('en');
  const view = render(() => (
    <PrimitiveI18nProvider i18n={i18n}>
      <ThreadSidebar
        session={session}
        envKind="local"
        onToggleEnv={() => {}}
        subagents={subagents}
      />
    </PrimitiveI18nProvider>
  ));
  return { ...view, loads, opened };
}

const pillOf = (container: HTMLElement, title: string): HTMLButtonElement | null => {
  const row = [...container.querySelectorAll<HTMLElement>('.ura-thread-row')].find((el) =>
    el.textContent?.includes(title),
  );
  if (!row) throw new Error(`no row for ${title}`);
  return row.querySelector<HTMLButtonElement>('.ura-disclosure-pill');
};

beforeEach(() => window.localStorage.clear());
afterEach(() => cleanup());

describe('subagents nested under their session', () => {
  test('a pill with the count shows only on a session that spawned subagents, collapsed', () => {
    const { container, loads } = renderSidebar();
    const pill = pillOf(container, 'Parent session');
    expect(pill).not.toBeNull();
    expect(pill?.getAttribute('aria-expanded')).toBe('false');
    expect(pill?.getAttribute('aria-label')).toBe('Show subagents (2)');
    expect(pill?.textContent).toContain('2');
    expect(pillOf(container, 'Plain session')).toBeNull();
    // Collapsed by default: nothing fetched, no nested rows.
    expect(loads).toEqual([]);
    expect(container.querySelector('.ura-thread-subagent-row')).toBeNull();
  });

  test('the pill opens the list (fetching once), remembers it, and a row opens its run', () => {
    const { container, loads, opened } = renderSidebar();
    const pill = pillOf(container, 'Parent session') as HTMLButtonElement;
    fireEvent.click(pill);
    flush();
    expect(pill.getAttribute('aria-expanded')).toBe('true');
    expect(loads).toEqual(['t-parent']);
    expect(JSON.parse(window.localStorage.getItem('usagii.sidebarSubagentsOpen') ?? '{}')).toEqual({
      't-parent': '1',
    });

    const list = document.getElementById(pill.getAttribute('aria-controls') ?? '');
    expect(list?.getAttribute('aria-label')).toBe('Subagents of Parent session');
    const rows = [...container.querySelectorAll<HTMLElement>('.ura-thread-subagent-row')];
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining('Explorer run-a'),
      expect.stringContaining('Explorer run-b'),
    ]);
    expect(rows[0]?.textContent).toContain('Completed');
    expect(rows[1]?.textContent).toContain('1/3');

    fireEvent.click(rows[1]?.querySelector('button') as HTMLButtonElement);
    expect(opened).toEqual([['t-parent', 'run-b']]);

    // Closing and reopening does not fetch again.
    fireEvent.click(pill);
    fireEvent.click(pill);
    expect(loads).toEqual(['t-parent']);
  });

  test('a list remembered as open starts open and fetches its runs on mount', () => {
    // A session no longer listed (deleted) is never fetched.
    window.localStorage.setItem(
      'usagii.sidebarSubagentsOpen',
      JSON.stringify({ 't-parent': '1', 't-gone': '1' }),
    );
    const { container, loads } = renderSidebar();
    flush();
    expect(pillOf(container, 'Parent session')?.getAttribute('aria-expanded')).toBe('true');
    expect(loads).toEqual(['t-parent']);
  });
});
