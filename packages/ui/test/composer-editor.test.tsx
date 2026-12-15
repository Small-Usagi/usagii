import { describe, expect, test } from 'bun:test';
import { render } from '@solidjs/testing-library';
import {
  $getRoot,
  $isElementNode,
  $isTextNode,
  KEY_BACKSPACE_COMMAND,
  KEY_ENTER_COMMAND,
  PASTE_COMMAND,
} from 'lexical';
import { flush } from 'solid-js';
import { buildComposerTurnEnvelopes, ComposerBar } from '../src/features/composer/ComposerBar';
import {
  ComposerEditor,
  type ComposerEditorHandle,
  detectEditorTrigger,
  type SerializedComposerTurn,
} from '../src/primitives/editor';
import type { MentionCandidate, MentionProviderRegistry } from '../src/registries/mentionRegistry';

describe('detectEditorTrigger (5-trigger grammar & suppression)', () => {
  test('enforces all 5 positive trigger rules including colon scoping on !', () => {
    // `/` at column 0 and immediately after newline
    expect(detectEditorTrigger('/compact', 8)).toEqual({
      prefix: '/',
      start: 0,
      end: 8,
      query: 'compact',
    });
    expect(detectEditorTrigger('hello\n/rev', 10)).toEqual({
      prefix: '/',
      start: 6,
      end: 10,
      query: 'rev',
    });

    // `@` at SOL and after whitespace
    expect(detectEditorTrigger('@explore', 8)).toEqual({
      prefix: '@',
      start: 0,
      end: 8,
      query: 'explore',
    });
    expect(detectEditorTrigger('ask @verify', 11)).toEqual({
      prefix: '@',
      start: 4,
      end: 11,
      query: 'verify',
    });

    // `$` after whitespace/SOL followed by [a-zA-Z]
    expect(detectEditorTrigger('use $ui-primitives', 18)).toEqual({
      prefix: '$',
      start: 4,
      end: 18,
      query: 'ui-primitives',
    });

    // `#` preceded by whitespace
    expect(detectEditorTrigger('link #right-split-host', 22)).toEqual({
      prefix: '#',
      start: 5,
      end: 22,
      query: 'right-split-host',
    });

    // `!` with and without colon scoping
    expect(detectEditorTrigger('check !diff', 11)).toEqual({
      prefix: '!',
      start: 6,
      end: 11,
      query: 'diff',
    });
    expect(detectEditorTrigger('inspect !file:src/app.ts', 24)).toEqual({
      prefix: '!',
      start: 8,
      end: 24,
      query: 'file:src/app.ts',
    });
    expect(detectEditorTrigger('see !symbol:ComposerEditor', 26)).toEqual({
      prefix: '!',
      start: 4,
      end: 26,
      query: 'symbol:ComposerEditor',
    });
  });

  test('suppresses false positives: paths, emails, decorators, currency, template vars, headings, hex colors, non-null assertions, and code blocks', () => {
    // File paths must not trigger `/`
    expect(detectEditorTrigger('edit packages/ui/src', 20)).toBeNull();
    expect(detectEditorTrigger('  /indented', 11)).toBeNull();

    // Emails and PascalCase decorators must not trigger `@`
    expect(detectEditorTrigger('contact user@domain.com', 23)).toBeNull();
    expect(detectEditorTrigger('@Decorator', 10)).toBeNull();
    expect(detectEditorTrigger('apply @Component', 16)).toBeNull();

    // Currency and template strings must not trigger `$`
    expect(detectEditorTrigger('costs $100', 10)).toBeNull();
    expect(detectEditorTrigger('costs $20', 9)).toBeNull();
    expect(detectEditorTrigger('interpolate ${foo}', 18)).toBeNull();

    // Markdown headings at column 0 and hex colors must not trigger `#`
    expect(detectEditorTrigger('# Heading', 9)).toBeNull();
    expect(detectEditorTrigger('#Heading', 8)).toBeNull();
    expect(detectEditorTrigger('line1\n#Heading', 14)).toBeNull();
    expect(detectEditorTrigger('color #11100E', 13)).toBeNull();

    // Punctuation and TypeScript non-null assertions must not trigger `!`
    expect(detectEditorTrigger('Fix this!', 9)).toBeNull();
    expect(detectEditorTrigger('read user!.id', 13)).toBeNull();

    // Fenced code blocks and inline backticks suppress all 5 triggers
    const inFence = '```ts\n@explore !diff $skill #proj\n/cmd';
    expect(detectEditorTrigger(inFence, inFence.length)).toBeNull();
    expect(detectEditorTrigger('run `use @explore`', 17)).toBeNull();
    expect(detectEditorTrigger('run `check !diff`', 16)).toBeNull();
  });
});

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
      prefix: '!',
      rawText: '!diff',
      label: 'diff',
      kind: 'diff',
      tokenCount: 1_200,
    });
    editorHandle.insertChip({
      prefix: '@',
      rawText: '@explore',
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
    expect(chipEls[0]?.textContent).toContain('!');
    expect(chipEls[0]?.textContent).toContain('diff');
    expect(chipEls[0]?.textContent).toContain('1.2k tok');

    // Dual serialization returns clean prompt text + structured chips array.
    const serialized = editorHandle.getSerializedTurn();
    expect(serialized.text).toContain('Review');
    expect(serialized.text).toContain('!diff');
    expect(serialized.chips.map((c) => c.rawText)).toEqual(['!diff', '@explore', '$ui-primitives']);

    // Envelope builder splits chips into attachedContext, activeSkills, and delegationTargets.
    const envelopes = buildComposerTurnEnvelopes(serialized, 'steer');
    expect(envelopes.attachedContext.map((c) => c.rawText)).toEqual(['!diff']);
    expect(envelopes.delegationTargets.map((c) => c.rawText)).toEqual(['@explore']);
    expect(envelopes.activeSkills.map((c) => c.rawText)).toEqual(['$ui-primitives']);
    expect(envelopes.queueMode).toBe('steer');

    // Now test Backspace unwrapping: place cursor immediately after a single chip and dispatch KEY_BACKSPACE_COMMAND.
    editorHandle.clear();
    editorHandle.insertChip({
      prefix: '!',
      rawText: '!diff',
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

    // Chip is unwrapped into editable raw text `!diff` (0 chips left, raw text preserved).
    const afterUnwrap = editorHandle.getSerializedTurn();
    expect(afterUnwrap.chips).toHaveLength(0);
    expect(afterUnwrap.text).toContain('!diff');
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

describe('<ComposerBar /> candidate picks', () => {
  const searches: string[] = [];
  const rows: Record<string, readonly MentionCandidate[]> = {
    di: [{ id: '!diff', prefix: '!', kind: 'diff', ref: '!diff', label: 'diff' }],
    gi: [{ id: '!git', prefix: '!', kind: 'git', ref: '!git', label: 'git', disabled: true }],
    fi: [{ id: '!file:', prefix: '!', kind: 'file', ref: '!file:', label: 'file', scope: true }],
  };
  const registry = {
    search: async (_prefix: string, query: string) => {
      searches.push(query);
      return rows[query] ?? [];
    },
  } as unknown as MentionProviderRegistry;

  async function typeAndPick(text: string): Promise<ComposerEditorHandle> {
    let handle: ComposerEditorHandle | null = null;
    render(() => (
      <ComposerBar
        registry={registry}
        onSubmitTurn={() => undefined}
        onReady={(h) => {
          handle = h;
        }}
      />
    ));
    flush();
    const editorHandle = handle as unknown as ComposerEditorHandle;
    editorHandle.setText(text);
    flush();
    await Promise.resolve();
    await Promise.resolve();
    flush();
    editorHandle
      .getEditor()
      ?.dispatchCommand(KEY_ENTER_COMMAND, new KeyboardEvent('keydown', { key: 'Enter' }));
    flush();
    return editorHandle;
  }

  test('inserts the candidate ref verbatim, without doubling its trigger prefix', async () => {
    const handle = await typeAndPick('!di');
    const turn = handle.getSerializedTurn();
    expect(turn.chips).toHaveLength(1);
    expect(turn.chips[0]?.rawText).toBe('!diff');
  });

  test('never inserts a chip for a disabled candidate picked by keyboard', async () => {
    const handle = await typeAndPick('!gi');
    expect(handle.getSerializedTurn().chips).toHaveLength(0);
  });

  test('drills a scope row into editable text so the scoped search continues', async () => {
    searches.length = 0;
    const handle = await typeAndPick('!fi');
    await Promise.resolve();
    flush();
    const turn = handle.getSerializedTurn();
    expect(turn.chips).toHaveLength(0);
    expect(turn.text).toBe('!file:');
    expect(searches).toContain('file:');
  });
});
