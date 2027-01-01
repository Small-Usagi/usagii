import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, screen, waitFor } from '@solidjs/testing-library';
import {
  type AppEventData,
  type GithubItem,
  parseUserTurnEnvelope,
  serializeUserTurnEnvelope,
} from '@usagii/shared';
import { createSignal, flush } from 'solid-js';
import { ComposerInlineEditor } from '../src/components/chat/composer/ComposerInlineEditor';
import { GithubChipMenu } from '../src/components/chat/composer/GithubChipMenu';
import { MessageText } from '../src/components/chat/timeline/UserPromptBubble';
import { GithubAttachWindow } from '../src/features/github/GithubAttachWindow';
import { createI18n } from '../src/i18n/catalog';
import { type AppRpc, AppRpcContext } from '../src/lib/app-rpc';
import { type GithubMention, githubMention, timeAgo } from '../src/lib/github-attach';
import {
  createOrderedDraft,
  draftTitle,
  insertMentionAt,
  insertTextAt,
  setMentionResolution,
  toPlainPrompt,
} from '../src/lib/ordered-draft';
import { appendPromptToDraft } from '../src/lib/sent-prompt-draft';
import { promptWithNames, sentReferences } from '../src/lib/sent-references';
import { PrimitiveI18nProvider } from '../src/primitives/shared';

afterEach(cleanup);

const item = (over: Partial<GithubItem>): GithubItem => ({
  repo: 'acme/app',
  kind: 'pr',
  number: 12,
  title: 'Faster start',
  author: 'mika',
  updatedAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
  state: 'open',
  draft: false,
  yourBranch: false,
  comments: 0,
  checks: null,
  ...over,
});
const OPEN = [
  item({ number: 12, checks: { state: 'failed', failed: 2 } }),
  item({ number: 14, title: 'Dark window', yourBranch: true }),
  item({ kind: 'issue', number: 7, title: 'It is slow' }),
];
type Found = Omit<AppEventData<'github.found'>, 'id'>;
type Read = Omit<AppEventData<'github.read'>, 'id'>;
const READ: Read = {
  outcome: 'ok',
  content: 'the text',
  tokens: 2400,
  masked: 0,
  available: ['changes', 'comments'],
};

function fakeEngine(
  options: { find?: (query: string) => Found; read?: (n: number) => Read | null } = {},
) {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const listeners = new Map<string, Set<(data: unknown) => void>>();
  const emit = (topic: string, data: unknown): void => {
    for (const listener of listeners.get(topic) ?? []) listener(data);
  };
  const find = options.find ?? (() => ({ outcome: 'ok', repo: 'acme/app', items: OPEN }) as Found);
  const read = options.read ?? (() => READ);
  const rpc = {
    call: async (method: string, params: Record<string, unknown> = {}) => {
      calls.push({ method, params });
      if (method === 'github.find') {
        const answer = find(String(params.query));
        queueMicrotask(() => emit('github.found', { id: params.id, ...answer }));
      }
      if (method === 'github.read') {
        const answer = read(Number(params.number));
        if (answer) queueMicrotask(() => emit('github.read', { id: params.id, ...answer }));
      }
      return {};
    },
    on: (topic: string, listener: (data: unknown) => void) => {
      const set = listeners.get(topic) ?? new Set();
      listeners.set(topic, set.add(listener));
      return () => set.delete(listener);
    },
    onReconnect: () => () => {},
  } as unknown as AppRpc;
  return { rpc, calls, emit };
}

function openWindow(engine = fakeEngine(), first: 'pr' | 'issue' = 'pr') {
  const attached: GithubMention[][] = [];
  const opened: string[] = [];
  let closed = 0;
  const view = render(() => (
    <AppRpcContext value={engine.rpc}>
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <GithubAttachWindow
          chat={{ threadId: 't-1' }}
          first={first}
          onAttach={(mentions) => attached.push([...mentions])}
          onClose={() => {
            closed += 1;
          }}
          openUrl={(url) => opened.push(url)}
        />
      </PrimitiveI18nProvider>
    </AppRpcContext>
  ));
  const field = (): HTMLInputElement => screen.getByRole('combobox');
  const press = (key: string): boolean => fireEvent.keyDown(field(), { key });
  const type = (value: string): boolean => fireEvent.input(field(), { target: { value } });
  const rows = (): string[] =>
    screen
      .queryAllByRole('option')
      .map((row) => row.querySelector('.ura-gh-title')?.textContent ?? '');
  return { view, ...engine, attached, opened, closed: () => closed, field, press, type, rows };
}

