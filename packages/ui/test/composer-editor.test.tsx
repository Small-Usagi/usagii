import { describe, expect, test } from 'bun:test';
import { render } from '@solidjs/testing-library';
import { findActiveTrigger } from '@usagii/shared';
import {
  $getRoot,
  $isElementNode,
  $isTextNode,
  KEY_BACKSPACE_COMMAND,
  PASTE_COMMAND,
} from 'lexical';
import { flush } from 'solid-js';
import {
  ComposerEditor,
  type ComposerEditorHandle,
  type SerializedComposerTurn,
} from '../src/primitives/editor';

describe('<ComposerEditor /> (vanilla Lexical plain-text + ContextChipNode)', () => {
  test('inserts atomic inline chips, unwraps on Backspace back to raw text, and serializes { text, chips }', async () => {
    let handle: ComposerEditorHandle | null = null;
    const submitted: SerializedComposerTurn[] = [];

    const view = render(() => (
      <ComposerEditor
        placeholder="Ask anything..."
        onReady={(h) => {
          handle = h;
        }}
        onSubmit={(turn) => submitted.push(turn)}
      />
    ));
    flush();

    expect(handle).not.toBeNull();
    const editorHandle = handle as unknown as ComposerEditorHandle;

    editorHandle.setText('Review ');
    editorHandle.insertChip({
      prefix: '@',
      rawText: '@diff',
      label: 'diff',
      kind: 'diff',
      tokenCount: 1_200,
    });
    editorHandle.insertChip({
      prefix: '@',
      rawText: '@agent:explore',
      label: 'explore',
      kind: 'agent',
    });
    editorHandle.insertChip({
      prefix: '$',
      rawText: '$ui-primitives',
      label: 'ui-primitives',
      kind: 'skill',
    });
    await Promise.resolve();
    flush();

    // Verify atomic chip DOM pills and formatted token badge.
    const chipEls = view.container.querySelectorAll('[data-lexical-context-chip="true"]');
    expect(chipEls).toHaveLength(3);
    expect(chipEls[0]?.textContent).toContain('@');
    expect(chipEls[0]?.textContent).toContain('diff');
    expect(chipEls[0]?.textContent).toContain('1.2k tok');

    // Dual serialization returns clean prompt text + structured chips array.
    const serialized = editorHandle.getSerializedTurn();
    expect(serialized.text).toContain('Review');
    expect(serialized.text).toContain('@diff');
    expect(serialized.chips.map((c) => c.rawText)).toEqual([
      '@diff',
      '@agent:explore',
      '$ui-primitives',
    ]);

    // Now test Backspace unwrapping: place cursor immediately after a single chip and dispatch KEY_BACKSPACE_COMMAND.
    editorHandle.clear();
    editorHandle.insertChip({
      prefix: '@',
      rawText: '@diff',
      label: 'diff',
      kind: 'diff',
    });
    const lexicalEditor = editorHandle.getEditor();
    expect(lexicalEditor).not.toBeNull();

    // Position caret at offset 0 of the text node immediately after the chip, then press Backspace.
    lexicalEditor?.update(
      () => {
        const firstParagraph = $getRoot().getFirstChild();
        if ($isElementNode(firstParagraph)) {
          for (const child of firstParagraph.getChildren()) {
            if (child.getType() === 'context-chip') {
              const next = child.getNextSibling();
              if ($isTextNode(next)) {
                next.select(0, 0);
              }
              break;
            }
          }
        }
      },
      { discrete: true },
    );
    lexicalEditor?.dispatchCommand(
      KEY_BACKSPACE_COMMAND,
      new KeyboardEvent('keydown', { key: 'Backspace' }),
    );
    await Promise.resolve();
    flush();

    // Chip is unwrapped into editable raw text `@diff` (0 chips left, raw text preserved).
    const afterUnwrap = editorHandle.getSerializedTurn();
    expect(afterUnwrap.chips).toHaveLength(0);
    expect(afterUnwrap.text).toContain('@diff');
  });

  test('reports the trigger the given grammar finds, up to the caret', async () => {
    let handle: ComposerEditorHandle | null = null;
    const seen: unknown[] = [];
    render(() => (
      <ComposerEditor
        onReady={(h) => {
          handle = h;
        }}
        detectTrigger={findActiveTrigger}
        onTriggerChange={(trigger) => seen.push(trigger)}
      />
    ));
    flush();
    const editorHandle = handle as unknown as ComposerEditorHandle;
    editorHandle.setText('see @di');
    editorHandle.getEditor()?.update(() => $getRoot().selectEnd(), { discrete: true });
    await Promise.resolve();
    flush();
    expect(seen.at(-1)).toEqual({ prefix: '@', start: 4, end: 7, query: 'di' });
  });

  test('strips rich HTML formatting on paste and inserts plain text only', async () => {
    let handle: ComposerEditorHandle | null = null;
    const view = render(() => (
      <ComposerEditor
        onReady={(h) => {
          handle = h;
        }}
      />
    ));
    flush();

    const editorHandle = handle as unknown as ComposerEditorHandle;
    editorHandle.setText('');
    const lexicalEditor = editorHandle.getEditor();
    expect(lexicalEditor).not.toBeNull();

    const fakePasteEvent = {
      preventDefault() {},
      clipboardData: {
        getData(type: string) {
          if (type === 'text/html') return '<b>bold</b><script>alert(1)</script>';
          if (type === 'text/plain') return 'plain pasted code';
          return '';
        },
      },
    } as unknown as ClipboardEvent;

    lexicalEditor?.dispatchCommand(PASTE_COMMAND, fakePasteEvent);
    await Promise.resolve();
    flush();

    expect(editorHandle.getText()).toBe('plain pasted code');
    expect(view.container.querySelector('b')).toBeNull();
    expect(view.container.querySelector('script')).toBeNull();
  });
});
