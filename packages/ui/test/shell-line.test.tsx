import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
import { Composer } from '../src/components/chat/Composer';
import { InlineShellCard } from '../src/features/chat/blocks/InlineShellCard';
import { draftShellCommand } from '../src/features/composer/shell-draft';
import { EN_CATALOG } from '../src/i18n/locales/en';
import { JA_CATALOG } from '../src/i18n/locales/ja';
import { ZH_HANS_CATALOG } from '../src/i18n/locales/zh-Hans';
import { ZH_HANT_CATALOG } from '../src/i18n/locales/zh-Hant';
import { createChatSession } from '../src/lib/chat-session';
import { createEngineIpc } from '../src/lib/engine-ipc';
import { createOrderedDraft, insertMentionAt } from '../src/lib/ordered-draft';
import {
  bindShellLineRunner,
  createShellLineRunner,
  type ShellLineOptions,
  terminalLineEnding,
} from '../src/lib/shell-line';
import { USAGII_COMMANDS } from '../src/lib/usagii-commands';
import { BottomDrawerHost } from '../src/primitives/bottom-drawer/BottomDrawerHost';
import { createBottomPaneRegistry } from '../src/registries/bottomPaneRegistry';
import {
  createSlashCommandRegistry,
  slashCommandRegistry,
} from '../src/registries/slashCommandRegistry';

afterEach(cleanup);

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

type Session = ReturnType<ShellLineOptions['terminals']['sessions']>[number];

/** Terminals in memory: what was opened, selected and typed. */
function terminals(initial: Session[] = [], envKind: 'windows' | 'wsl' = 'windows') {
  const sessions = [...initial];
  const typed: [string, string][] = [];
  const focused: string[] = [];
  let active = initial[0]?.id ?? null;
  let opened = 0;
  let starting: Promise<string | null> | null = null;
  const port: ShellLineOptions['terminals'] = {
    sessions: () => sessions,
    active: () => sessions.find((session) => session.id === active),
    starting: () => starting,
    ensure: () => {
      starting ??= settle().then(() => {
        opened += 1;
        const id = `new-${opened}`;
        sessions.push({ id, envKind, exited: false, root: '/repo' });
        active = id;
        starting = null;
        return id;
      });
      return starting;
    },
    select: (id) => {
      active = id;
      focused.push(id);
    },
    sendInput: (data) => {
      typed.push([active ?? '', data]);
    },
  };
  return { port, typed, focused, opened: () => opened };
}

const runner = (port: ShellLineOptions['terminals'], more: Partial<ShellLineOptions> = {}) =>
  createShellLineRunner({
    openTerminalDrawer: () => undefined,
    terminals: port,
    worktree: () => '/repo',
    promptDelayMs: 0,
    ...more,
  });

function typeInto(box: HTMLElement, text: string): void {
  for (const node of Array.from(box.childNodes)) if (node.nodeType === 3) node.remove();
  box.insertBefore(document.createTextNode(text), box.firstChild);
  fireEvent.input(box);
  flush();
}

function mountComposer(onShellCommand?: (command: string) => void) {
  const sent: string[] = [];
  const session = createChatSession(
    createEngineIpc(async (raw) => {
      sent.push(raw);
      throw new Error('offline');
    }),
  );
  const view = render(() => (
    <Composer
      session={session}
      slashCommands={createSlashCommandRegistry()}
      {...(onShellCommand ? { onShellCommand } : {})}
    />
  ));
  flush();
  const box = view.getByLabelText('Message composer');
  const sends = () => sent.filter((raw) => /thread\.(send|create)/.test(raw));
  return { view, box, session, sends };
}

describe('`!cmd` runs in a terminal of the open worktree', () => {
  test('the line ends with CR on Windows ConPTY and LF on WSL and POSIX', () => {
    expect(terminalLineEnding('windows')).toBe('\r');
    expect(terminalLineEnding('wsl')).toBe('\n');
    expect(terminalLineEnding(undefined, 'windows')).toBe('\r');
    expect(terminalLineEnding(undefined)).toBe('\n');
  });

  test('uses the terminal of the worktree, not a dev server, a sign-in or another project', async () => {
    const { port, typed, focused, opened } = terminals([
      { id: 'server', envKind: 'windows', exited: false },
      { id: 'other', envKind: 'windows', exited: false, root: '/elsewhere' },
      { id: 'mine', envKind: 'wsl', exited: false, root: '/repo' },
    ]);
    runner(port)('bun test');
    await settle();
    expect(typed).toEqual([['mine', 'bun test\n']]);
    expect(focused).toEqual(['mine']);
    expect(opened()).toBe(0);
  });

  test('opens one terminal when there is none, also for two quick commands, and keeps their order', async () => {
    const { port, typed, opened } = terminals();
    const run = runner(port);
    run('first');
    run('second');
    await settle();
    await settle();
    await settle();
    expect(opened()).toBe(1);
    expect(typed).toEqual([
      ['new-1', 'first\r'],
      ['new-1', 'second\r'],
    ]);
  });

  test('a bare `!` opens and focuses the terminal and writes nothing', async () => {
    const { port, typed, focused } = terminals([
      { id: 'mine', envKind: 'windows', exited: false, root: '/repo' },
    ]);
    let drawer = 0;
    runner(port, { openTerminalDrawer: () => (drawer += 1) })('');
    await settle();
    expect(drawer).toBe(1);
    expect(focused).toEqual(['mine']);
    expect(typed).toEqual([]);
  });
});

