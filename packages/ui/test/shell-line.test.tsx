import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { fileRef } from '@usagii/shared';
import { createSignal, flush } from 'solid-js';
import { Composer } from '../src/components/chat/Composer';
import { InlineShellCard } from '../src/features/chat/blocks/InlineShellCard';
import {
  draftShellCommand,
  shellWord,
  withoutShellCommand,
} from '../src/features/composer/shell-draft';
import { EN_CATALOG } from '../src/i18n/locales/en';
import { JA_CATALOG } from '../src/i18n/locales/ja';
import { ZH_HANS_CATALOG } from '../src/i18n/locales/zh-Hans';
import { ZH_HANT_CATALOG } from '../src/i18n/locales/zh-Hant';
import { createChatSession } from '../src/lib/chat-session';
import { createEngineIpc } from '../src/lib/engine-ipc';
import {
  attachForgeRef,
  createOrderedDraft,
  insertMentionAt,
  insertTextAt,
  reserveImageSlotAt,
  resolveImageSlot,
  toPlainPrompt,
  undo,
} from '../src/lib/ordered-draft';
import {
  bindShellLineRunner,
  createShellLineRunner,
  type ShellFamily,
  type ShellLine,
  type ShellLineOptions,
  terminalLineEnding,
} from '../src/lib/shell-line';
import { USAGII_COMMANDS } from '../src/lib/usagii-commands';
import { BottomDrawerHost } from '../src/primitives/bottom-drawer/BottomDrawerHost';
import { HotkeyScope, HotkeysProvider } from '../src/primitives/hotkeys';
import { GlobalToastStack } from '../src/primitives/shared';
import { appHotkeys } from '../src/registries/appHotkeys';
import { createBottomPaneRegistry } from '../src/registries/bottomPaneRegistry';
import {
  createSlashCommandRegistry,
  slashCommandRegistry,
} from '../src/registries/slashCommandRegistry';

afterEach(cleanup);

/** A line without a file in it reads the same in every shell. */
const line = (command: string) => () => command;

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
    place: () => ({ cwd: '/repo' }),
    sendInput: async (data, id) => {
      if (!sessions.some((session) => session.id === id && !session.exited)) return false;
      typed.push([id, data]);
      return true;
    },
  };
  const close = (id: string): void => {
    sessions.splice(
      sessions.findIndex((session) => session.id === id),
      1,
    );
    active = sessions[0]?.id ?? null;
  };
  return { port, typed, focused, close, opened: () => opened };
}

const runner = (port: ShellLineOptions['terminals'], more: Partial<ShellLineOptions> = {}) =>
  createShellLineRunner({
    openTerminalDrawer: () => undefined,
    terminals: port,
    promptDelayMs: 0,
    ...more,
  });

function typeInto(box: HTMLElement, text: string): void {
  for (const node of Array.from(box.childNodes)) if (node.nodeType === 3) node.remove();
  box.insertBefore(document.createTextNode(text), box.firstChild);
  fireEvent.input(box);
  flush();
}

