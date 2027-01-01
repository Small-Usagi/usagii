import './setup-dom';
import { describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
import { ComposerInlineEditor } from '../src/components/chat/composer/ComposerInlineEditor';
import {
  linearLength,
  positionAtLinear,
  readEditor,
} from '../src/components/chat/composer/inline-editor-dom';
import {
  attachForgeRef,
  createOrderedDraft,
  type DraftPosition,
  draftMentions,
  insertMentionAt,
  insertTextAt,
  type OrderedDraftState,
  reserveImageSlotAt,
  resolveImageSlot,
  toPlainPrompt,
  undo,
  updateDiffComment,
} from '../src/lib/ordered-draft';

const session = { refId: 'session:a', label: 'Fix login', kindTag: 'session' as const };
const file = { refId: 'file:src/auth.ts', label: 'auth.ts', kindTag: 'file' as const };

function seeded(): OrderedDraftState {
  let state = insertTextAt(createOrderedDraft(''), 'Compare ');
  state = attachForgeRef(state, session);
  return insertTextAt(state, ' with main');
}

function mount(initial: OrderedDraftState) {
  const [draft, setDraft] = createSignal(initial);
  let caret: DraftPosition | undefined;
  const ui = render(() => (
    <ComposerInlineEditor
      draft={draft()}
      onUpdateDraft={(updater) => setDraft(updater)}
      onActivePosChange={(pos) => {
        caret = pos;
      }}
      onPaste={() => undefined}
      onKeyDown={() => undefined}
    />
  ));
  flush();
  const box = ui.getByLabelText('Message composer');
  return { ui, box, draft, setDraft, caret: () => caret };
}

/** What the box shows, in order: text runs as text, chips as [kind:label]. */
function shown(box: HTMLElement): string[] {
  return Array.from(box.childNodes).flatMap((node) => {
    if (node.nodeType === 3) return [node.textContent ?? ''];
    if (node instanceof HTMLElement && node.hasAttribute('data-draft-part')) {
      return [`[${node.getAttribute('data-ref-kind')}:${node.textContent?.split(': ').at(-1)}]`];
    }
    return [];
  });
}

describe('the inline editor shows chips in line with the text', () => {
  test('text and chips render in one box, in draft order', () => {
    const { box } = mount(seeded());
    expect(box.getAttribute('contenteditable')).toBe('true');
    expect(box.getAttribute('role')).toBe('textbox');
    expect(shown(box)).toEqual(['Compare ', '[session:Fix login]', ' with main']);
    const chip = box.querySelector('[data-ref-kind="session"]');
    expect(chip?.getAttribute('contenteditable')).toBe('false');
  });

  test('typing next to a chip keeps the chip where it is', () => {
    const { box, draft } = mount(seeded());
    const tail = box.childNodes[2];
    if (tail) tail.textContent = ' with main, please';
    fireEvent.input(box);
    flush();
    expect(toPlainPrompt(draft())).toBe('Compare [session session:a: Fix login] with main, please');
    // The box was not rebuilt while typing: the same text node is still there.
    expect(box.childNodes[2]).toBe(tail);
  });

  test('deleting a chip from the box removes the attachment, and undo brings it back', () => {
    const { box, draft, setDraft } = mount(seeded());
    box.querySelector('[data-ref-kind="session"]')?.remove();
    fireEvent.input(box);
    flush();
    expect(draft().parts.some((part) => part.kind === 'forge_ref')).toBe(false);
    expect(toPlainPrompt(draft())).toBe('Compare  with main');
    setDraft((prev) => undo(prev));
    flush();
    expect(shown(box)).toEqual(['Compare ', '[session:Fix login]', ' with main']);
  });

  test("a chip's remove button drops it", () => {
    const { ui, box, draft } = mount(seeded());
    fireEvent.click(ui.getByRole('button', { name: 'Remove attachment Fix login' }));
    flush();
    expect(draft().parts.some((part) => part.kind === 'forge_ref')).toBe(false);
    expect(shown(box)).toEqual(['Compare  with main']);
  });

  test('attaching at the caret lands the chip inside the text', () => {
    const { box, setDraft } = mount(insertTextAt(createOrderedDraft(''), 'See  for details'));
    setDraft((prev) => attachForgeRef(prev, file, { partIndex: 0, offset: 4 }));
    flush();
    expect(shown(box)).toEqual(['See ', '[file:auth.ts]', ' for details']);
  });

  test('pasting text puts plain text in, never markup', () => {
    const { box, draft } = mount(createOrderedDraft(''));
    box.focus();
    fireEvent.paste(box, {
      clipboardData: {
        files: [],
        getData: (type: string) => (type === 'text/plain' ? 'line one\r\nline two' : '<b>x</b>'),
      },
    });
    flush();
    expect(toPlainPrompt(draft())).toBe('line one\nline two');
    expect(box.querySelector('b')).toBeNull();
  });

  test('an empty box shows the placeholder', () => {
    const { box } = mount(createOrderedDraft(''));
    expect(box.dataset.empty).toBe('true');
    expect(box.getAttribute('data-placeholder')).toBeTruthy();
  });

  test('the placeholder is back once everything typed is deleted', () => {
    const { box, draft } = mount(createOrderedDraft('a'));
    expect(box.dataset.empty).not.toBe('true');
    // What the browser leaves behind after the last character goes.
    box.replaceChildren(document.createElement('br'));
    fireEvent.input(box);
    flush();
    expect(toPlainPrompt(draft())).toBe('');
    expect(box.dataset.empty).toBe('true');
  });
});

describe('reading the box back', () => {
  test('a caret inside text maps to that text part and offset', () => {
    const { box, draft } = mount(seeded());
    const tail = box.childNodes[2];
    if (!tail) throw new Error('expected the tail text');
    const read = readEditor(box, draft().parts, { node: tail, offset: 5 });
    expect(read.caret).toEqual({ partIndex: 2, offset: 5 });
    expect(read.linearCaret).toBe('Compare '.length + 1 + 5);
  });

  test('linear offsets count a chip as one', () => {
    const parts = seeded().parts;
    expect(linearLength(parts)).toBe('Compare '.length + 1 + ' with main'.length);
    expect(positionAtLinear(parts, 8)).toEqual({ partIndex: 0, offset: 8 });
    expect(positionAtLinear(parts, 9)).toEqual({ partIndex: 2, offset: 0 });
    expect(positionAtLinear(parts, 999)).toEqual({ partIndex: 3, offset: 0 });
  });
});

describe('the inline editor keeps chips and comments right (review fixes)', () => {
  test('an image chip redraws when it finishes decoding', () => {
    const reserved = reserveImageSlotAt(insertTextAt(createOrderedDraft(''), 'See '), {
      label: 'shot.png',
    });
    const { box, setDraft } = mount(reserved.state);
    const chip = () => box.querySelector('[data-ref-kind="image"]');
    expect(chip()?.getAttribute('data-part-status')).toBe('pending');
    setDraft((prev) =>
      resolveImageSlot(prev, reserved.slotId, {
        digest: 'sha256:abc',
        mediaType: 'image/png',
        width: 4,
        height: 4,
      }),
    );
    flush();
    expect(chip()?.getAttribute('data-part-status')).toBe('ready');
    expect(chip()?.textContent).not.toContain('Decoding');
  });

  test("removing a chip with its X tells the composer the caret's new place", () => {
    const { box, draft, caret } = mount(seeded());
    const remove = box.querySelector<HTMLButtonElement>('.ura-chat-ref-chip-remove');
    remove?.click();
    flush();
    expect(draft().parts.map((part) => part.kind)).toEqual(['text']);
    const pos = caret();
    expect(pos?.partIndex).toBeLessThanOrEqual(draft().parts.length);
    expect(pos?.partIndex).toBe(0);
  });

  test('a Git line comment stays updatable after typing after it', () => {
    const start = updateDiffComment(createOrderedDraft(''), 'c1', 'a.ts:L3 — rename');
    const { box, draft, setDraft } = mount(start);
    const span = box.querySelector('[data-text-part]');
    expect(span).not.toBeNull();
    const text = span?.firstChild;
    if (text) text.textContent = `${text.textContent}why?`;
    fireEvent.input(box);
    flush();
    expect(toPlainPrompt(draft())).toBe('a.ts:L3 — rename why?');
    setDraft((prev) => updateDiffComment(prev, 'c1', 'a.ts:L3 — rename it'));
    flush();
    expect(toPlainPrompt(draft())).toBe('a.ts:L3 — rename it why?');
    setDraft((prev) => updateDiffComment(prev, 'c1', ''));
    flush();
    expect(toPlainPrompt(draft())).toBe('why?');
  });

  test('an image added while an IME composes is kept when composition ends', async () => {
    const { box, draft, setDraft } = mount(insertTextAt(createOrderedDraft(''), 'Hello'));
    fireEvent.compositionStart(box);
    setDraft((prev) => reserveImageSlotAt(prev, { label: 'late.png' }).state);
    flush();
    const tail = box.childNodes[0];
    if (tail) tail.textContent = 'Hello 世界';
    fireEvent.compositionEnd(box);
    flush();
    expect(draft().parts.map((part) => part.kind)).toEqual(['text', 'image']);
    await Promise.resolve();
    flush();
    expect(box.querySelector('[data-ref-kind="image"]')).not.toBeNull();
    expect(
      toPlainPrompt({ ...draft(), parts: draft().parts.filter((p) => p.kind === 'text') }),
    ).toBe('Hello 世界');
  });

  test('switching drafts during IME composition never writes the old DOM into the new draft', () => {
    const [draftKey, setDraftKey] = createSignal('thread-a');
    const drafts: Record<string, OrderedDraftState> = {
      'thread-a': insertTextAt(createOrderedDraft(''), 'Draft A'),
      'thread-b': insertTextAt(createOrderedDraft(''), 'Draft B'),
    };
    const [version, setVersion] = createSignal(0);
    const currentDraft = () => {
      version();
      return drafts[draftKey()] ?? createOrderedDraft('');
    };
    const ui = render(() => (
      <ComposerInlineEditor
        draft={currentDraft()}
        draftKey={draftKey()}
        onUpdateDraft={(updater) => {
          const key = draftKey();
          drafts[key] = updater(drafts[key] ?? createOrderedDraft(''));
          setVersion((v) => v + 1);
        }}
        onActivePosChange={() => undefined}
        onPaste={() => undefined}
        onKeyDown={() => undefined}
      />
    ));
    flush();
    const box = ui.getByLabelText('Message composer');
    expect(box.textContent).toBe('Draft A');

    fireEvent.compositionStart(box);
    const textNode = box.childNodes[0];
    if (textNode) textNode.textContent = 'Draft A 漢字';
    // Async thread hydration switches to thread B while IME is still composing in A.
    setDraftKey('thread-b');
    flush();
    // Box stays untouched while IME is open.
    expect(box.textContent).toBe('Draft A 漢字');

    fireEvent.compositionEnd(box);
    flush();
    // Draft B must remain untouched and the box must reconcile to Draft B.
    const draftB = drafts['thread-b'];
    expect(draftB ? toPlainPrompt(draftB) : null).toBe('Draft B');
    expect(box.textContent).toBe('Draft B');
  });

  test('an image inserted mid-text while an IME composes keeps its insertion boundary', async () => {
    const { box, draft, setDraft } = mount(insertTextAt(createOrderedDraft(''), 'Hello world'));
    fireEvent.compositionStart(box);
    // Insert image chip between "Hello" and " world" while IME is active.
    setDraft(
      (prev) => reserveImageSlotAt(prev, { label: 'mid.png' }, { partIndex: 0, offset: 5 }).state,
    );
    flush();
    const node = box.childNodes[0];
    if (node) node.textContent = 'Hello 世界 world';
    fireEvent.compositionEnd(box);
    flush();
    const parts = draft().parts;
    expect(parts.map((part) => part.kind)).toEqual(['text', 'image', 'text']);
    const first = parts[0];
    const third = parts[2];
    expect(first?.kind === 'text' ? first.text : null).toBe('Hello 世界');
    expect(third?.kind === 'text' ? third.text : null).toBe(' world');
    await Promise.resolve();
    flush();
    expect(shown(box)).toEqual(['Hello 世界', '[image:mid.png · Decoding…]', ' world']);
  });
});

describe('Backspace after a mention (PR 9, round 4)', () => {
  test('turns the mention back into its reference instead of deleting it', () => {
    const draft = insertMentionAt(
      createOrderedDraft('see @fi rest'),
      { partIndex: 0, start: 4, end: 7 },
      { prefix: '@', mentionKind: 'file', ref: '@file:src/a.ts', label: 'src/a.ts' },
    );
    const id = draftMentions(draft)[0]?.id ?? '';
    const unwrapped: string[] = [];
    const ui = render(() => (
      <ComposerInlineEditor
        draft={draft}
        onUpdateDraft={() => undefined}
        onUnwrapMention={(partId) => unwrapped.push(partId)}
        onActivePosChange={() => undefined}
        onPaste={() => undefined}
        onKeyDown={() => undefined}
      />
    ));
    flush();
    const box = ui.getByLabelText('Message composer');
    const chip = box.querySelector(`[data-draft-part="${id}"]`);
    const after = chip?.nextSibling;
    expect(after?.nodeType).toBe(3);
    box.ownerDocument.getSelection()?.collapse(after ?? null, 0);
    const event = fireEvent.keyDown(box, { key: 'Backspace' });
    expect(unwrapped).toEqual([id]);
    expect(event).toBe(false);
    // Elsewhere in the text, Backspace is left to the browser.
    box.ownerDocument.getSelection()?.collapse(after ?? null, 2);
    expect(fireEvent.keyDown(box, { key: 'Backspace' })).toBe(true);
    expect(unwrapped).toEqual([id]);
  });
});

describe('typing reports the caret after the draft (trigger popover flicker)', () => {
  test('the caret the composer sees always belongs to the text it sees', () => {
    const [draft, setDraft] = createSignal(createOrderedDraft('@fi x'));
    const seen: Array<{ text: string; pos: DraftPosition }> = [];
    const ui = render(() => (
      <ComposerInlineEditor
        draft={draft()}
        onUpdateDraft={(updater) => {
          setDraft(updater);
          // The session's draft signal flushes on write; mirror that here.
          flush();
        }}
        onActivePosChange={(pos) => {
          const part = draft().parts[pos.partIndex];
          seen.push({ text: part?.kind === 'text' ? part.text : '', pos });
        }}
        onPaste={() => undefined}
        onKeyDown={() => undefined}
      />
    ));
    flush();
    const box = ui.getByLabelText('Message composer');
    const node = box.firstChild;
    expect(node?.nodeType).toBe(3);
    // Type `l` inside the trigger: `@fi|x` -> `@fil|x`.
    if (node) node.textContent = '@fil x';
    box.ownerDocument.getSelection()?.collapse(node ?? null, 4);
    seen.length = 0;
    fireEvent.input(box);
    flush();
    // Reported first, the new caret (4) would pair with the old `@fi x`: `@fi ` + caret 4 has no
    // trigger, so the popover closed and bloomed open again on every keystroke mid-word.
    expect(seen).toEqual([{ text: '@fil x', pos: { partIndex: 0, offset: 4 } }]);
  });
});