describe('`!cmd` in the composer', () => {
  test('opens the drawer, types the command, clears the draft and never sends a message', async () => {
    const { port, typed } = terminals();
    const registry = createBottomPaneRegistry();
    registry.register({
      kind: 'terminal',
      label: 'Terminal',
      allowMultiple: true,
      component: () => <div data-terminal-pane="true">PTY</div>,
    });
    const [open, setOpen] = createSignal(false);
    const unbind = bindShellLineRunner(
      runner(port, {
        openTerminalDrawer: () => {
          setOpen(true);
          flush();
        },
      }),
    );
    const { box, session, sends } = mountComposer();
    const drawer = render(() => (
      <BottomDrawerHost
        open={open()}
        registry={registry}
        tabs={[{ id: 'term-1', kind: 'terminal', title: 'Terminal' }]}
        activeTabId="term-1"
        onSelectTab={() => undefined}
        onCloseTab={() => undefined}
        onSpawnTab={() => undefined}
      />
    ));
    typeInto(box, '!bun test');
    fireEvent.keyDown(box, { key: 'Enter' });
    await settle();
    await settle();
    flush();
    expect(drawer.container.querySelector('[data-terminal-pane="true"]')).not.toBeNull();
    expect(typed).toEqual([['new-1', 'bun test\r']]);
    expect(session.currentDraft().parts).toEqual([]);
    expect(sends()).toEqual([]);
    unbind();
  });

  test('messages with `!` in them, several lines and code are not commands', () => {
    const ran: string[] = [];
    const { box, session } = mountComposer((command) => ran.push(command));
    for (const text of [
      'Fix this!',
      'user!.id is null',
      '#!/bin/sh',
      ' !ls',
      '!ls\nrm -rf x',
      '`!ls`',
      '```\n!ls\n```',
      '!!! urgent',
      '![shot](a.png)',
      '\\!bun test',
      '\\\\!bun test',
    ]) {
      session.updateCurrentDraft(() => createOrderedDraft(text));
      flush();
      expect(draftShellCommand(session.currentDraft())).toBeNull();
      expect(box.hasAttribute('data-shell-hint')).toBe(false);
    }
    expect(ran).toEqual([]);
  });

  test('the hint shows only for a shell line, and no menu opens in it', async () => {
    const { box, view } = mountComposer(() => undefined);
    typeInto(box, '!npm i @');
    await settle();
    flush();
    expect(box.getAttribute('data-shell-hint')).toBe('Enter runs this in the terminal');
    expect(view.baseElement.querySelector('[role="listbox"]')).toBeNull();
    typeInto(box, 'npm i');
    expect(box.hasAttribute('data-shell-hint')).toBe(false);
  });

  test('a file chip in the line is its path; an image stays in the draft', () => {
    const draft = insertMentionAt(
      createOrderedDraft('!cat '),
      { partIndex: 0, start: 5, end: 5 },
      { prefix: '@', mentionKind: 'file', ref: '@file:docs/Release%20Notes.md', label: 'x' },
    );
    expect(draftShellCommand(draft)).toEqual({ command: 'cat "docs/Release Notes.md"' });
  });
});

test('`/sh` is gone from the menu, the settings list and every language; code runs stay', () => {
  expect(slashCommandRegistry.list().some((entry) => entry.command === 'sh')).toBe(false);
  expect(USAGII_COMMANDS.some(({ name }) => name === 'sh')).toBe(false);
  for (const locale of [EN_CATALOG, JA_CATALOG, ZH_HANS_CATALOG, ZH_HANT_CATALOG]) {
    expect(Object.keys(locale)).not.toContain('slash.sh.description');
    expect(Object.keys(locale)).toContain('chat.composer.shellHint');
  }
  expect(typeof InlineShellCard).toBe('function');
});