describe('GithubAttachWindow', () => {
  test('lists open items, your branch first, with their checks', async () => {
    const w = openWindow();
    await waitFor(() => expect(w.rows()).toEqual(['Dark window', 'Faster start', 'It is slow']));
    expect(screen.getByText('2 failed')).toBeTruthy();
    expect(screen.getByText('Your branch')).toBeTruthy();
    expect(screen.getByText('#12 by mika, 2 hours ago')).toBeTruthy();
    expect(w.calls[0]?.params.chat).toEqual({ threadId: 't-1' });
    expect((screen.getByRole('button', { name: 'Attach' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  test('opened for an issue, issues come first', async () => {
    const w = openWindow(fakeEngine(), 'issue');
    await waitFor(() => expect(w.rows()[0]).toBe('It is slow'));
  });

  test('works by keyboard: move, pick two, drop one, attach', async () => {
    const w = openWindow();
    await waitFor(() => expect(w.rows()).toHaveLength(3));
    w.press('ArrowDown');
    w.press('Enter');
    await waitFor(() => expect(screen.getByText('1 selected, about 2k tokens')).toBeTruthy());
    expect(screen.getAllByRole('option')[1]?.getAttribute('aria-checked')).toBe('true');
    w.type('slow');
    await waitFor(() => expect(w.rows()[0]).toBe('It is slow'));
    w.press('Enter');
    expect(w.field().value).toBe('');
    await waitFor(() => expect(screen.getByText('2 selected, about 5k tokens')).toBeTruthy());
    w.press('Backspace');
    await waitFor(() => expect(screen.getByText('1 selected, about 2k tokens')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: 'Attach' }));
    expect(w.closed()).toBe(1);
    expect(w.attached).toEqual([
      [
        {
          prefix: '@',
          mentionKind: 'pr',
          ref: '@pr:12',
          label: '#12 Faster start',
          tokenCount: 2400,
          secretWarnings: 0,
          content: 'the text',
          github: {
            repo: 'acme/app',
            kind: 'pr',
            number: 12,
            include: ['changes', 'comments'],
            available: ['changes', 'comments'],
          },
        },
      ],
    ]);
  });

  test('a mouse resting where the rows appear does not take the highlight; moving it does', async () => {
    const w = openWindow();
    await waitFor(() => expect(w.rows()).toHaveLength(3));
    const rows = screen.getAllByRole('option');
    const highlighted = () => rows.findIndex((row) => row.getAttribute('aria-selected') === 'true');
    fireEvent.pointerEnter(rows[2] as HTMLElement);
    expect(highlighted()).toBe(0);
    fireEvent.pointerMove(rows[2] as HTMLElement);
    expect(highlighted()).toBe(2);
  });

  test('typing filters at once, then shows what GitHub adds, closed ones last', async () => {
    const w = openWindow(
      fakeEngine({
        find: (query) => ({
          outcome: 'ok',
          repo: 'acme/app',
          items: query ? [item({ number: 3, title: 'Old start', state: 'merged' })] : OPEN,
        }),
      }),
    );
    await waitFor(() => expect(w.rows()).toHaveLength(3));
    w.type('start');
    await waitFor(() => expect(w.rows()).toEqual(['Faster start']));
    await waitFor(() => expect(w.rows()).toEqual(['Faster start', 'Old start']));
    expect(screen.getByText('Merged')).toBeTruthy();
    expect(w.calls.filter((call) => call.method === 'github.find')).toHaveLength(2);
  });

  test('an item of another repository keeps its full name in the reference', async () => {
    const other = item({ repo: 'else/where', number: 5, title: 'From afar' });
    const w = openWindow(
      fakeEngine({
        find: (query) => ({ outcome: 'ok', repo: 'acme/app', items: query ? [other] : [] }),
      }),
    );
    await waitFor(() => expect(screen.getByText(/No open pull requests or issues/)).toBeTruthy());
    w.type('https://github.com/else/where/pull/5');
    await waitFor(() => expect(w.rows()).toEqual(['From afar']));
    w.press('Enter');
    await waitFor(() => expect(screen.getByText(/1 selected, about/)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Attach' }));
    expect(w.attached[0]?.[0]?.ref).toBe('@pr:else/where/5');
  });

  test('Attach pressed early waits; an item that cannot be read blocks it until removed', async () => {
    const engine = fakeEngine({
      read: (n) => (n === 14 ? null : { ...READ, outcome: 'not_found' }),
    });
    const w = openWindow(engine);
    await waitFor(() => expect(w.rows()).toHaveLength(3));
    w.press('Enter');
    await waitFor(() => expect(screen.getByText('1 selected, reading…')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Attach' }));
    expect(w.closed()).toBe(0);
    const { id } = engine.calls.find((call) => call.method === 'github.read')?.params ?? {};
    engine.emit('github.read', { id, ...READ });
    await waitFor(() => expect(w.closed()).toBe(1));
    expect(w.attached[0]?.[0]?.ref).toBe('@pr:14');

    w.press('ArrowDown');
    w.press('Enter');
    await waitFor(() => expect(screen.getByText(/Couldn't read #12/)).toBeTruthy());
    const attach = screen.getByRole('button', { name: 'Attach' }) as HTMLButtonElement;
    expect(attach.disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Remove #12' }));
    await waitFor(() => expect(attach.disabled).toBe(false));
  });

  test('signs in with a code and then lists', async () => {
    let signedIn = false;
    const engine = fakeEngine({
      find: () =>
        signedIn
          ? { outcome: 'ok', repo: 'acme/app', items: OPEN }
          : { outcome: 'signed_out', repo: 'acme/app', items: [] },
    });
    const w = openWindow(engine);
    await waitFor(() => expect(screen.getByText('Sign in to GitHub once')).toBeTruthy());
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Sign in'));
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    engine.emit('github.signIn', { state: 'code', code: 'ABCD-1234' });
    await waitFor(() => expect(screen.getByText('ABCD-1234')).toBeTruthy());
    engine.emit('github.signIn', { state: 'failed', code: null });
    await waitFor(() => expect(screen.getByText("Sign-in didn't finish")).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    signedIn = true;
    engine.emit('github.signIn', { state: 'done', code: null });
    await waitFor(() => expect(w.rows()).toHaveLength(3));
    w.view.unmount();
    expect(engine.calls.some((call) => call.method === 'github.stopSignIn')).toBe(false);
  });

  test('closing the window ends a sign-in that is waiting', async () => {
    const engine = fakeEngine({ find: () => ({ outcome: 'signed_out', repo: null, items: [] }) });
    const w = openWindow(engine);
    await waitFor(() => expect(screen.getByText('Sign in to GitHub once')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    w.view.unmount();
    expect(engine.calls.at(-1)?.method).toBe('github.stopSignIn');
  });

  test('without the program, a connection or a repository it says what to do', async () => {
    const outcome = async (value: Found['outcome']) => {
      const w = openWindow(fakeEngine({ find: () => ({ outcome: value, repo: null, items: [] }) }));
      return w;
    };
    const program = await outcome('no_program');
    await waitFor(() => expect(screen.getByText("GitHub's program is missing")).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Open cli.github.com' }));
    expect(program.opened).toEqual(['https://cli.github.com']);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(program.calls.filter((call) => call.method === 'github.find')).toHaveLength(2);
    cleanup();

    await outcome('unreachable');
    await waitFor(() => expect(screen.getByText("Can't reach GitHub")).toBeTruthy());
    cleanup();

    const none = await outcome('no_repo');
    await waitFor(() => expect(screen.getByText(/This project isn't on GitHub/)).toBeTruthy());
    expect(none.field()).toBeTruthy();
  });
});

const mention = githubMention(OPEN[0] as GithubItem, { id: 'r', ...READ }, 'acme/app');
const withChip = () =>
  insertMentionAt(
    createOrderedDraft('Fix this'),
    { partIndex: 0, start: 4, end: 4 },
    { ...mention },
  );

describe('pull request and issue chips', () => {
  test('the message carries the text, and its title names the item', () => {
    const draft = withChip();
    const prompt = toPlainPrompt(draft);
    const parsed = parseUserTurnEnvelope(prompt);
    expect(parsed.prompt).toBe('Fix @pr:12 this');
    expect(parsed.refs).toEqual([
      expect.objectContaining({ ref: '@pr:12', kind: 'pr', content: 'the text' }),
    ]);
    expect(draftTitle(draft)).toBe('Fix #12 Faster start this');
  });

  test('a waiting message reads by title, and editing it brings the chips back, not their text', () => {
    const prompt = toPlainPrompt(withChip());
    expect(promptWithNames(prompt)).toBe('Fix #12 Faster start this');
    const draft = appendPromptToDraft(createOrderedDraft('More'), prompt);
    expect(toPlainPrompt(draft)).toContain('More\nFix @pr:12 this');
    expect(draft.parts.map((part) => (part.kind === 'text' ? part.text : part.kind))).toEqual([
      'More\nFix ',
      'mention',
      ' this',
    ]);
    expect(parseUserTurnEnvelope(toPlainPrompt(draft)).refs).toEqual(
      parseUserTurnEnvelope(prompt).refs,
    );
    const chips = (text: string, sentRefs: readonly string[]) =>
      appendPromptToDraft(
        createOrderedDraft(),
        serializeUserTurnEnvelope({
          prompt: text,
          pills: sentRefs.map((ref) => ({ prefix: '@', kind: 'file', ref, label: ref })),
        }),
      ).parts.map((part) => (part.kind === 'mention' ? [part.ref] : 'text' in part && part.text));
    // One name inside another, in either order.
    expect(chips('See @file:a.ts.bak and @file:a.ts', ['@file:a.ts.bak', '@file:a.ts'])).toEqual([
      'See ',
      ['@file:a.ts.bak'],
      ' and ',
      ['@file:a.ts'],
    ]);
    expect(chips('Like `@file:a.ts`: read @file:a.ts.', ['@file:a.ts'])).toEqual([
      'Like `@file:a.ts`: read ',
      ['@file:a.ts'],
      '.',
    ]);

    const plain = appendPromptToDraft(createOrderedDraft(), 'just words');
    expect(toPlainPrompt(plain)).toBe('just words');
  });

  test('ids stay unique after a message was added below words and a chip', () => {
    const chip = withChip();
    const draft = appendPromptToDraft(insertTextAt(chip, 'words'), 'queued');
    const next = insertTextAt(draft, 'x', { partIndex: 0, offset: 0 });
    const ids = next.parts.map((part) => part.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(draft.nextSeq).toBeGreaterThan(insertTextAt(chip, 'words').nextSeq);
  });

  test('a chip shows the title and opens its choices', () => {
    const [draft, setDraft] = createSignal(withChip());
    const opened: string[] = [];
    render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <ComposerInlineEditor
          draft={draft()}
          onUpdateDraft={(update) => setDraft(update)}
          onActivePosChange={() => {}}
          onPaste={() => {}}
          onKeyDown={() => {}}
          onOpenMention={(id) => opened.push(id)}
        />
      </PrimitiveI18nProvider>
    ));
    const chip = screen.getByRole('button', {
      name: 'Choose what goes along with #12 Faster start',
    });
    expect(chip.textContent).toContain('#12 Faster start');
    fireEvent.click(chip);
    expect(opened).toEqual([draft().parts[1]?.id as string]);
  });

  test('chips that come in from the window leave the caret after them for when focus returns', () => {
    const [draft, setDraft] = createSignal(createOrderedDraft('Fix this'));
    let caret: unknown = null;
    render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <ComposerInlineEditor
          draft={draft()}
          onUpdateDraft={(update) => setDraft(update)}
          onActivePosChange={(pos) => {
            caret = pos;
          }}
          onPaste={() => {}}
          onKeyDown={() => {}}
        />
      </PrimitiveI18nProvider>
    ));
    const next = insertMentionAt(draft(), { partIndex: 0, start: 4, end: 4 }, { ...mention });
    setDraft(
      insertMentionAt(next, { partIndex: 2, start: 1, end: 1 }, { ...mention, ref: '@issue:7' }),
    );
    flush();
    screen.getByRole('textbox').focus();
    const after = draft().parts.findLastIndex((part) => part.kind === 'mention') + 1;
    expect(caret).toEqual({ partIndex: after, offset: 1 });
  });

  test('switching something off loads the text again and keeps the old one until then', async () => {
    let failing = true;
    const engine = fakeEngine({
      read: () =>
        failing
          ? { ...READ, outcome: 'unreachable' }
          : { ...READ, content: 'short', tokens: 10, masked: 2 },
    });
    const [draft, setDraft] = createSignal(withChip());
    const part = () => {
      const chip = draft().parts[1];
      if (chip?.kind !== 'mention') throw new Error('no chip');
      return chip;
    };
    const anchor = document.body.appendChild(document.createElement('button'));
    render(() => (
      <AppRpcContext value={engine.rpc}>
        <PrimitiveI18nProvider i18n={createI18n('en')}>
          <GithubChipMenu
            mention={part()}
            anchor={anchor}
            onClose={() => {}}
            onChange={(read, include) => {
              const { github } = part();
              if (!github) return;
              setDraft((prev) =>
                setMentionResolution(prev, part().id, {
                  tokenCount: read.tokens,
                  secretWarnings: read.masked,
                  content: read.content,
                  github: { ...github, include },
                }),
              );
            }}
          />
        </PrimitiveI18nProvider>
      </AppRpcContext>
    ));
    const changes = await screen.findByRole('menuitemcheckbox', { name: 'Changes' });
    expect(screen.queryByRole('menuitemcheckbox', { name: 'Failed checks' })).toBeNull();
    expect(changes.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(changes);
    await waitFor(() => expect(screen.getByText(/Couldn't read it/)).toBeTruthy());
    expect(changes.getAttribute('aria-checked')).toBe('true');
    expect(part().content).toBe('the text');

    failing = false;
    fireEvent.click(changes);
    await waitFor(() => expect(part().content).toBe('short'));
    expect(engine.calls.at(-1)?.params.include).toEqual(['comments']);
    expect(changes.getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText('Under 1k tokens')).toBeTruthy();
    expect(screen.getByText('Secrets hidden: 2')).toBeTruthy();
    anchor.remove();
  });

  test('a sent message shows the chip; the same words typed by hand stay words', () => {
    const prompt = serializeUserTurnEnvelope({
      prompt: 'Fix !pr:12, not !pr:99',
      pills: [{ prefix: '!', kind: 'pr', ref: '!pr:12', label: '#12 Faster start', content: 'x' }],
    });
    const view = render(() => (
      <MessageText text="Fix !pr:12, not !pr:99" references={sentReferences(prompt)} />
    ));
    expect(view.container.querySelectorAll('[data-reference="pr"]')).toHaveLength(1);
    expect(view.container.textContent).toBe('Fix #12 Faster start, not !pr:99');
  });
});

test('times read in the app language', () => {
  const now = Date.parse('2026-12-20T12:00:00Z');
  expect(timeAgo('2026-12-20T09:50:00Z', 'en', now)).toBe('2 hours ago');
  expect(timeAgo('2026-12-19T11:00:00Z', 'en', now)).toBe('yesterday');
  expect(timeAgo('2026-12-20T12:00:30Z', 'en', now)).toBe('now');
  expect(timeAgo('nonsense', 'en', now)).toBe('');
});
