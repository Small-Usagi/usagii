import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
import { Composer } from '../src/components/chat/Composer';
import { bindComposerMentionProviders } from '../src/features/composer/bind-mention-providers';
import { ComposerTriggerPopover } from '../src/features/composer/ComposerTriggerPopover';
import {
  type ContextRow,
  contextRowDetail,
  contextRowName,
  contextScope,
  searchContext,
} from '../src/features/composer/context-tabs';
import { shellCommandText, shellRefusal } from '../src/features/composer/shell-draft';
import { createI18n } from '../src/i18n/catalog';
import { createChatSession } from '../src/lib/chat-session';
import { createEngineIpc } from '../src/lib/engine-ipc';
import { createOrderedDraft, insertMentionAt } from '../src/lib/ordered-draft';
import {
  bindShellLineRunner,
  type ShellLine,
  type ShellTarget,
  shellTargetOf,
} from '../src/lib/shell-line';
import { Button } from '../src/primitives/controls/Button';
import { ModalShell } from '../src/primitives/modal/ModalShell';
import { PrimitiveI18nProvider } from '../src/primitives/shared';
import { createMentionProviderRegistry } from '../src/registries/mentionRegistry';
import { createSlashCommandRegistry } from '../src/registries/slashCommandRegistry';

afterEach(cleanup);

const wait = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

function makeRegistry() {
  const registry = createMentionProviderRegistry();
  const files = ['src/agents.md', 'src/a.ts', 'src/b.ts', 'src/c.ts', 'docs/login.md'];
  bindComposerMentionProviders(registry, {
    agents: () => [{ id: 'explore', name: 'Explorer' }],
    threads: () => [{ threadId: 't-1', title: 'Login plan' }],
    commits: () => [{ oid: 'a1b2c3d4e5f6a7b8', subject: 'Fix the login' }],
    searchProject: async (kind, words) =>
      (kind === 'file' ? files : ['src']).filter((path) => path.includes(words)),
    hasGitRepo: () => true,
    terminalOutput: () => 'out',
  });
  return registry;
}
const search = (query: string, chosen: Parameters<typeof searchContext>[1] = null) =>
  searchContext(makeRegistry(), chosen, query, 50);
const groupsOf = (rows: readonly ContextRow[]) => [...new Set(rows.map((row) => row.group))];

describe('what the `@` menu lists', () => {
  test('All shows up to three rows of each kind under its heading, and nothing that cannot be picked', async () => {
    const rows = await search('');
    expect(groupsOf(rows)).toEqual(['files', 'changes', 'running', 'agents', 'sessions']);
    for (const group of groupsOf(rows)) {
      expect(rows.filter((row) => row.group === group).length).toBeLessThanOrEqual(3);
    }
    expect(rows.some((row) => row.disabled || row.scope)).toBe(false);
  });

  test('a category word lists only its own kind, with or without the colon', async () => {
    for (const query of ['file', 'files', 'file:', 'File:']) {
      const rows = await search(query);
      expect(rows.length).toBe(5);
      expect(rows.every((row) => row.kind === 'file')).toBe(true);
    }
    for (const query of ['agents', 'agent:']) {
      const rows = await search(query);
      expect(rows[0]?.ref).toBe('@agent:explore');
      expect(rows.every((row) => row.ref.startsWith('@agent:'))).toBe(true);
    }
    expect((await search('file:log')).map((row) => row.ref)).toEqual(['@file:docs/login.md']);
    expect((await search('session:login')).map((row) => row.ref)).toEqual(['@thread:t-1']);
  });

  test('a file whose name starts with a category word is still found', async () => {
    expect(contextScope('agents.md')).toBeNull();
    expect((await search('agents.md')).map((row) => row.ref)).toEqual(['@file:src/agents.md']);
  });

  test('the heading with the best match comes first, and typed text is not offered as a name', async () => {
    const rows = await search('fix the');
    expect(rows[0]).toMatchObject({ kind: 'commit', group: 'changes' });
    expect(rows.some((row) => row.literal)).toBe(false);
    expect((await search('symbol:runTurn'))[0]?.ref).toBe('@symbol:runTurn');
  });

  test('a chosen tab wins over a category typed for another one', async () => {
    const rows = await search('file:login', 'sessions');
    expect(rows.map((row) => row.ref)).toEqual(['@thread:t-1']);
  });

  test('a file reads name first, then its folder', async () => {
    const [row] = await search('file:login');
    if (!row) throw new Error('no row');
    expect([contextRowName(row), contextRowDetail(row)]).toEqual(['login.md', 'docs']);
  });
});

