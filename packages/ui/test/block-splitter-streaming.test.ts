import { describe, expect, test } from 'bun:test';
import {
  createBlockSplitter,
  splitMarkdownBlocks,
} from '../src/primitives/markdown/block-splitter';

const DOCS: Readonly<Record<string, string>> = {
  mixed:
    '# Title\n\nSome **bold** text\nover two lines.\n\n- one\n- two\n\n  still two\n\n- three\n\nAfter the list.\n\n```ts\nconst a = 1;\n\nconst b = `x`;\n```\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n> quote\nlazy line\n\nEnd.\n',
  setextAndRules: 'One\n===\n\nTwo\n---\n\nText\n\n---\n\n***\n\nText\n* item\n* item\n\nLast',
  indented:
    'Para\n\n    code line\n\n    more code\n\nPara\n    not code\n\n1. a\n\n   nested\n\n       deep\n\n2. b\n\ntail',
  definitions:
    'See [one][1] and [two].\n\nMore prose.\n\n[1]: https://a.example/x "T"\n\nAgain [one][1].\n\n> [two]: <https://b.example>\n\nMiddle.\n\n[1]: https://late.example\n\nThe end, [two] and [1].\n',
  html: '<div>\nhtml\n\n</div>\n\ntext\n\n<!-- a\n\ncomment -->\n\n<pre>\nx\n\ny</pre>\n\nafter\n\nmore\n',
  fences:
    '~~~\na\n```\nb\n~~~\n\n````md\n```js\nx\n```\n````\n\ntext\n\n```mermaid\ngraph TD\n```\n\n```\n\nopen fence\n\nstill open\n',
  adjacent: '# A\n## B\ntext\n# C\n- x\n# D\n```\ncode\n```\ntext right after\n\n\n\n\nfar\n',
  math: 'Sum:\n\n$$\na\n\nb\n\nc\n\n$$\n\nprose\n\nmore `$$` prose\n\n$$x$$ and\n\nlast\n\nend\n',
  openTitles:
    'See [x] and [y].\n\n[x]: /url "title\n# A\n# B\n\nend"\n\nafter\n\n[y]: /b (never closed\n\nmore\n\ntext\n\ntail\n',
  unicode: 'こんにちは。\n\n- 一\n- 二\n\n🙂 emoji\n\n終わり\n',
};

describe('createBlockSplitter', () => {
  for (const [name, doc] of Object.entries(DOCS)) {
    for (const step of [1, 7]) {
      test(`gives the blocks of a full read at every tick: ${name}, ${step} at a time`, () => {
        const split = createBlockSplitter();
        for (let end = step; end < doc.length + step; end += step) {
          const text = doc.slice(0, end);
          expect(split(text, true)).toEqual([...splitMarkdownBlocks(text, true)]);
        }
        expect(split(doc, false)).toEqual([...splitMarkdownBlocks(doc, false)]);
      });
    }
  }

  test('starts over when the text is replaced instead of continued', () => {
    const split = createBlockSplitter();
    split(DOCS.mixed ?? '', true);
    const other = 'Other\n\ntext\n\nhere\n\nnow';
    expect(split(other, true)).toEqual([...splitMarkdownBlocks(other, true)]);
    expect(split('', true)).toEqual([]);
    const windows = 'a\r\n\r\nb\r\n\r\nc\r\n\r\nd';
    expect(split(windows, true)).toEqual([...splitMarkdownBlocks(windows, true)]);
  });

  test('keeps the finished blocks themselves while the text grows', () => {
    const split = createBlockSplitter();
    const start = 'one\n\ntwo\n\nthree\n\nfour';
    const before = split(start, true);
    expect(split(`${start} more`, true)[0]).toBe(before[0]);
  });

  test('a link title that ends later still takes in the blocks before its end', () => {
    const split = createBlockSplitter();
    const text = '[x]: /url "title\n# A\n# B\nend';
    split(text, true);
    expect(split(`${text}"`, true)).toEqual([...splitMarkdownBlocks(`${text}"`, true)]);
  });
});
