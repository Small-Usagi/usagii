/** Pure text rules behind {@link MarkdownEditor}: how a line is colored, and what each toolbar button changes. */

export type MarkdownTokenKind =
  | 'plain'
  | 'mark'
  | 'heading'
  | 'marker'
  | 'strong'
  | 'emphasis'
  | 'code'
  | 'link'
  | 'quote'
  | 'variable';

export interface MarkdownToken {
  readonly kind: MarkdownTokenKind;
  readonly text: string;
}

export type MarkdownFormat =
  | 'heading'
  | 'bold'
  | 'italic'
  | 'bullets'
  | 'numbers'
  | 'checklist'
  | 'quote'
  | 'code'
  | 'link';

/** Replace `from`..`to` with `text`, then select `start`..`end`. */
export interface TextEdit {
  readonly from: number;
  readonly to: number;
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

/** A longer line is shown in one color: the inline rules would get slow, and it is data, not prose. */
const INLINE_MAX = 2000;
const FENCE = /^\s*(?:```|~~~)/;
const INLINE =
  /(`[^`]+`)|(\*\*)([^*]+)(\*\*)|(\[)([^\]]+)(\]\([^)]*\))|(?<![*\w])([*_])([^*_\s][^*_]*)([*_])(?![*\w])/g;

/**
 * The lines of a text, each with one letter in front that says what it is: `f` a code fence, `c` a line inside one,
 * `t` text. As plain strings, a line that didn't change is equal and isn't drawn again.
 */
export function markdownLines(text: string): string[] {
  let inCode = false;
  return text.split('\n').map((line) => {
    if (FENCE.test(line)) {
      inCode = !inCode;
      return `f${line}`;
    }
    return `${inCode ? 'c' : 't'}${line}`;
  });
}

function inlineTokens(text: string, base: MarkdownTokenKind): MarkdownToken[] {
  if (text.length > INLINE_MAX) return [{ kind: base, text }];
  const tokens: MarkdownToken[] = [];
  const push = (kind: MarkdownTokenKind, part: string | undefined): void => {
    if (part) tokens.push({ kind, text: part });
  };
  let at = 0;
  for (const match of text.matchAll(INLINE)) {
    push(base, text.slice(at, match.index));
    at = match.index + match[0].length;
    if (match[1]) {
      push('code', match[1]);
    } else if (match[2]) {
      push('mark', match[2]);
      push('strong', match[3]);
      push('mark', match[4]);
    } else if (match[5]) {
      push('mark', match[5]);
      push('link', match[6]);
      push('mark', match[7]);
    } else {
      push('mark', match[8]);
      push('emphasis', match[9]);
      push('mark', match[10]);
    }
  }
  push(base, text.slice(at));
  return tokens;
}

function blockTokens(line: string): MarkdownToken[] {
  const kind = line[0];
  const text = line.slice(1);
  if (kind === 'f') return [{ kind: 'mark', text }];
  if (kind === 'c') return [{ kind: 'code', text }];
  const heading = /^(#{1,6}\s)(.*)$/.exec(text);
  if (heading) {
    return [
      { kind: 'mark', text: heading[1] ?? '' },
      { kind: 'heading', text: heading[2] ?? '' },
    ];
  }
  const block = /^(\s*(?:(?:[-*+]|\d+[.)])\s(?:\[[ xX]\]\s)?|>\s?))(.*)$/.exec(text);
  if (!block) return inlineTokens(text, 'plain');
  const marker = block[1] ?? '';
  return [
    { kind: 'marker', text: marker },
    ...inlineTokens(block[2] ?? '', marker.trimStart().startsWith('>') ? 'quote' : 'plain'),
  ];
}

/** Colors one entry of {@link markdownLines}. The tokens always add up to the line's exact text. */
export function markdownTokens(line: string, variables: readonly string[] = []): MarkdownToken[] {
  let tokens = blockTokens(line);
  for (const variable of variables) {
    tokens = tokens.flatMap((token) =>
      token.kind === 'variable' || !token.text.includes(variable)
        ? [token]
        : token.text
            .split(variable)
            .flatMap((text, index): MarkdownToken[] => [
              ...(index > 0 ? [{ kind: 'variable' as const, text: variable }] : []),
              { kind: token.kind, text },
            ]),
    );
  }
  return tokens.filter((token) => token.text !== '');
}