describe('the `@` menu', () => {
  const candidates: ContextRow[] = [
    {
      id: 'f',
      prefix: '@',
      kind: 'file',
      ref: '@file:docs/login.md',
      label: 'docs/login.md',
      group: 'files',
    },
    {
      id: 's',
      prefix: '@',
      kind: 'thread',
      ref: '@thread:t-1',
      label: 'Login plan',
      group: 'sessions',
    },
  ];
  function mountMenu(rows: readonly ContextRow[], query = 'log') {
    const narrowed: string[] = [];
    const [active, setActive] = createSignal(0);
    render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <ComposerTriggerPopover
          open
          prefix="@"
          tab="all"
          query={query}
          candidates={rows}
          activeIndex={active()}
          anchorEl={() => undefined}
          onNarrow={(word) => narrowed.push(word)}
          onHover={setActive}
          onPick={() => undefined}
          onClose={() => undefined}
        />
      </PrimitiveI18nProvider>
    ));
    flush();
    return { narrowed, setActive };
  }

  test('marks the typed letters, and a click on a heading types its category without taking the focus', async () => {
    const { narrowed } = mountMenu(candidates);
    const [file] = await screen.findAllByRole('option');
    expect(file?.textContent).toBe('login.mddocs');
    expect(file?.querySelector('.ura-cmp-trigger-match')?.textContent).toBe('log');
    const heading = screen.getByText('@session:').closest('button');
    if (!heading) throw new Error('no heading');
    expect(fireEvent.mouseDown(heading)).toBe(false);
    fireEvent.click(heading);
    expect(narrowed).toEqual(['session']);
  });

  test('the whole path shows once the pointer rests on a file, and not for a session', async () => {
    mountMenu(candidates);
    const [file, session] = await screen.findAllByRole('option');
    if (!file || !session) throw new Error('no rows');
    expect(screen.queryByText('docs/login.md')).toBeNull();
    fireEvent.pointerMove(file);
    await wait(450);
    expect(screen.getByRole('tooltip').textContent).toBe('docs/login.md');
    fireEvent.pointerMove(session);
    await wait(450);
    expect(screen.queryByRole('tooltip')?.getAttribute('data-state')).not.toBe('open');
  });

  test('a scroll cancels the path of the row the pointer was on', async () => {
    mountMenu(candidates);
    const [file] = await screen.findAllByRole('option');
    if (!file) throw new Error('no rows');
    fireEvent.pointerMove(file);
    fireEvent.scroll(file.parentElement as HTMLElement);
    await wait(450);
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.pointerMove(file);
    await wait(450);
    expect(screen.getByRole('tooltip').textContent).toBe('docs/login.md');
  });

  test('a new search keeps the rows that are still there, with what they now say', async () => {
    const [rows, setRows] = createSignal<readonly ContextRow[]>(candidates);
    const [query, setQuery] = createSignal('');
    const picked: string[] = [];
    render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <ComposerTriggerPopover
          open
          prefix="@"
          tab="all"
          query={query()}
          candidates={rows()}
          activeIndex={0}
          anchorEl={() => undefined}
          onHover={() => undefined}
          onPick={(row) => picked.push(row.label)}
          onClose={() => undefined}
        />
      </PrimitiveI18nProvider>
    ));
    const [, session] = await screen.findAllByRole('option');
    const list = screen.getByRole('listbox');
    list.scrollTop = 40;
    setQuery('plan');
    setRows([{ ...(candidates[1] as ContextRow), label: 'Logout plan' }]);
    flush();
    expect(screen.getAllByRole('option')).toEqual([session as HTMLElement]);
    expect(session?.textContent).toBe('Logout plan');
    expect(session?.id).toBe('ura-cmp-trigger-menu-opt-0');
    expect(session?.getAttribute('aria-selected')).toBe('true');
    expect(list.scrollTop).toBe(0);
    fireEvent.pointerDown(session as HTMLElement);
    expect(picked).toEqual(['Logout plan']);
  });

  test('only the list scrolls: the tabs and the keys are outside of it', async () => {
    mountMenu(candidates);
    await screen.findAllByRole('option');
    const list = screen.getByRole('listbox');
    expect(list.closest('[data-popover-surface]')?.getAttribute('data-scroll')).toBe('content');
    for (const part of ['.ura-cmp-trigger-tabs', '.ura-slash-keys']) {
      const found = document.querySelector(part);
      expect(found).not.toBeNull();
      expect(list.contains(found)).toBe(false);
    }
  });

  test('says what found nothing', () => {
    mountMenu([], 'zzz');
    expect(screen.getByText('No match for “zzz”.')).toBeTruthy();
  });
});

const withFile = (before: string, name: string) =>
  insertMentionAt(
    createOrderedDraft(before),
    { partIndex: 0, start: before.length, end: before.length },
    { prefix: '@', mentionKind: 'file', ref: `@file:${name}`, label: name },
  );

