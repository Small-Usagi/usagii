import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
import {
  InstructionTagsContext,
  useInstructionTags,
} from '../src/features/composer/instruction-tags';
import { MarkdownEditor } from '../src/primitives/markdown-editor';
import {
  continueList,
  formatMarkdown,
  markdownLines,
  markdownTokens,
  type TextEdit,
} from '../src/primitives/markdown-editor/markdown-text';

afterEach(cleanup);

const done = (text: string, edit: TextEdit): string =>
  text.slice(0, edit.from) + edit.text + text.slice(edit.to);

describe('markdown text rules', () => {
  test('colored tokens always add up to the exact text', () => {
    const text =
      '# Title\n\n- **bold** and *it* `c` [a](b)\n- [x] done\n1. one\n> quote\n```ts\n**not bold**\n```\n**open *x\n$ARGUMENTS and `$ARGUMENTS`\nsnake_case_name 2*3*4';
    const lines = markdownLines(text);
    const tokens = lines.map((line) => markdownTokens(line, ['$ARGUMENTS']));
    expect(tokens.map((line) => line.map((token) => token.text).join('')).join('\n')).toBe(text);
    const kinds = tokens.map((line) => line.map((token) => token.kind));
    expect(kinds[0]).toEqual(['mark', 'heading']);
    expect(kinds[2]).toContain('strong');
    expect(kinds[2]).toContain('emphasis');
    expect(kinds[2]).toContain('link');
    // Inside a fence nothing is formatting.
    expect(kinds[7]).toEqual(['code']);
    expect(kinds[10]?.filter((kind) => kind === 'variable')).toHaveLength(2);
    expect(kinds[11]).toEqual(['plain']);
  });

  test('buttons add their marks and take them away again', () => {
    const bold = formatMarkdown('bold', 'a word', 2, 6, 'text');
    expect(done('a word', bold)).toBe('a **word**');
    expect(
      done('a **word**', formatMarkdown('bold', 'a **word**', bold.start, bold.end, 'text')),
    ).toBe('a word');
    // Italic on a bold word adds its own marks instead of eating one of bold's.
    expect(done('**word**', formatMarkdown('italic', '**word**', 2, 6, 'text'))).toBe('***word***');
    expect(done('', formatMarkdown('link', '', 0, 0, 'link'))).toBe('[link](https://)');
    expect(done('a\nb', formatMarkdown('code', 'a\nb', 0, 3, 'x'))).toBe('```\na\nb\n```');
  });

  test('line buttons switch between kinds, and heading goes down in size and back', () => {
    const list = done('a\nb', formatMarkdown('numbers', 'a\nb', 0, 3, ''));
    expect(list).toBe('1. a\n2. b');
    const checks = done(list, formatMarkdown('checklist', list, 0, list.length, ''));
    expect(checks).toBe('- [ ] a\n- [ ] b');
    expect(done(checks, formatMarkdown('checklist', checks, 0, checks.length, ''))).toBe('a\nb');
    let text = 'Title';
    const seen: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      text = done(text, formatMarkdown('heading', text, 0, 0, ''));
      seen.push(text);
    }
    expect(seen).toEqual(['# Title', '## Title', '### Title', 'Title']);
  });

  test('Enter goes on with a list and ends it on an empty item', () => {
    const next = (text: string) => {
      const edit = continueList(text, text.length, text.length);
      return edit && done(text, edit);
    };
    expect(next('- a')).toBe('- a\n- ');
    expect(next('9. a')).toBe('9. a\n10. ');
    expect(next('- [x] a')).toBe('- [x] a\n- [ ] ');
    expect(next('- a\n- ')).toBe('- a\n');
    expect(next('plain')).toBeUndefined();
  });
});

