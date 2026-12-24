import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import type { ImportProject, ProjectRecord } from '@usagii/shared';
import { createNoopChatIpc, createNoopWorkspaceIpc } from '../src/AppShell';
import { ThreadSidebar } from '../src/components/chat/ThreadSidebar';
import { PrimitiveI18nProvider } from '../src/components/primitives/shared';
import { ImportDialog } from '../src/features/import/ImportDialog';
import { createI18n } from '../src/i18n/catalog';
import { AppCallError, type AppRpc } from '../src/lib/app-rpc';
import { createChatSession } from '../src/lib/chat-session';
import { createImportSession, type ImportResult } from '../src/lib/import-session';
import { createWorkspaceSession } from '../src/lib/workspace-session';
import { flushMacrotasks } from './helpers/timing';

afterEach(() => {
  cleanup();
  window.localStorage.removeItem('usagii.threadProjects');
});

const project = (over: Partial<ImportProject>): ImportProject => ({
  folder: 'C:\\code\\app',
  exists: true,
  sources: ['opencode'],
  chats: 5,
  recentChats: 2,
  imported: 0,
  unreadable: 0,
  ...over,
});

function fakeRpc(fail: Partial<Record<string, AppCallError>> = {}) {
  const calls: { method: string; params: unknown }[] = [];
  const listeners = new Map<string, (data: never) => void>();
  let reconnect = (): void => undefined;
  const rpc = {
    async call(method: string, params: unknown) {
      calls.push({ method, params });
      const error = fail[method];
      if (error) throw error;
      return method === 'import.homes' ? { projects: { p1: ['t1', 't2'] } } : {};
    },
    on(topic: string, listener: (data: never) => void) {
      listeners.set(topic, listener);
      return () => listeners.delete(topic);
    },
    onReconnect(listener: () => void) {
      reconnect = listener;
      return () => undefined;
    },
  } as unknown as AppRpc;
  const emit = async (topic: string, data: unknown): Promise<void> => {
    listeners.get(topic)?.(data as never);
    await flushMacrotasks(2);
  };
  return { rpc, calls, emit, reconnect: () => reconnect() };
}

function open(fail?: Parameters<typeof fakeRpc>[0]) {
  const fake = fakeRpc(fail);
  const finished: ImportResult[] = [];
  const session = createImportSession(fake.rpc, (result) => finished.push(result));
  let closed = 0;
  const show = () => {
    session.scan();
    return render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <ImportDialog
          session={session}
          onClose={() => {
            closed += 1;
          }}
        />
      </PrimitiveI18nProvider>
    ));
  };
  return { ...fake, session, finished, show, closed: () => closed };
}
const result: ImportResult = { projects: 1, chats: 5, skipped: 0, failed: 0, stopped: false };

