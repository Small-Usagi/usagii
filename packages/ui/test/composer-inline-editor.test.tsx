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
  insertTextAt,
  type OrderedDraftState,
  toPlainPrompt,
  undo,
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