/** Puts marks around the selection, or takes them away when they are already there. */
function wrap(
  text: string,
  start: number,
  end: number,
  before: string,
  after: string,
  placeholder: string,
): TextEdit {
  const wrapped =
    start !== end &&
    text.slice(start - before.length, start) === before &&
    text.slice(end, end + after.length) === after &&
    // `*` next to another `*` is bold, not italic.
    (before !== '*' || text[start - 2] !== '*');
  if (wrapped) {
    return {
      from: start - before.length,
      to: end + after.length,
      text: text.slice(start, end),
      start: start - before.length,
      end: end - before.length,
    };
  }
  const inner = text.slice(start, end) || placeholder;
  const from = start + before.length;
  return {
    from: start,
    to: end,
    text: `${before}${inner}${after}`,
    start: from,
    end: from + inner.length,
  };
}

function eachLine(
  text: string,
  start: number,
  end: number,
  change: (lines: string[]) => string[],
): TextEdit {
  const from = text.lastIndexOf('\n', start - 1) + 1;
  // A selection that ends at the start of a line doesn't include that line.
  const last = end > start && text[end - 1] === '\n' ? end - 1 : end;
  const next = text.indexOf('\n', last);
  const to = next < 0 ? text.length : next;
  const changed = change(text.slice(from, to).split('\n')).join('\n');
  return {
    from,
    to,
    text: changed,
    start: start === end ? from + changed.length : from,
    end: from + changed.length,
  };
}

const ANY_PREFIX = /^(\s*)(?:#{1,6}\s+|>\s?|(?:[-*+]|\d+[.)])\s(?:\[[ xX]\]\s)?)/;

const LINE_FORMATS = {
  bullets: { has: /^\s*[-*+]\s(?!\[[ xX]\]\s)/, mark: () => '- ' },
  numbers: { has: /^\s*\d+[.)]\s/, mark: (index: number) => `${String(index + 1)}. ` },
  checklist: { has: /^\s*[-*+]\s\[[ xX]\]\s/, mark: () => '- [ ] ' },
  quote: { has: /^\s*>\s?/, mark: () => '> ' },
} as const;

/** What a toolbar button changes. `placeholder` is the word to put between the marks when nothing is selected. */
export function formatMarkdown(
  format: MarkdownFormat,
  text: string,
  start: number,
  end: number,
  placeholder: string,
): TextEdit {
  switch (format) {
    case 'bold':
      return wrap(text, start, end, '**', '**', placeholder);
    case 'italic':
      return wrap(text, start, end, '*', '*', placeholder);
    case 'code':
      return text.slice(start, end).includes('\n')
        ? wrap(text, start, end, '```\n', '\n```', '')
        : wrap(text, start, end, '`', '`', placeholder);
    case 'link':
      return wrap(text, start, end, '[', '](https://)', placeholder);
    case 'heading':
      // Each press goes one size down, then back to text.
      return eachLine(text, start, end, (lines) =>
        lines.map((line) => {
          const level = /^(#{1,6})\s/.exec(line)?.[1]?.length ?? 0;
          const rest = line.replace(ANY_PREFIX, '');
          return level >= 3 ? rest : `${'#'.repeat(level + 1)} ${rest}`;
        }),
      );
    default: {
      const { has, mark } = LINE_FORMATS[format];
      return eachLine(text, start, end, (lines) =>
        lines.every((line) => has.test(line))
          ? lines.map((line) => line.replace(ANY_PREFIX, '$1'))
          : lines.map((line, index) => {
              const indent = /^\s*/.exec(line)?.[0] ?? '';
              return `${indent}${mark(index)}${line.replace(ANY_PREFIX, '$1').slice(indent.length)}`;
            }),
      );
    }
  }
}

/** Enter inside a list starts the next item; on an empty item it ends the list. Undefined outside a list. */
export function continueList(text: string, start: number, end: number): TextEdit | undefined {
  const lineStart = text.lastIndexOf('\n', start - 1) + 1;
  const item = /^(\s*)([-*+]|\d+[.)])(\s)(\[[ xX]\]\s)?(.*)$/.exec(text.slice(lineStart, start));
  if (!item) return undefined;
  const [, indent = '', bullet = '', space = '', box, content = ''] = item;
  if (content === '') {
    return { from: lineStart, to: end, text: '', start: lineStart, end: lineStart };
  }
  const next = /^\d/.test(bullet)
    ? `${String(Number.parseInt(bullet, 10) + 1)}${bullet.slice(-1)}`
    : bullet;
  const insert = `\n${indent}${next}${space}${box ? '[ ] ' : ''}`;
  const caret = start + insert.length;
  return { from: start, to: end, text: insert, start: caret, end: caret };
}
