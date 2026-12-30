import { afterEach, beforeEach, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import type { ProjectRecord } from '@usagii/shared';
import { AppShell, createNoopWorkspaceIpc } from '../src/AppShell';
import {
  createFakeAppearanceIpc,
  createStatefulChatIpc,
  createStaticMediaPort,
  flush,
  resetChatWorkspaceStorage,
} from './helpers/chat-workspace-harness';

beforeEach(resetChatWorkspaceStorage);
afterEach(() => {
  cleanup();
  resetChatWorkspaceStorage();
});

const project = (projectId: string, name: string): ProjectRecord => ({
  projectId,
  name,
  rootPath: `C:\\projects\\${projectId}`,
  envKind: 'windows',
  distro: null,
  defaultBranch: 'main',
  createdAt: 0,
  updatedAt: 0,
});

async function openShell() {
  const fake = createStatefulChatIpc();
  let paneAction: Parameters<NonNullable<typeof fake.ipc.subscribeSideChatPaneAction>>[0] =
    () => {};
  const opened: unknown[] = [];
  const second = await fake.ipc.createThread('Beta session');
  const view = render(() => (
    <AppShell
      ipc={createFakeAppearanceIpc()}
      chatIpc={{
        ...fake.ipc,
        subscribeSideChatPaneAction: (listener) => {
          paneAction = listener;
          return () => {};
        },
      }}
      workspaceIpc={{
        ...createNoopWorkspaceIpc(),
        listProjects: async () => ({
          projects: [project('alpha', 'Alpha'), project('bravo', 'Bravo')],
          activeProjectId: 'alpha',
        }),
        openExternal: async (input) => {
          opened.push(input);
          return { opened: true } as never;
        },
      }}
      mediaPort={createStaticMediaPort()}
      pickFile={async () => null}
      themeRoot={document.createElement('div')}
      locale="en"
    />
  ));
  await flush();
  const choose = async (target: Element, name: string) => {
    fireEvent.contextMenu(target);
    fireEvent.click(await view.findByRole('menuitem', { name }));
    await flush();
  };
  const act = async (action: Parameters<typeof paneAction>[0]) => {
    paneAction(action);
    await flush();
  };
  return { fake, view, opened, second: second.threadId, choose, act };
}

test('Open in split pane shows the session beside the open one, once', async () => {
  const { fake, view, second, choose } = await openShell();
  const row = () => view.container.querySelector(`li[data-sb-id="${second}"]`) as Element;
  const first = view.container.querySelector(`li[data-sb-id]:not([data-sb-id="${second}"])`);
  fireEvent.click(first?.querySelector('.ura-thread-row-main') as Element);
  await flush();
  await choose(row(), 'Open in split pane');
  await waitFor(() => expect(row().getAttribute('data-open-secondary')).toBe('true'));
  const tabs = () => view.container.querySelectorAll('[data-right-pane-id] [data-pane-tab]');
  expect(tabs()).toHaveLength(1);
  expect(fake.threads.size).toBe(2);
  // Main keeps its session, and the pane shows the other one instead of starting a new side chat.
  expect(first?.querySelector('[aria-current="true"]')).toBeTruthy();
  await choose(row(), 'Open in split pane');
  expect(tabs()).toHaveLength(1);
});

test('Open in split pane finds a session an agent already opened beside the chat', async () => {
  const { view, second, choose, act } = await openShell();
  const row = () => view.container.querySelector(`li[data-sb-id="${second}"]`) as Element;
  const first = view.container.querySelector(`li[data-sb-id]:not([data-sb-id="${second}"])`);
  fireEvent.click(first?.querySelector('.ura-thread-row-main') as Element);
  await flush();
  await act({ action: 'open_side_chat', parentThreadId: second, threadId: second });
  await waitFor(() => expect(row().getAttribute('data-open-secondary')).toBe('true'));
  await choose(row(), 'Open in split pane');
  expect(view.container.querySelectorAll('[data-right-pane-id] [data-pane-tab]')).toHaveLength(1);
});

test('a session in a split pane shows a turn that was sent elsewhere', async () => {
  const { fake, view, second, choose } = await openShell();
  const rows = () => [...view.container.querySelectorAll('li[data-sb-id]')];
  const row = () => view.container.querySelector(`li[data-sb-id="${second}"]`) as Element;
  const first = rows().find((item) => item !== row()) as Element;
  fireEvent.click(first.querySelector('.ura-thread-row-main') as Element);
  await flush();
  await choose(row(), 'Open in split pane');
  const pane = () => view.container.querySelector('[data-right-pane-id]');
  await waitFor(() => expect(row().getAttribute('data-open-secondary')).toBe('true'));
  await fake.ipc.sendTurn({
    threadId: second,
    prompt: 'Sent from somewhere else',
    presetId: 'builder',
    route: 'fake',
    harnessId: null,
  });
  expect(pane()?.textContent).not.toContain('Sent from somewhere else');
  // Anything that reads the session list again.
  await choose(first, 'Pin session');
  await waitFor(() => expect(pane()?.textContent).toContain('Sent from somewhere else'));
});

test("a project's menu opens its own settings and its folder", async () => {
  const { view, opened, choose } = await openShell();
  const head = (id: string) =>
    view.container.querySelector(`[data-sb-project="${id}"] [data-sb-head]`) as Element;
  await choose(head('bravo'), 'Open in Explorer');
  expect(opened).toEqual([{ worktreeRoot: 'C:\\projects\\bravo', appId: 'file-explorer' }]);
  // Bravo, although Alpha is the project in use.
  await choose(head('bravo'), 'Edit project');
  const picker = await waitFor(() => view.getByRole('combobox', { name: /project/i }), {
    timeout: 5000,
  });
  await waitFor(() => expect(picker.textContent).toContain('Bravo'));
});