function mountComposer(onShellCommand?: (line: ShellLine) => unknown) {
  const sent: string[] = [];
  const session = createChatSession(
    createEngineIpc(async (raw) => {
      sent.push(raw);
      throw new Error('offline');
    }),
  );
  const view = render(() => (
    <HotkeysProvider appHotkeys={appHotkeys} defaultOptions={{ platform: 'windows' }}>
      <HotkeyScope scope="composer">
        <Composer
          session={session}
          slashCommands={createSlashCommandRegistry()}
          {...(onShellCommand ? { onShellCommand } : {})}
        />
        <GlobalToastStack />
      </HotkeyScope>
    </HotkeysProvider>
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
    void runner(port)(line('bun test'));
    await settle();
    expect(typed).toEqual([['mine', 'bun test\n']]);
    expect(focused).toEqual(['mine']);
    expect(opened()).toBe(0);
  });

  test('opens one terminal when there is none, also for two quick commands, and keeps their order', async () => {
    const { port, typed, opened } = terminals();
    const run = runner(port);
    void run(line('first'));
    void run(line('second'));
    await settle();
    await settle();
    await settle();
    expect(opened()).toBe(1);
    expect(typed).toEqual([
      ['new-1', 'first\r'],
      ['new-1', 'second\r'],
    ]);
  });

  test('a command goes to the worktree it was typed in, also after another one was opened', async () => {
    const { port, typed, focused } = terminals([
      { id: 'a', envKind: 'windows', exited: false, root: '/a' },
      { id: 'b', envKind: 'windows', exited: false, root: '/b' },
    ]);
    let open = '/a';
    const ran = runner({ ...port, place: () => ({ cwd: open }) })(line('git clean -fd'));
    open = '/b';
    expect(await ran).toBe(true);
    expect(typed).toEqual([['a', 'git clean -fd\r']]);
    expect(focused).toEqual([]);
  });

  test('a terminal that closed before it was ready gets nothing, and neither does another one', async () => {
    const { port, typed, close } = terminals([
      { id: 'other', envKind: 'windows', exited: false, root: '/elsewhere' },
    ]);
    const ran = runner(port, { promptDelayMs: 20 })(line('bun test'));
    await settle();
    await settle();
    close('new-1');
    expect(await ran).toBe(false);
    expect(typed).toEqual([]);
  });

  test('a bare `!` opens and focuses the terminal and writes nothing', async () => {
    const { port, typed, focused } = terminals([
      { id: 'mine', envKind: 'windows', exited: false, root: '/repo' },
    ]);
    let drawer = 0;
    void runner(port, { openTerminalDrawer: () => (drawer += 1) })(line(''));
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

  test('a command no terminal took comes back into the draft, with its undo steps', async () => {
    const { box, session } = mountComposer(async () => false);
    typeInto(box, '!bun');
    typeInto(box, '!bun test');
    const { undoStack } = session.currentDraft();
    expect(undoStack.length).toBeGreaterThan(0);
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(session.currentDraft().parts).toEqual([]);
    await settle();
    flush();
    expect(session.currentDraft().parts).toMatchObject([{ kind: 'text', text: '!bun test' }]);
    expect(session.currentDraft().undoStack).toEqual(undoStack);
  });

  test('a command that fails after new words were typed says so, and the words stay', async () => {
    let answer = (_ran: boolean): void => undefined;
    const { box, session, view } = mountComposer(
      () =>
        new Promise<boolean>((resolve) => {
          answer = resolve;
        }),
    );
    typeInto(box, '!bun test');
    fireEvent.keyDown(box, { key: 'Enter' });
    typeInto(box, 'new words');
    answer(false);
    await settle();
    flush();
    expect(toPlainPrompt(session.currentDraft())).toBe('new words');
    expect(view.baseElement.textContent).toContain('“!bun test” didn’t run');
  });

  test('the effort shortcut opens nothing while its button is hidden', async () => {
    const { box, view } = mountComposer(() => undefined);
    const slider = () => view.baseElement.querySelector('[role="slider"]');
    const press = async () => {
      fireEvent.keyDown(box, { key: 't', code: 'KeyT', ctrlKey: true });
      fireEvent.keyUp(box, { key: 't', code: 'KeyT', ctrlKey: true });
      await settle();
      flush();
    };
    typeInto(box, '!echo ok');
    await press();
    expect(slider()).toBeNull();
    typeInto(box, 'hello');
    await press();
    expect(slider()).not.toBeNull();
    // One that is open closes when a command comes back into the draft.
    typeInto(box, '!echo ok');
    await new Promise((resolve) => setTimeout(resolve, 400));
    flush();
    expect(slider()).toBeNull();
  });

  test('ids stay unique when the draft was emptied before a failed command came back', async () => {
    let answer = (_ran: boolean): void => undefined;
    const { box, session } = mountComposer(
      () =>
        new Promise<boolean>((resolve) => {
          answer = resolve;
        }),
    );
    session.updateCurrentDraft(() =>
      insertMentionAt(
        createOrderedDraft('!cat  now'),
        { partIndex: 0, start: 5, end: 5 },
        { prefix: '@', mentionKind: 'file', ref: '@file:a.ts', label: 'a.ts' },
      ),
    );
    flush();
    const { nextSeq } = session.currentDraft();
    fireEvent.keyDown(box, { key: 'Enter' });
    session.updateCurrentDraft(() => createOrderedDraft());
    answer(false);
    await settle();
    flush();
    expect(session.currentDraft().parts).toHaveLength(3);
    expect(session.currentDraft().nextSeq).toBe(nextSeq);
  });

  test('two commands that both fail can both be had back', async () => {
    const answers: ((ran: boolean) => void)[] = [];
    const { box, session } = mountComposer(
      () => new Promise<boolean>((resolve) => answers.push(resolve)),
    );
    for (const text of ['!echo FIRST', '!echo SECOND']) {
      typeInto(box, text);
      fireEvent.keyDown(box, { key: 'Enter' });
      flush();
    }
    for (const answer of answers) answer(false);
    await settle();
    flush();
    expect(toPlainPrompt(session.currentDraft())).toBe('!echo SECOND');
    const seen: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      session.updateCurrentDraft(undo);
      flush();
      seen.push(toPlainPrompt(session.currentDraft()));
    }
    expect(seen).toContain('!echo FIRST');
  });

  test('messages with `!` in them, several lines and code are not commands', () => {
    const ran: string[] = [];
    const { box, session } = mountComposer((command) => ran.push(command('posix') ?? ''));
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
      expect(box.hasAttribute('data-shell')).toBe(false);
    }
    expect(ran).toEqual([]);
  });

  test('the box looks like a terminal only for a shell line, and no menu opens in it', async () => {
    const { box, view } = mountComposer(() => undefined);
    typeInto(box, '!npm i @');
    await settle();
    flush();
    expect(box.getAttribute('data-shell')).toBe('true');
    expect(view.baseElement.querySelector('[role="listbox"]')).toBeNull();
    typeInto(box, 'npm i');
    expect(box.hasAttribute('data-shell')).toBe(false);
  });

  test('a file from the picker is its path too', () => {
    const draft = attachForgeRef(createOrderedDraft('!cat '), {
      refId: 'file:docs/test.txt',
      label: 'test.txt',
      kindTag: 'file',
    });
    expect(draftShellCommand(draft)?.('posix')).toBe('cat docs/test.txt');
    expect(withoutShellCommand(draft.parts)).toEqual([]);
  });

  test('a picture that finished loading meanwhile stays loaded when the command comes back', async () => {
    let answer = (_ran: boolean): void => undefined;
    const { box, session } = mountComposer(
      () =>
        new Promise<boolean>((resolve) => {
          answer = resolve;
        }),
    );
    typeInto(box, '!cat ');
    session.updateCurrentDraft((prev) => reserveImageSlotAt(prev, { label: 'a.png' }).state);
    session.updateCurrentDraft((prev) => insertTextAt(prev, 'more'));
    flush();
    fireEvent.keyDown(box, { key: 'Enter' });
    const image = () => session.currentDraft().parts.find((part) => part.kind === 'image');
    const slotId = image()?.slotId ?? '';
    session.updateCurrentDraft((prev) =>
      resolveImageSlot(prev, slotId, {
        digest: 'a'.repeat(64),
        mediaType: 'image/png',
        width: 1,
        height: 1,
      }),
    );
    answer(false);
    await settle();
    flush();
    expect(session.currentDraft().parts.some((part) => part.kind === 'text')).toBe(true);
    expect(image()).toMatchObject({ status: 'ready' });
    session.updateCurrentDraft(undo);
    flush();
    expect(image()).toMatchObject({ status: 'ready' });
  });

  test('a file chip in the line is its path; an image stays in the draft', () => {
    const draft = insertMentionAt(
      createOrderedDraft('!cat '),
      { partIndex: 0, start: 5, end: 5 },
      { prefix: '@', mentionKind: 'file', ref: '@file:docs/Release%20Notes.md', label: 'x' },
    );
    expect(draftShellCommand(draft)?.('unknown')).toBe('cat "docs/Release Notes.md"');
  });
});

