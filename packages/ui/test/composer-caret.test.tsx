import './setup-dom';
import { afterEach, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, screen, waitFor } from '@solidjs/testing-library';
import { createRoot, createSignal, flush } from 'solid-js';
import { Composer } from '../src/components/chat/Composer';
import { createArgumentsBar } from '../src/features/composer/arguments-bar';
import { bindComposerMentionProviders } from '../src/features/composer/bind-mention-providers';
import { typeTrigger } from '../src/features/composer/type-trigger';
import { createChatSession } from '../src/lib/chat-session';
import { createEngineIpc } from '../src/lib/engine-ipc';
import {
  createOrderedDraft,
  type DraftPosition,
  type OrderedDraftState,
  replaceDraftText,
  toPlainPrompt,
} from '../src/lib/ordered-draft';
import { createMentionProviderRegistry } from '../src/registries/mentionRegistry';
import {
  createSlashCommandRegistry,
  type SlashCommandInvocation,
} from '../src/registries/slashCommandRegistry';

afterEach(cleanup);

function mount() {
  const mentions = createMentionProviderRegistry();
  bindComposerMentionProviders(mentions, {
    snippets: async () => [
      { name: 'review', description: '', body: 'Check {{file}} for {{risk}}', origin: 'own' },
    ],
  });
  const commands = createSlashCommandRegistry();
  const session = createChatSession(
    createEngineIpc(async () => {
      throw new Error('offline');
    }),
  );
  render(() => <Composer session={session} slashCommands={commands} mentionProviders={mentions} />);
  flush();
  const box = screen.getByLabelText('Message composer');
  return { box, session, commands, draft: () => toPlainPrompt(session.currentDraft()) };
}

/** Types at the end of the box, with the caret after it, as a browser does. */
function type(box: HTMLElement, text: string): void {
  box.focus();
  const node = document.createTextNode(text);
  box.replaceChildren(node);
  document.getSelection()?.collapse(node, text.length);
  fireEvent.input(box);
  flush();
}

const selected = (): string => document.getSelection()?.toString() ?? '';

/** What precedes the caret in the box. */
function beforeCaret(box: HTMLElement): string {
  const range = document.getSelection()?.getRangeAt(0).cloneRange();
  range?.setStart(box, 0);
  return range?.toString() ?? '';
}

test('a sign from the + menu puts the keyboard in the box, right after the sign', async () => {
  const { box } = mount();
  type(box, 'see');
  const add = screen.getByRole('button', { name: 'Attach or link' });
  add.focus();
  fireEvent.click(add);
  fireEvent.click(await screen.findByRole('menuitem', { name: /Snippets/ }));
  await waitFor(() => expect(document.activeElement).toBe(box));
  await waitFor(() => expect(beforeCaret(box)).toBe('see #'));
});

test('a sign goes to the caret, also in front of a chip', () => {
  const chip = { id: 'c', kind: 'forge_ref', refId: 'pr:1', label: '#1', kindTag: 'pr' } as const;
  const tail = { id: 'text-1', kind: 'text', text: 'tail' } as const;
  const draft = { ...createOrderedDraft(), parts: [chip, tail], nextSeq: 2 };
  const typed = (caret?: DraftPosition) => {
    const result = typeTrigger(draft, caret, '#');
    return (
      result && [
        result.draft.parts.map((part) => (part.kind === 'text' ? part.text : 'chip')),
        result.partIndex,
        result.offset,
      ]
    );
  };
  expect(typed({ partIndex: 0, offset: 0 })).toEqual([['#', 'chip', 'tail'], 0, 1]);
  expect(typed({ partIndex: 1, offset: 4 })).toEqual([['chip', 'tail #'], 1, 6]);
  // Without a caret it goes to the end.
  expect(typed()).toEqual([['chip', 'tail #'], 1, 6]);
  const between = { ...draft, parts: [tail, chip] };
  expect(typeTrigger(between, { partIndex: 1, offset: 0 }, '#')).toMatchObject({
    draft: { parts: [{ text: 'tail #' }, chip] },
    partIndex: 0,
    offset: 6,
  });
  const onlyChip = { ...draft, parts: [chip] };
  expect(typeTrigger(onlyChip, undefined, '#')).toMatchObject({ partIndex: 1, offset: 1 });
  expect(typeTrigger(createOrderedDraft(), undefined, '@')?.draft.parts).toMatchObject([
    { kind: 'text', text: '@' },
  ]);
});

