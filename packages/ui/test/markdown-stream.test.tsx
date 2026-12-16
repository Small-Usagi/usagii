import { describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
import {
  MarkdownStream,
  type MarkdownStreamSpecPayload,
  splitMarkdownBlocks,
} from '../src/primitives/markdown';
import { createInlineBlockRegistry } from '../src/registries/inlineBlockRegistry';

describe('<MarkdownStream />', () => {
  test('renders an unclosed ```ts fence and unclosed inline formatting mid-stream before closing delimiters arrive', () => {
    const [content, setContent] = createSignal('Here is a **streaming snippet');
    const [streaming, setStreaming] = createSignal(true);

    const view = render(() => <MarkdownStream content={content()} isStreaming={streaming()} />);

    // Unclosed bold text is healed mid-stream by remend.
    expect(view.container.querySelector('strong')?.textContent).toContain('streaming snippet');

    // Now stream an unclosed ```ts fence — mounts immediately in .ura-code-block with badge `ts`.
    setContent('Here is a **streaming snippet:**\n\n```ts\nconst answer = 42;');
    flush();

    const codeBlock = view.container.querySelector('.ura-code-block');
    expect(codeBlock).not.toBeNull();
    expect(codeBlock?.querySelector('.ura-code-lang')?.textContent).toBe('ts');
    expect(codeBlock?.querySelector('code')?.textContent).toContain('const answer = 42;');

    // Appending more lines and closing the fence updates cleanly without flicker.
    setContent(
      'Here is a **streaming snippet:**\n\n```ts\nconst answer = 42;\nconsole.log(answer);\n```',
    );
    setStreaming(false);
    flush();

    expect(view.container.querySelectorAll('.ura-code-block')).toHaveLength(1);
    expect(view.container.querySelector('code')?.textContent).toContain('console.log(answer);');
  });

  test('keeps completed earlier code blocks memoized (not re-highlighted) as trailing chunks append', () => {
    const highlightCalls: Array<{ code: string; lang: string; streaming: boolean }> = [];
    const highlightSpy = (
      code: string,
      lang: string,
      options: { readonly streaming: boolean },
    ): string => {
      highlightCalls.push({ code, lang, streaming: options.streaming });
      return `<span class="ura-code-line"><span class="ura-code-lc">${code}</span></span>`;
    };

    const completedBlock = '```ts\nconst stable = 1;\n```';
    const [content, setContent] = createSignal(`${completedBlock}\n\nTrailing paragraph`);

    render(() => (
      <MarkdownStream content={content()} isStreaming={true} highlightCode={highlightSpy} />
    ));

    expect(highlightCalls).toHaveLength(1);
    expect(highlightCalls[0]).toEqual({
      code: 'const stable = 1;',
      lang: 'ts',
      streaming: false,
    });

    // Stream multiple trailing chunks after the completed code block.
    setContent(`${completedBlock}\n\nTrailing paragraph chunk 1`);
    flush();
    setContent(`${completedBlock}\n\nTrailing paragraph chunk 1 chunk 2`);
    flush();
    setContent(`${completedBlock}\n\nTrailing paragraph chunk 1 chunk 2\n\nAnother paragraph`);
    flush();

    // The earlier completed code block must NOT have been re-highlighted.
    expect(highlightCalls).toHaveLength(1);
  });

  test('routes ```mermaid fences to pele with source toggle and graceful fallback on invalid syntax', () => {
    const mermaidMd = ['```mermaid', 'flowchart LR', '  A[Client] --> B[Engine]', '```'].join('\n');

    const view = render(() => <MarkdownStream content={mermaidMd} isStreaming={false} />);

    const mermaidBlock = view.container.querySelector('.ura-mermaid-block');
    expect(mermaidBlock).not.toBeNull();
    const peleHost = mermaidBlock?.querySelector('.ura-genui-pele-host');
    expect(peleHost?.querySelector('svg')).not.toBeNull();

    // Toggle to source view and back to diagram view.
    const toggleBtn = mermaidBlock?.querySelector<HTMLButtonElement>(
      'button[data-mermaid-action="toggle-source"]',
    );
    expect(toggleBtn).not.toBeNull();
    if (toggleBtn) {
      fireEvent.click(toggleBtn);
    }
    expect(mermaidBlock?.querySelector('.ura-genui-pele-host')).toBeNull();
    expect(mermaidBlock?.querySelector('pre[data-lang="mermaid"] code')?.textContent).toContain(
      'flowchart LR',
    );

    if (toggleBtn) {
      fireEvent.click(toggleBtn);
    }
    expect(mermaidBlock?.querySelector('.ura-genui-pele-host svg')).not.toBeNull();

    // Invalid Mermaid syntax falls back cleanly to source view without crashing.
    const invalidMd = '```mermaid\n@@@ not valid mermaid syntax @@@\n```';
    const invalidView = render(() => <MarkdownStream content={invalidMd} isStreaming={false} />);
    expect(invalidView.container.querySelector('.ura-mermaid-block')).not.toBeNull();
    expect(invalidView.container.querySelector('pre[data-lang="mermaid"]')).not.toBeNull();
  });

  test('routes ```spec blocks to InlineBlockHost when registered without disturbing prose/code', () => {
    const registry = createInlineBlockRegistry();
    registry.register<MarkdownStreamSpecPayload>({
      kind: 'genui-spec',
      label: 'Spec',
      component: (p) => (
        <div data-testid="spec-host" data-streaming={p.payload.isStreaming ? 'true' : 'false'}>
          {p.payload.specText}
        </div>
      ),
    });

    const md = [
      'Intro prose.',
      '',
      '```spec',
      'Card(title="Hello")',
      '```',
      '',
      '```js',
      'export const x = 1;',
      '```',
    ].join('\n');

    const view = render(() => (
      <MarkdownStream
        content={md}
        isStreaming={false}
        inlineBlockRegistry={registry}
        specBlockKind="genui-spec"
      />
    ));

    expect(view.container.querySelector('[data-testid="spec-host"]')?.textContent).toContain(
      'Card(title="Hello")',
    );
    expect(view.container.querySelector('.ura-code-lang')?.textContent).toBe('js');
  });

  test('escapes raw HTML scripts and neutralizes javascript:, data: and vbscript: links while preserving https: links', () => {
    const hostileMd = [
      '<script>window.__xss = 1</script>',
      '',
      '<img src="x" onerror="alert(1)" />',
      '',
      '[bad link](javascript:alert(1)) and [safe link](https://example.com/docs)',
      '',
      '[data link](data:text/html,%3Cscript%3Ealert%281%29%3C/script%3E) and [vb link](vbscript:msgbox(1))',
    ].join('\n');

    const view = render(() => <MarkdownStream content={hostileMd} isStreaming={false} />);

    expect(view.container.querySelector('script')).toBeNull();
    expect(view.container.querySelector('img')).toBeNull();
    const anchors = Array.from(view.container.querySelectorAll<HTMLAnchorElement>('a'));
    // Only the allowlisted link survives as an anchor; every unsafe scheme renders as plain text.
    expect(anchors.map((a) => a.getAttribute('href'))).toEqual(['https://example.com/docs']);
    const safeLink = anchors.find((a) => a.getAttribute('href') === 'https://example.com/docs');
    expect(safeLink?.textContent).toBe('safe link');
  });
  test('resolves reference-style links whose definition lives in a different block', () => {
    const view = render(() => (
      <MarkdownStream
        content={'See [the docs][1].\n\nMore text.\n\n[1]: https://example.com/docs\n'}
        isStreaming={false}
      />
    ));
    const link = view.container.querySelector('a');
    expect(link?.getAttribute('href')).toBe('https://example.com/docs');
    expect(link?.textContent).toBe('the docs');
    expect(view.container.textContent).not.toContain('[1]');
    expect(view.container.querySelectorAll('.ura-markdown-block')).toHaveLength(2);
  });

  test('wrap toggles a code fence nested inside a list item', () => {
    const view = render(() => (
      <MarkdownStream content={'- step\n\n  ```sh\n  echo hi\n  ```\n'} isStreaming={false} />
    ));
    const block = view.container.querySelector<HTMLElement>('.ura-markdown-block .ura-code-block');
    const wrapBtn = block?.querySelector<HTMLButtonElement>('button[data-code-action="wrap"]');
    expect(wrapBtn).not.toBeNull();
    fireEvent.click(wrapBtn as HTMLButtonElement);
    expect(block?.getAttribute('data-wrapped')).toBe('true');
    expect(wrapBtn?.getAttribute('aria-pressed')).toBe('true');
  });
  test('direct renderSpecBlock output tracks a growing spec fence and its settle', () => {
    const [content, setContent] = createSignal('```spec\na');
    const [streaming, setStreaming] = createSignal(true);
    const view = render(() => (
      <MarkdownStream
        content={content()}
        isStreaming={streaming()}
        renderSpecBlock={(specText, isStreaming) => (
          <div data-testid="spec-out" data-streaming={isStreaming ? 'true' : 'false'}>
            {specText}
          </div>
        )}
      />
    ));
    const out = () => view.container.querySelector('[data-testid="spec-out"]');
    expect(out()?.textContent).toBe('a');
    setContent('```spec\nab');
    flush();
    expect(out()?.textContent).toBe('ab');
    setContent('```spec\nabc\n```');
    setStreaming(false);
    flush();
    expect(out()?.textContent).toBe('abc');
    expect(out()?.getAttribute('data-streaming')).toBe('false');
  });

  test('resolves a reference whose definition is nested in a blockquote', () => {
    const view = render(() => (
      <MarkdownStream
        content={'> [ref]: https://example.com/nested\n\nSee [ref].\n'}
        isStreaming={false}
      />
    ));
    expect(view.container.querySelector('a')?.getAttribute('href')).toBe(
      'https://example.com/nested',
    );
  });

  test('only appends definitions to prose blocks that reference them', () => {
    const blocks = splitMarkdownBlocks(
      'Plain paragraph.\n\nUses [a][1].\n\n[1]: https://example.com/a\n',
      false,
    );
    expect(blocks[0]?.raw).toBe('Plain paragraph.');
    expect(blocks[1]?.raw).toContain('[1]: <https://example.com/a>');
  });
  test.each([
    [
      'an escaped bracket in the label',
      'See [a\\]b].\n\n[a\\]b]: https://x.com/1\n',
      ['https://x.com/1'],
    ],
    ['case-folded labels (ẞ → ss)', 'See [ẞ].\n\n[ẞ]: https://x.com/s\n', ['https://x.com/s']],
    [
      'an escaped backslash in the destination',
      'See [x].\n\n[x]: https://x.com/a\\\\\\(b\n',
      ['https://x.com/a\\(b'],
    ],
    [
      'first-definition-wins over a later duplicate in another block',
      'See [x].\n\n[x]: https://x.com/first\n\n> [x]: https://x.com/second\n>\n> quoted [x]\n',
      ['https://x.com/first', 'https://x.com/first'],
    ],
  ])('cross-block references resolve like a whole-document parse: %s', (_name, source, hrefs) => {
    const view = render(() => <MarkdownStream content={source} isStreaming={false} />);
    const actual = Array.from(view.container.querySelectorAll('a')).map((a) =>
      a.getAttribute('href'),
    );
    expect(actual).toEqual(hrefs);
  });
});