describe('ImportDialog', () => {
  test('nothing is picked at first; what can not come in says why', async () => {
    const it = open();
    const view = it.show();
    await flushMacrotasks(2);
    expect(it.calls.map((call) => call.method)).toEqual(['import.scan']);
    view.getByText('Looking for chats…');
    await it.emit('import.found', {
      projects: [
        project({}),
        project({ folder: 'C:\\code\\old', recentChats: 0, chats: 1 }),
        project({ folder: 'C:\\code\\gone', exists: false }),
        project({ folder: 'C:\\code\\here', chats: 0, recentChats: 0, imported: 3 }),
        project({ folder: 'C:\\code\\lost', chats: 0, recentChats: 0, unreadable: 2 }),
        project({ folder: null, sources: ['pi', 'codex'], chats: 1, recentChats: 1 }),
      ],
      failedSources: ['copilot-cli'],
    });
    view.getByText('Chats from Copilot could not be read.');
    view.getByText('Nothing selected');
    const start = view.getByRole<HTMLButtonElement>('button', { name: 'Import' });
    expect(start.disabled).toBe(true);
    for (const name of [
      'gone, The folder no longer exists',
      'here, Already imported',
      'lost, Can’t be read',
    ]) {
      expect(view.getByRole<HTMLInputElement>('checkbox', { name }).disabled).toBe(true);
    }
    // Only older chats: listed under "All chats".
    expect(view.queryByRole('checkbox', { name: /^old/ })).toBeNull();

    fireEvent.click(view.getByRole('checkbox', { name: 'app, 2 chats' }));
    view.getByText('2 chats from 1 project');
    fireEvent.click(view.getByRole('button', { name: 'All chats' }));
    view.getByText('5 chats from 1 project');
    view.getByRole('checkbox', { name: 'old, 1 chat' });
    fireEvent.click(view.getByRole('checkbox', { name: 'Select all' }));
    view.getByText('7 chats from 3 projects');
    fireEvent.click(start);
    expect(it.calls.at(-1)).toEqual({
      method: 'import.start',
      params: { folders: ['C:\\code\\app', 'C:\\code\\old', null], recentOnly: false },
    });
    view.getByText('0 of 7 chats');
    it.session.dispose();
  });

  test('closing it keeps the import going, and opening it again shows the progress', async () => {
    const it = open();
    it.show();
    await flushMacrotasks(2);
    await it.emit('import.found', { projects: [project({})], failedSources: [] });
    it.session.start(['C:\\code\\app'], false, 5);
    cleanup();
    await it.emit('import.progress', { done: 3, total: 5 });
    const view = it.show();
    await flushMacrotasks(2);
    view.getByText('3 of 5 chats');
    expect(it.calls.filter((call) => call.method === 'import.scan')).toHaveLength(1);
    fireEvent.click(view.getByRole('button', { name: 'Stop' }));
    expect(it.calls.at(-1)?.method).toBe('import.stop');
    await it.emit('import.progress', { done: 4, total: 5 });
    expect(view.getByRole<HTMLButtonElement>('button', { name: 'Stopping…' }).disabled).toBe(true);
    await it.emit('import.finished', { ...result, chats: 4, skipped: 1, stopped: true });
    view.getByText('Import stopped');
    view.getByText('Already here or empty');
    // The projects of the new chats are known before anyone is told.
    expect(it.finished).toHaveLength(1);
    expect(it.session.homes()).toEqual({ t1: 'p1', t2: 'p1' });
    fireEvent.click(view.getByRole('button', { name: 'Done' }));
    expect(it.closed()).toBe(1);
    it.session.dispose();
  });

  test('a failed search can be tried again; a busy engine is waited for', async () => {
    const failing = open({ 'import.scan': new AppCallError('unreachable') });
    const view = failing.show();
    await waitFor(() => view.getByText('Could not look for chats.'));
    fireEvent.click(view.getByRole('button', { name: 'Try again' }));
    expect(failing.calls).toHaveLength(2);
    cleanup();

    const busy = open({ 'import.scan': new AppCallError('busy') });
    const waiting = busy.show();
    await flushMacrotasks(2);
    waiting.getByText('Looking for chats…');
    await busy.emit('import.progress', { done: 1, total: 9 });
    waiting.getByText('1 of 9 chats');
    // A restarted engine lost the import.
    busy.reconnect();
    await flushMacrotasks(2);
    waiting.getByText('Could not look for chats.');
  });
});

describe('imported chats in the sidebar', () => {
  const row = (index: number) => ({
    threadId: `t${index}`,
    title: `Chat ${index}`,
    archived: false,
    pinned: false,
    updatedAt: 1_000 - index,
    activeTurnId: null,
  });

  test('every session is loaded, also past the first page', async () => {
    const rows = Array.from({ length: 300 }, (_, index) => row(index));
    const session = createChatSession({
      ...createNoopChatIpc(),
      async listThreads(cursor = null, limit = 64) {
        const from = Number(cursor ?? 0);
        const end = from + limit;
        return { items: rows.slice(from, end), nextCursor: end < rows.length ? `${end}` : null };
      },
    });
    await session.load();
    expect(session.threads().map((item) => item.threadId)).toEqual(rows.map((r) => r.threadId));
    session.dispose();
  });

  test('a chat shows under the project it came from, unless it was moved out', async () => {
    const record: ProjectRecord = {
      projectId: 'p1',
      name: 'My app',
      rootPath: 'C:\\code\\app',
      envKind: 'windows',
      distro: null,
      defaultBranch: 'main',
      createdAt: 0,
      updatedAt: 0,
    };
    window.localStorage.setItem('usagii.threadProjects', JSON.stringify({ t2: '' }));
    const workspace = createWorkspaceSession({
      ...createNoopWorkspaceIpc(),
      listProjects: async () => ({ projects: [record], activeProjectId: null }),
    });
    await workspace.refreshProjects?.();
    const session = createChatSession({
      ...createNoopChatIpc(),
      listThreads: async () => ({ items: [row(1), row(2)], nextCursor: null }),
    });
    await session.load();
    let asked = 0;
    const view = render(() => (
      <ThreadSidebar
        session={session}
        workspaceSession={workspace}
        importedProjects={{ t1: 'p1', t2: 'p1' }}
        onImportAgents={() => {
          asked += 1;
        }}
        envKind="local"
        onToggleEnv={() => {}}
      />
    ));
    await flushMacrotasks(2);
    const chat = (name: RegExp) => view.getByRole('button', { name });
    const inProject = (el: HTMLElement) =>
      el.closest('.ura-sidebar-group')?.textContent?.includes('My app') ?? false;
    expect(inProject(chat(/Chat 1/))).toBe(true);
    expect(inProject(chat(/Chat 2/))).toBe(false);

    fireEvent.click(view.getByRole('button', { name: 'New project' }));
    fireEvent.click(view.getByRole('menuitem', { name: /Import from other agents/ }));
    expect(asked).toBe(1);
  });
});