describe('a `!cmd` in the composer', () => {
  test('the target is the terminal of the open project, or a new one', () => {
    const own = {
      id: 'a',
      envKind: 'windows' as const,
      profile: 'cmd',
      exited: false,
      root: '/repo',
    };
    const at = (sessions: (typeof own)[], opening = false) =>
      shellTargetOf({
        sessions: () => sessions,
        active: () => sessions[0],
        place: () => ({ cwd: '/repo' }),
        starting: () => (opening ? Promise.resolve('b') : null),
      });
    // The line waits for a terminal that is starting, also when another one is selected.
    expect(at([own], true)).toMatchObject({ isNew: true, profile: null, family: null });
    expect(at([own])).toEqual({ profile: 'cmd', family: 'cmd', isNew: false, cwd: '/repo' });
    for (const other of [
      { ...own, exited: true },
      { ...own, root: '/x' },
    ]) {
      expect(at([other])).toMatchObject({ isNew: true, family: null });
    }
  });

  test('the text of a command is what was typed and the path, without attachment markup', () => {
    expect(shellCommandText(withFile('!cat ', 'docs/a&b.txt'))).toBe('!cat docs/a&b.txt');
  });

  test('a refusal names its cause', () => {
    const why = (before: string, name: string, shell: Parameters<typeof shellRefusal>[1]) =>
      shellRefusal(withFile(before, name), shell);
    expect(why('!cat ', 'a&calc.txt', 'powershell')).toMatchObject({ reason: 'sign', sign: '&' });
    expect(why('!cat ', 'a&calc.txt', 'posix')).toBeNull();
    expect(why('!cat ', "it's.txt", 'unknown')).toMatchObject({ reason: 'unknown' });
    expect(why('!cat "', 'a$(id).txt', 'posix')).toMatchObject({ reason: 'quotes' });
    // Before there is a terminal only what no shell takes is refused.
    expect(why('!cat ', 'a\nb', null)).toMatchObject({ reason: 'hidden' });
    expect(why('!cat ', 'a&calc.txt', null)).toBeNull();
    expect(why('cat ', 'a&calc.txt', 'powershell')).toBeNull();
  });

  function mount(target: ShellTarget) {
    const ran: ShellLine[] = [];
    const unbind = bindShellLineRunner(
      async (line) => {
        ran.push(line);
        return true;
      },
      () => target,
    );
    const session = createChatSession(
      createEngineIpc(async () => {
        throw new Error('offline');
      }),
    );
    const view = render(() => (
      <Composer session={session} slashCommands={createSlashCommandRegistry()} />
    ));
    flush();
    return { ran, session, view, unbind, box: view.getByLabelText('Message composer') };
  }
  const powershell: ShellTarget = {
    profile: 'pwsh',
    family: 'powershell',
    isNew: false,
    cwd: 'C:\\code\\shop',
  };

  test('the toolbar says where the line goes, and the send button runs it', async () => {
    const { session, view, ran, unbind } = mount(powershell);
    expect(view.container.querySelector('.ura-cmp-shell-target')).toBeNull();
    session.updateCurrentDraft(() => createOrderedDraft('!bun test'));
    flush();
    const target = view.container.querySelector('.ura-cmp-shell-target');
    expect(target?.textContent).toContain('shop');
    fireEvent.click(view.getByRole('button', { name: 'Run in terminal' }));
    await wait();
    expect(ran.map((line) => line('powershell'))).toEqual(['bun test']);
    unbind();
  });

  test('a refused file is explained before Enter; Enter goes to Remove file, which keeps the command', async () => {
    const { session, view, box, ran, unbind } = mount(powershell);
    session.updateCurrentDraft(() => withFile('!cat ', 'a&calc.txt'));
    flush();
    await wait();
    expect(view.getByText(/would misread the & in this file name/)).toBeTruthy();
    expect(box.querySelector('[data-refused]')).not.toBeNull();
    expect(view.getByRole('button', { name: 'Run in terminal' }).hasAttribute('disabled')).toBe(
      true,
    );
    fireEvent.keyDown(box, { key: 'Enter' });
    await wait();
    expect(ran).toEqual([]);
    const remove = view.getByRole('button', { name: 'Remove file' });
    expect(document.activeElement).toBe(remove);
    fireEvent.click(remove);
    flush();
    expect(session.currentDraft().parts.map((part) => part.kind)).toEqual(['text']);
    expect(view.queryByRole('button', { name: 'Remove file' })).toBeNull();
    expect(session.currentDraft().parts[0]).toMatchObject({
      text: expect.stringMatching(/^!cat\s+$/),
    });
    unbind();
  });
});

test('a dialog starts on the element marked as its safe answer', async () => {
  render(() => (
    <PrimitiveI18nProvider i18n={createI18n('en')}>
      <ModalShell open onClose={() => undefined} title="Run?">
        <Button>First</Button>
        <Button ref={(el) => el.setAttribute('data-modal-focus', 'true')}>Safe</Button>
      </ModalShell>
    </PrimitiveI18nProvider>
  ));
  await wait(50);
  expect(document.activeElement?.textContent).toBe('Safe');
});
