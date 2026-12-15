import { describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import type { GitDiffFile } from '@usagii/shared';
import { flush } from 'solid-js';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import { DiffWalkthroughPane } from '../src/features/diff/DiffWalkthroughPane';
import {
  buildSplitRowIndexes,
  hunkWordMarks,
  languageFromPath,
  splitNoteCode,
  wordDiffRanges,
} from '../src/features/diff/diffRows';
import { createI18n } from '../src/i18n/catalog';
import { highlightCodeLineWithMarks } from '../src/lib/markdown';

const i18n = createI18n('en');
const PATH = 'packages/engine/src/git/checkpoint-manager.ts';

const FILE: GitDiffFile = {
  oldPath: PATH,
  newPath: PATH,
  status: 'modified',
  isBinary: false,
  addedCount: 2,
  removedCount: 1,
  hunks: [
    {
      hunkId: 'h1',
      header: '@@ -142,2 +142,3 @@ async rewindSymbol(threadId, turnId)',
      oldStart: 142,
      oldLines: 2,
      newStart: 142,
      newLines: 3,
      patch: '',
      lines: [
        { kind: 'context', oldLine: 142, newLine: 142, text: 'const current = await read();' },
        { kind: 'del', oldLine: 143, newLine: null, text: 'const spliced = splice(current, pre);' },
        {
          kind: 'add',
          oldLine: null,
          newLine: 143,
          text: 'const spliced = splice(current, normalized);',
        },
        { kind: 'add', oldLine: null, newLine: 144, text: 'const eol = detect(current);' },
      ],
    },
    {
      hunkId: 'h2',
      header: '@@ -204,1 +205,1 @@ export function pollStatusSafe(repoPath: string)',
      oldStart: 204,
      oldLines: 1,
      newStart: 205,
      newLines: 1,
      patch: '',
      lines: [{ kind: 'context', oldLine: 204, newLine: 205, text: '}' }],
    },
  ],
};

function renderPane() {
  return render(() => (
    <PrimitiveI18nProvider i18n={i18n}>
      <DiffWalkthroughPane files={[FILE]} onRevertHunk={() => {}} onAskFix={() => {}} />
    </PrimitiveI18nProvider>
  ));
}

describe('diff rows', () => {
  test('marks only the changed words of a replaced line', () => {
    const ranges = wordDiffRanges(
      'const spliced = splice(current, pre);',
      'const spliced = splice(current, normalized);',
    );
    expect(ranges).not.toBeNull();
    const oldText = 'const spliced = splice(current, pre);';
    const newText = 'const spliced = splice(current, normalized);';
    expect(ranges?.old.map(([a, b]) => oldText.slice(a, b))).toEqual(['pre']);
    expect(ranges?.new.map(([a, b]) => newText.slice(a, b))).toEqual(['normalized']);
  });

  test('skips word marks when a line was rewritten', () => {
    expect(wordDiffRanges('return a;', 'throw new Error(message);')).toBeNull();
  });

  test('pairs removed lines with the added lines after them', () => {
    const lines = FILE.hunks[0]?.lines ?? [];
    const marks = hunkWordMarks(lines);
    expect(marks[0]).toEqual([]);
    expect(marks[1]?.length).toBe(1);
    expect(marks[2]?.length).toBe(1);
    expect(marks[3]).toEqual([]);
    expect(buildSplitRowIndexes(lines)).toEqual([
      { left: 0, right: 0 },
      { left: 1, right: 2 },
      { left: null, right: 3 },
    ]);
  });

  test('reads the language from the file extension', () => {
    expect(languageFromPath(PATH)).toBe('ts');
    expect(languageFromPath('src/a.mts')).toBe('ts');
    expect(languageFromPath('Makefile')).toBe('');
  });

  test('splits note text into code chips, leaving an unclosed backtick as text', () => {
    expect(splitNoteCode('Use `.editorconfig` here')).toEqual([
      { code: false, text: 'Use ' },
      { code: true, text: '.editorconfig' },
      { code: false, text: ' here' },
    ]);
    expect(splitNoteCode('a `b')).toEqual([{ code: false, text: 'a `b' }]);
  });

  test('highlights with app token classes and wraps marked words, escaping the text', () => {
    const html = highlightCodeLineWithMarks('const a = "<b>";', 'ts', [[6, 7]]);
    expect(html).toContain('ura-tok-keyword');
    expect(html).toContain('<span class="ura-diff-word">a</span>');
    expect(html).toContain('&lt;b&gt;');
    expect(html).not.toContain('<b>');
  });
});

describe('DiffWalkthroughPane rows', () => {
  test('puts each hunk bar right above its own lines with quiet actions', () => {
    const view = renderPane();
    const hunks = [...view.container.querySelectorAll<HTMLElement>('[data-diff-hunk]')];
    expect(hunks.map((h) => h.dataset.diffHunk)).toEqual(['h1', 'h2']);
    const first = hunks[0] as HTMLElement;
    expect(first.firstElementChild?.classList.contains('ura-diff-hunk-bar')).toBe(true);
    expect(first.querySelector('.ura-diff-hunk-header')?.textContent).toBe(FILE.hunks[0]?.header);
    expect(first.querySelectorAll('.ura-diff-row')).toHaveLength(4);
    expect(first.querySelector('.ura-diff-row[data-kind="del"] .ura-diff-word')?.textContent).toBe(
      'pre',
    );
    expect(first.querySelector('.ura-tok-keyword')).not.toBeNull();
    const revert = [...first.querySelectorAll('button')].find((b) => b.textContent === 'Revert');
    expect(revert?.className).not.toContain('destructive');
    expect(view.container.textContent).not.toContain('unmodified');
    view.unmount();
  });

  test('the gutter + opens a note under its line, and the saved note shows code chips', () => {
    const view = renderPane();
    const addRow = view.container.querySelectorAll<HTMLElement>('.ura-diff-row')[3] as HTMLElement;
    const plus = addRow.querySelector('.ura-diff-gutter-btn') as HTMLButtonElement;
    expect(plus.getAttribute('aria-label')).toBe('Comment on Line 144');
    fireEvent.click(plus);
    flush();

    const draft = addRow.nextElementSibling as HTMLElement;
    expect(draft.dataset.diffDraftComposer).toBe('true');
    expect(draft.textContent).toContain('Line 144');
    const input = draft.querySelector('input, textarea') as HTMLInputElement;
    fireEvent.input(input, { target: { value: 'Fall back to `.editorconfig` too' } });
    flush();
    const add = [...draft.querySelectorAll('button')].find((b) => b.textContent === 'Add Note');
    fireEvent.click(add as HTMLButtonElement);
    flush();

    const note = addRow.nextElementSibling as HTMLElement;
    expect(note.dataset.diffNote).toBeTruthy();
    expect(note.querySelector('.ura-diff-note-code')?.textContent).toBe('.editorconfig');
    expect(plus.dataset.hasNote).toBe('true');
    expect(addRow.dataset.hasNote).toBe('true');

    fireEvent.click(note.querySelector('button[aria-label="Remove"]') as HTMLButtonElement);
    flush();
    expect(view.container.querySelector('[data-diff-note]')).toBeNull();
    view.unmount();
  });
});
