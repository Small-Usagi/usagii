import { afterEach, expect, test } from 'bun:test';
import { fireEvent, render, waitFor } from '@solidjs/testing-library';
import { Window as HappyWindow } from 'happy-dom';
import { flush } from 'solid-js';
import { AppShell, createNoopWorkspaceIpc } from '../src/AppShell';
import type { DetachedWindowPort } from '../src/lib/detached-pane';
import { createMemoryLayoutStorage, type SplitPanelId } from '../src/lib/workspace-layout';
import { createFakeAppearanceIpc, createStaticMediaPort } from './helpers/appearance-ipc';

afterEach(() => {
  document.body.innerHTML = '';
});

/** The real shell with one right pane open on `splitTab`, and windows it can move panes into. */
async function openShell(splitTab: SplitPanelId) {
  const windows: Window[] = [];
  const closedTerminals: string[] = [];
  let opened = 0;
  let askToClose: (label: string) => void = () => {};
  const detachedWindows: DetachedWindowPort = {
    open: () => {
      const target = new HappyWindow() as unknown as Window;
      windows.push(target);
      return { label: `detached-pane-${windows.length}`, window: target };
    },
    focus: () => {},
    close: () => {},
    startDragging: () => {},
    toggleMaximize: () => {},
    onCloseRequested: (handler) => {
      askToClose = handler;
      return () => {};
    },
  };
  const workspaceIpc = {
    ...createNoopWorkspaceIpc(),
    openTerminal: async () => {
      opened += 1;
      return { terminalId: `pty-${opened}`, shell: 'pwsh', cwd: 'C:\\' };
    },
    // The shell stays open and quiet: a read that ends would close its tab.
    readTerminal: () => new Promise(() => {}),
    closeTerminal: async (terminalId: string) => {
      closedTerminals.push(terminalId);
    },
  };
  render(() => (
    <AppShell
      ipc={createFakeAppearanceIpc()}
      workspaceIpc={workspaceIpc as never}
      layoutStorage={createMemoryLayoutStorage({ version: 1, splitTab, splitOpen: true })}
      restoreSidePaneOnLaunch
      mediaPort={createStaticMediaPort()}
      pickFile={async () => null}
      themeRoot={document.createElement('div')}
      locale="en"
      detachedWindows={detachedWindows}
    />
  ));

  const panes = () => [...document.querySelectorAll<HTMLElement>('[data-right-pane-id]')];
  const tabs = (pane: HTMLElement | undefined) => [
    ...(pane?.querySelectorAll<HTMLElement>('[data-pane-tab]') ?? []),
  ];
  const splitOpen = () => document.querySelector('[data-right-split-host="true"]') !== null;
  const pickFromMenu = async (tab: HTMLElement | undefined, label: string) => {
    const button = tab?.querySelector('[role="tab"]');
    if (!button) throw new Error('no such tab');
    fireEvent.contextMenu(button);
    const row = await waitFor(() => {
      const found = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) =>
        el.textContent?.includes(label),
      );
      if (!found) throw new Error(`no "${label}" in the tab menu`);
      return found;
    });
    fireEvent.click(row);
    flush();
  };
  const press = (key: string) => {
    fireEvent.keyDown(document.body, { key, ctrlKey: true });
    flush();
  };
  const addTab = (pane: HTMLElement | undefined) => {
    const add = pane?.querySelector('[data-pane-tab-bar] [aria-label="New tab"]');
    if (!add) throw new Error('no add button');
    fireEvent.click(add);
    flush();
  };
  await waitFor(() => expect(tabs(panes()[0])).toHaveLength(1), { timeout: 5000 });
  return {
    windows,
    closedTerminals,
    openedTerminals: () => opened,
    panes,
    tabs,
    splitOpen,
    pickFromMenu,
    press,
    addTab,
    bringBack: (label: string) => {
      askToClose(label);
      flush();
    },
  };
}

const settleMotion = () => new Promise((resolve) => setTimeout(resolve, 50));

test('a right pane shows its next view after its only tab moved to a separate window', async () => {
  const shell = await openShell('new-tab');
  const view = () =>
    document.querySelector('[data-right-pane-id] [data-pane-keepalive-tab] > [data-pane-view]');
  await waitFor(() => expect(view()).not.toBeNull(), { timeout: 5000 });

  await shell.pickFromMenu(shell.tabs(shell.panes()[0])[0], 'Detach tab to window');
  await waitFor(() =>
    expect(shell.windows[0]?.document.querySelector('[data-pane-view]')).not.toBeNull(),
  );
  await settleMotion();
  shell.press('\\');
  await waitFor(() => expect(shell.splitOpen()).toBe(true));
  await waitFor(() => expect(view()).not.toBeNull());
});

test('a tab that comes back to a collapsed second pane is shown', async () => {
  const shell = await openShell('new-tab');
  shell.addTab(shell.panes()[0]);
  await waitFor(() => expect(shell.tabs(shell.panes()[0])).toHaveLength(2));
  await shell.pickFromMenu(shell.tabs(shell.panes()[0])[1], 'Move to right pane');
  await waitFor(() => expect(shell.panes()).toHaveLength(2));
  shell.addTab(shell.panes()[1]);
  await waitFor(() => expect(shell.tabs(shell.panes()[1])).toHaveLength(2));

  await shell.pickFromMenu(shell.tabs(shell.panes()[1])[1], 'Detach tab to window');
  await waitFor(() => expect(shell.tabs(shell.panes()[1])).toHaveLength(1));
  shell.press('i');
  await waitFor(() => expect(document.querySelector('[data-pane-count="0"]')).not.toBeNull());

  shell.bringBack('detached-pane-1');
  await waitFor(() => expect(document.querySelector('[data-pane-count="2"]')).not.toBeNull());
  expect(shell.tabs(shell.panes()[1])).toHaveLength(2);
});

test('closing the split ends a shell that came back from a separate window unseen', async () => {
  const shell = await openShell('terminal');
  await waitFor(() => expect(shell.openedTerminals()).toBe(1), { timeout: 5000 });
  shell.addTab(shell.panes()[0]);
  await waitFor(() => expect(shell.tabs(shell.panes()[0])).toHaveLength(2));
  const detach = shell.panes()[0]?.querySelector('[data-detach-pane-trigger]');
  if (!detach) throw new Error('no detach button');
  fireEvent.click(detach);
  flush();
  await settleMotion();
  // A pane that is already open takes the tabs back and selects the other one, so the shell stays out of sight.
  shell.press('\\');
  await waitFor(() => expect(shell.splitOpen()).toBe(true));
  shell.bringBack('detached-pane-1');
  await waitFor(() => expect(shell.tabs(shell.panes()[0])).toHaveLength(3));
  await settleMotion();
  expect(shell.closedTerminals).toEqual([]);

  shell.press('\\');
  await waitFor(() => expect(shell.closedTerminals).toEqual(['pty-1']));
});