describe('MarkdownEditor', () => {
  test('formats the selection, keeps its shortcuts, and previews what is typed', async () => {
    const [value, setValue] = createSignal('say $ARGUMENTS');
    const keys: string[] = [];
    const view = render(() => (
      <MarkdownEditor
        label="Instructions"
        value={value()}
        variables={[{ token: '$ARGUMENTS', label: 'what you type', hint: 'Hint' }]}
        onInput={setValue}
        onKeyDown={(event) => keys.push(event.key)}
      />
    ));
    const field = view.getByLabelText('Instructions') as HTMLTextAreaElement;
    field.setSelectionRange(0, 3);
    fireEvent.click(view.getByRole('button', { name: 'Bold (Ctrl+B)' }));
    flush();
    expect(value()).toBe('**say** $ARGUMENTS');
    expect(view.container.querySelector('.ura-md-colors')?.textContent).toBe(
      '**say** $ARGUMENTS\n',
    );

    field.setSelectionRange(2, 5);
    fireEvent.keyDown(field, { key: 'b', ctrlKey: true });
    flush();
    expect(value()).toBe('say $ARGUMENTS');
    fireEvent.keyDown(field, { key: 's', ctrlKey: true });
    expect(keys).toEqual(['s']);

    fireEvent.click(view.getByRole('button', { name: 'Preview' }));
    flush();
    expect(view.container.querySelector('.ura-md-preview')?.textContent).toContain(
      'say ‹what you type›',
    );
    expect((view.getByRole('button', { name: 'Heading' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  test('read-only text opens on the preview without formatting buttons', () => {
    const view = render(() => (
      <MarkdownEditor readOnly label="Instructions" value="# Hi" onInput={() => undefined} />
    ));
    expect(view.container.querySelector('.ura-md-preview h1')?.textContent).toBe('Hi');
    expect(view.queryByRole('toolbar')).toBeNull();
  });

  test('a button edit past the length limit is not made, and the count shows near it', () => {
    const [value, setValue] = createSignal('12345678');
    const view = render(() => (
      <MarkdownEditor
        label="Text"
        value={value()}
        maxLength={10}
        showCountFrom={8}
        onInput={setValue}
      />
    ));
    const field = view.getByLabelText('Text') as HTMLTextAreaElement;
    expect(field.maxLength).toBe(10);
    expect(view.container.textContent).toContain('8 / 10');
    field.setSelectionRange(0, 8);
    fireEvent.click(view.getByRole('button', { name: /Bold/ }));
    flush();
    expect(value()).toBe('12345678');
    fireEvent.click(view.getByRole('button', { name: 'Bullet list' }));
    flush();
    expect(value()).toBe('- 12345678');
  });
});

describe('tags in instructions', () => {
  const Tagged = (props: { value: () => string; onInput: (text: string) => void }) => {
    const addon = useInstructionTags(() => 'C:/repo');
    return (
      <MarkdownEditor label="Text" value={props.value()} onInput={props.onInput} addon={addon} />
    );
  };
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    flush();
  };
  const mount = () => {
    const asked: [string, string | undefined][] = [];
    const [value, setValue] = createSignal('');
    const view = render(() => (
      <InstructionTagsContext
        value={{
          agents: () => [
            { id: 'review', name: 'Reviewer' },
            { id: 'explore', name: 'Explorer' },
          ],
          hasProject: () => false,
          searchFiles: async (query, project) => {
            asked.push([query, project]);
            return ['src/my app.ts'];
          },
        }}
      >
        <Tagged value={value} onInput={setValue} />
      </InstructionTagsContext>
    ));
    const field = view.getByRole('textbox', { name: 'Text' }) as HTMLTextAreaElement;
    const type = async (text: string) => {
      field.value = text;
      field.setSelectionRange(text.length, text.length);
      fireEvent.input(field);
      await settle();
    };
    return { asked, value, view, field, type };
  };

  test('@ lists subagents and Enter puts the name in the text', async () => {
    const page = mount();
    await page.type('Ask @rev');
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(1);
    expect(page.field.getAttribute('aria-activedescendant')).toBeTruthy();
    fireEvent.keyDown(page.field, { key: 'Enter' });
    await settle();
    expect(page.value()).toBe('Ask @review ');
    expect(page.field.getAttribute('aria-activedescendant')).toBeNull();
    expect(page.view.container.querySelector('[data-md="variable"]')?.textContent).toBe('@review');
  });

  test('! searches the files of the project and leaves a plain path; Escape only closes the menu', async () => {
    const page = mount();
    await page.type('See !app');
    expect(page.asked.at(-1)).toEqual(['app', 'C:/repo']);
    fireEvent.keyDown(page.field, { key: 'Tab' });
    await settle();
    expect(page.value()).toBe('See `src/my app.ts` ');
    await page.type('See !app');
    let outside = 0;
    const count = () => {
      outside += 1;
    };
    document.addEventListener('keydown', count);
    fireEvent.keyDown(page.field, { key: 'Escape' });
    document.removeEventListener('keydown', count);
    await settle();
    expect(outside).toBe(0);
    expect(page.value()).toBe('See !app');
    expect(page.field.getAttribute('aria-activedescendant')).toBeNull();
  });

  test('without anything to tag from there are no buttons for it', () => {
    const view = render(() => <Tagged value={() => ''} onInput={() => undefined} />);
    expect(view.queryByRole('button', { name: 'Name a subagent' })).toBeNull();
  });
});