describe('a file name in a shell line never runs', () => {
  const words = (name: string) =>
    (['posix', 'powershell', 'cmd', 'unknown'] as const).map((shell) => shellWord(name, shell));

  test('plain names stay as they are, a space is quoted the same way everywhere', () => {
    expect(words('README.md')).toEqual(['README.md', 'README.md', 'README.md', 'README.md']);
    expect(words('src/a.ts')).toEqual(['src/a.ts', 'src/a.ts', '"src/a.ts"', 'src/a.ts']);
    expect(words('a b.md')).toEqual(['"a b.md"', '"a b.md"', '"a b.md"', '"a b.md"']);
    expect(shellWord('-rf', 'posix')).toBe('./-rf');
  });

  test('quotes, separators and variables are quoted for the shell that reads them', () => {
    expect(words("a';calc;'.txt")).toEqual([
      "'a'\\'';calc;'\\''.txt'",
      "'a'';calc;''.txt'",
      `"a';calc;'.txt"`,
      null,
    ]);
    // PowerShell takes a curly quote for a straight one.
    expect(shellWord('a\u2019;calc', 'powershell')).toBe("'a\u2019\u2019;calc'");
    expect(shellWord('$(calc)', 'posix')).toBe("'$(calc)'");
    expect(shellWord('a\\', 'posix')).toBe("'a'\\\\''");
    expect(shellWord('@args', 'powershell')).toBe('"@args"');
    expect(shellWord('%PATH%.txt', 'cmd')).toBeNull();
  });

  test('PowerShell refuses what a script run by cmd would act on', () => {
    expect(shellWord('a&calc.txt', 'powershell')).toBeNull();
    expect(shellWord('%PATH%.txt', 'powershell')).toBeNull();
    expect(shellWord('R&D notes.md', 'powershell')).toBe("'R&D notes.md'");
  });

  test('a name that needs quotes is refused inside quotes the person opened', () => {
    const typed = (before: string, name: string, after = '') =>
      draftShellCommand(
        insertMentionAt(
          createOrderedDraft(`${before}${after}`),
          { partIndex: 0, start: before.length, end: before.length },
          { prefix: '@', mentionKind: 'file', ref: `@file:${name}`, label: 'x' },
        ),
      )?.('posix');
    const evil = 'a$(id).txt';
    expect(typed('!cat ', evil)).toBe("cat 'a$(id).txt'");
    expect(typed('!printf "%s" ', evil)).toBe(`printf "%s" 'a$(id).txt'`);
    for (const before of [
      '!cat "',
      "!cat '",
      '!cat `',
      '!cat "$(cat ',
      '!echo "$(printf %s "',
      '!echo "${x:-"',
      '!echo ${x:-',
      '!echo "a\\" ',
      '!cat \\',
    ]) {
      expect(typed(before, evil, '"')).toBeNull();
    }
    expect(typed('!echo $((', evil, '))')).toBeNull();
    expect(typed('!echo $(cat ', evil, ')')).toBe("echo $(cat 'a$(id).txt' )");
    // Nothing runs there, but the space after the chip would make it another file.
    for (const before of ['!cat "', "!cat '", '!grep "a\\" ', '!echo "$(printf %s "']) {
      expect(typed(before, 'src/a.ts', '"')).toBeNull();
    }
    expect(typed('!cat "$(cat ', 'src/a.ts', ')"')).toBe('cat "$(cat src/a.ts )"');
    expect(typed('!echo "$(echo $(echo x) ', 'a.txt', ')"')).toBe(
      'echo "$(echo $(echo x) a.txt )"',
    );
    expect(typed('!grep "\\.ts$" ', 'src/a.ts')).toBe('grep "\\.ts$" src/a.ts');
    for (const before of [
      "!echo $'it\\'s' ",
      '!echo "`printf \'"\'`" ',
      '!echo "$(case x in x) cat ',
    ]) {
      expect(typed(before, 'a.txt')).toBe(`${before.slice(1)}a.txt`);
    }
  });

  test('each shell has its own signs: `--%` and the escape in front of a quote', () => {
    const typed = (before: string, name: string, shell: ShellFamily = 'powershell') =>
      draftShellCommand(
        insertMentionAt(
          createOrderedDraft(before),
          { partIndex: 0, start: before.length, end: before.length },
          { prefix: '@', mentionKind: 'file', ref: fileRef(name), label: 'x' },
        ),
      )?.(shell);
    // After it PowerShell passes quotes on as text.
    expect(typed('!cmd /c echo ', 'R&echo X .txt')).toBe("cmd /c echo 'R&echo X .txt'");
    expect(typed('!cmd /c echo --% ', 'R&echo X .txt')).toBeNull();
    expect(typed('!cmd /c echo --% ', 'a.txt')).toBe('cmd /c echo --% a.txt');
    expect(typed('!echo --% ', 'a b.txt', 'posix')).toBe('echo --% "a b.txt"');
    expect(typed('!dir "C:\\temp\\" ', 'a.txt')).toBe('dir "C:\\temp\\" a.txt');
    expect(typed('!dir "C:\\temp\\" ', 'a.txt', 'cmd')).toBe('dir "C:\\temp\\" a.txt');
    expect(typed('!echo "a`" ', 'a.txt')).toBeNull();
  });

  test('a control character is refused by every shell', () => {
    expect(words('a\u0003b')).toEqual([null, null, null, null]);
    expect(words('a\nb')).toEqual([null, null, null, null]);
  });

  test('the quoting follows the terminal, and what cannot be written runs nothing', async () => {
    const cat: ShellLine = (shell) => {
      const word = shellWord("it's.txt", shell);
      return word && `cat ${word}`;
    };
    const run = async (terminal: Partial<Session>) => {
      const { port, typed } = terminals([
        { id: 't', envKind: 'windows', exited: false, root: '/repo', ...terminal },
      ]);
      const ran = await runner(port)(cat);
      return { ran, typed: typed.map(([, text]) => text) };
    };
    expect(await run({ profile: 'pwsh' })).toEqual({
      ran: true,
      typed: ["cat 'it''s.txt'\r"],
    });
    expect(await run({ envKind: 'wsl' })).toEqual({
      ran: true,
      typed: ["cat 'it'\\''s.txt'\n"],
    });
    expect(await run({})).toEqual({ ran: false, typed: [] });
  });
});

test('`/sh` is gone from the menu, the settings list and every language; code runs stay', () => {
  expect(slashCommandRegistry.list().some((entry) => entry.command === 'sh')).toBe(false);
  expect(USAGII_COMMANDS.some(({ name }) => name === 'sh')).toBe(false);
  for (const locale of [EN_CATALOG, JA_CATALOG, ZH_HANS_CATALOG, ZH_HANT_CATALOG]) {
    expect(Object.keys(locale)).not.toContain('slash.sh.description');
    expect(Object.keys(locale)).toContain('chat.composer.shellRun');
  }
  expect(typeof InlineShellCard).toBe('function');
});
