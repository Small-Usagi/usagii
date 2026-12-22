import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
import { Composer } from '../src/components/chat/Composer';
import { translate } from '../src/i18n/catalog';
import { createChatSession } from '../src/lib/chat-session';
import { createEngineIpc } from '../src/lib/engine-ipc';
import { bindShSlashCommand, terminalLineEnding } from '../src/lib/sh-slash-command';
import { BottomDrawerHost } from '../src/primitives/bottom-drawer/BottomDrawerHost';
import { createBottomPaneRegistry } from '../src/registries/bottomPaneRegistry';
import { createSlashCommandRegistry } from '../src/registries/slashCommandRegistry';

const disposers: Array<() => void> = [];

afterEach(() => {
  while (disposers.length > 0) {
    disposers.pop()?.();
  }
  cleanup();
});

function typeComposer(box: HTMLElement, text: string): void {
  for (const node of Array.from(box.childNodes)) if (node.nodeType === 3) node.remove();
  box.insertBefore(document.createTextNode(text), box.firstChild);
  fireEvent.input(box);
}

describe('/sh slash command', () => {
  test('terminalLineEnding uses CR on Windows ConPTY and LF on WSL/POSIX', () => {
    expect(terminalLineEnding('windows')).toBe('\r');
    expect(terminalLineEnding('wsl')).toBe('\n');
    expect(terminalLineEnding(undefined, 'windows')).toBe('\r');
    expect(terminalLineEnding(undefined, 'wsl')).toBe('\n');
    expect(terminalLineEnding(undefined)).toBe('\n');
  });

  test('/sh <command> in Composer opens BottomDrawerHost, creates a terminal session, writes command to PTY, and never dispatches a chat turn', async () => {
    const dispatchedRequests: string[] = [];
    const session = createChatSession(
      createEngineIpc(async (raw) => {
        dispatchedRequests.push(raw);
        throw new Error('should not dispatch to LLM');
      }),
    );
    const registry = createSlashCommandRegistry();
    const bottomRegistry = createBottomPaneRegistry();
    bottomRegistry.register({
      kind: 'terminal',
      label: 'Terminal',
      allowMultiple: true,
      component: () => <div data-terminal-pane="true">Interactive PTY</div>,
    });

    const [drawerOpen, setDrawerOpen] = createSignal(false);
    const [activeTabId, setActiveTabId] = createSignal<string | null>('logs-1');
    const writtenInputs: string[] = [];
    let createdCount = 0;
    let activeSession:
      | { id: string; envKind: 'windows' | 'wsl'; screen: { focus: () => void } }
      | undefined;

    const unbind = bindShSlashCommand({
      registry,
      openTerminalDrawer: () => {
        setDrawerOpen(true);
        setActiveTabId('term-1');
      },
      terminalSessions: {
        active: () => activeSession,
        create: async () => {
          createdCount += 1;
          activeSession = {
            id: `term-${createdCount}`,
            envKind: 'windows',
            screen: { focus: () => {} },
          };
          return activeSession.id;
        },
        sendInput: (data) => {
          writtenInputs.push(data);
        },
      },
      t: (key, params) => translate('en', key, params),
    });
    disposers.push(unbind);

    const view = render(() => (
      <div>
        <Composer session={session} slashCommands={registry} />
        <BottomDrawerHost
          open={drawerOpen()}
          registry={bottomRegistry}
          tabs={[
            { id: 'logs-1', kind: 'terminal', title: 'Logs' },
            { id: 'term-1', kind: 'terminal', title: 'Terminal' },
          ]}
          activeTabId={activeTabId()}
          onSelectTab={(id) => setActiveTabId(id)}
          onCloseTab={() => setDrawerOpen(false)}
          onSpawnTab={() => {}}
        />
      </div>
    ));
    flush();

    const box = view.getByLabelText('Message composer');
    typeComposer(box, '/sh git status');
    fireEvent.keyDown(box, { key: 'Enter' });
    await Promise.resolve();
    await Promise.resolve();
    flush();

    expect(drawerOpen()).toBe(true);
    expect(activeTabId()).toBe('term-1');
    expect(createdCount).toBe(1);
    expect(writtenInputs).toEqual(['git status\r']);
    expect(dispatchedRequests).toEqual([]);
    expect(view.container.querySelector('[data-terminal-pane="true"]')).not.toBeNull();
  });

  test('bare /sh opens and focuses the bottom terminal drawer without writing to PTY, and WSL sessions use LF', async () => {
    const registry = createSlashCommandRegistry();
    const writtenInputs: string[] = [];
    let drawerOpened = 0;
    let focusCount = 0;

    const activeSession = {
      id: 'term-wsl-1',
      envKind: 'wsl' as const,
      screen: {
        focus: () => {
          focusCount += 1;
        },
      },
    };

    const unbind = bindShSlashCommand({
      registry,
      openTerminalDrawer: () => {
        drawerOpened += 1;
      },
      terminalSessions: {
        active: () => activeSession,
        create: async () => activeSession.id,
        sendInput: (data) => {
          writtenInputs.push(data);
        },
      },
      t: (key, params) => translate('en', key, params),
    });
    disposers.push(unbind);

    // Bare /sh only opens + focuses.
    const bare = registry.resolve('/sh');
    expect(bare?.entry.run?.({ args: '', text: '/sh' })).toBe(true);
    await Promise.resolve();
    expect(drawerOpened).toBe(1);
    expect(focusCount).toBe(1);
    expect(writtenInputs).toEqual([]);

    // /sh with a command on WSL writes LF (`\n`).
    const withCmd = registry.resolve('/sh bun test');
    expect(withCmd?.entry.run?.({ args: 'bun test', text: '/sh bun test' })).toBe(true);
    await Promise.resolve();
    expect(writtenInputs).toEqual(['bun test\n']);
  });
});