test('a snippet selects its first place, and Tab goes on to the next', async () => {
  const { box, draft } = mount();
  type(box, 'Hi #rev');
  // The typed letters are marked, and happy-dom puts a space around every inline element of a name.
  await waitFor(() => expect(screen.getByRole('option', { name: /rev ?iew/ })).toBeTruthy());
  fireEvent.keyDown(box, { key: 'Enter' });
  await waitFor(() => expect(selected()).toBe('{{file}}'));
  expect(draft()).toBe('Hi Check {{file}} for {{risk}}');
  fireEvent.keyDown(box, { key: 'Tab' });
  await waitFor(() => expect(selected()).toBe('{{risk}}'));
  fireEvent.keyDown(box, { key: 'Tab' });
  await waitFor(() => expect(selected()).toBe('{{file}}'));
});

test('a command that was not sent opens its arguments again, each in its own field', async () => {
  const { box, commands, draft } = mount();
  let call: SlashCommandInvocation | undefined;
  commands.register({
    id: 'ship',
    command: 'ship',
    group: { id: 'custom', label: () => 'Custom' },
    glyph: '/',
    acceptsArgs: true,
    argumentsSchema: [{ name: 'title', required: true }, { name: 'area' }],
    run: (invocation) => {
      call = invocation;
      return true;
    },
  });
  type(box, '/ship');
  fireEvent.keyDown(box, { key: 'Enter' });
  flush();
  const field = () => screen.getByLabelText(/title/i) as HTMLInputElement;
  fireEvent.input(field(), { target: { value: 'two words' } });
  flush();
  fireEvent.keyDown(field(), { key: 'Enter' });
  flush();
  expect(call?.values).toMatchObject({ title: 'two words' });
  expect(draft()).toBe('');
  expect(call?.reopen?.()).toBe(true);
  flush();
  expect(field().value).toBe('two words');
  // With the bar open there is something in the draft to keep.
  expect(call?.reopen?.()).toBe(false);
});

test('a command that failed while another chat was open has its fields again on the way back', () => {
  const [key, setKey] = createSignal('a');
  const [drafts, setDrafts] = createSignal<Record<string, OrderedDraftState>>({
    a: createOrderedDraft(),
    b: createOrderedDraft(),
  });
  const draft = () => drafts()[key()] ?? createOrderedDraft();
  const put = (at: string, updater: (prev: OrderedDraftState) => OrderedDraftState) => {
    setDrafts((prev) => ({ ...prev, [at]: updater(prev[at] ?? createOrderedDraft()) }));
    flush();
  };
  let call: SlashCommandInvocation | undefined;
  const bar = createRoot(() =>
    createArgumentsBar({
      draft,
      draftKey: key,
      update: (updater) => put(key(), updater),
      clearCommandText: () => put(key(), (prev) => replaceDraftText(prev, '')),
    }),
  );
  flush();
  const submit = (title = 'two words') => {
    bar.openFor({
      id: 'ship',
      command: 'ship',
      group: { id: 'custom', label: () => 'Custom' },
      glyph: '/',
      argumentsSchema: [{ name: 'title', required: true }, { name: 'area' }],
      run: (invocation) => {
        call = invocation;
        return true;
      },
    });
    flush();
    bar.setValue('title', title);
    flush();
    bar.submit();
    flush();
  };
  const go = (to: string) => {
    setKey(to);
    flush();
  };
  submit();
  go('b');
  expect(call?.reopen?.()).toBe(false);
  put('a', (prev) => replaceDraftText(prev, call?.text ?? ''));
  expect(bar.command()).toBeNull();
  go('a');
  expect(bar.values().title).toBe('two words');
  bar.cancel();
  flush();
  put('a', () => createOrderedDraft());
  // Of two that failed, the fields go with the text that came back.
  submit();
  const first = call;
  submit('three four');
  go('b');
  first?.reopen?.();
  put('a', (prev) => replaceDraftText(prev, first?.text ?? ''));
  call?.reopen?.();
  go('a');
  expect(bar.values().title).toBe('two words');
  bar.cancel();
  flush();
  put('a', () => createOrderedDraft());
  // Something else typed there since is kept, without the bar.
  submit();
  go('b');
  call?.reopen?.();
  put('a', (prev) => replaceDraftText(prev, 'other words'));
  go('a');
  expect(bar.command()).toBeNull();
  expect(toPlainPrompt(draft())).toBe('other words');
});
