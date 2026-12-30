import { marked, type Tokens } from 'marked';
import remend, { isWithinCodeBlock } from 'remend';

const SAFE_LANG_RE = /^[a-zA-Z0-9_+#.-]{1,32}$/;

export type MarkdownBlockKind = 'prose' | 'code' | 'mermaid' | 'spec';

export interface MarkdownStreamBlock {
  readonly kind: MarkdownBlockKind;
  readonly raw: string;
  readonly lang: string;
  readonly codeText: string;
  /** True once a subsequent top-level block has begun or the stream has completed. */
  readonly settled: boolean;
}

/**
 * Heals incomplete trailing Markdown syntax (unclosed ``` fences, inline backticks,
 * **bold** / _italic_, partial links, and incomplete GFM table rows) via `remend`
 * while a response is actively streaming.
 */
export function healStreamingMarkdown(raw: string, isStreaming: boolean): string {
  if (!isStreaming || raw.length === 0) return raw;
  return remend(raw);
}

type LinkDefinition = { readonly href: string; readonly title?: string | null };

/** Same label normalisation marked uses for its `tokens.links` keys (escapes are kept as written). */
function normalizeReferenceLabel(label: string): string {
  return label.trim().replace(/\s+/g, ' ').toLowerCase().toUpperCase().toLowerCase();
}

/** Bracketed spans that can name a reference label: no unescaped `[` or `]` inside. */
const REFERENCE_LABEL_RE = /\[((?:[^[\]\\]|\\.)+)\]/g;

function formatDefinition(label: string, link: LinkDefinition): string {
  // marked stores the destination unescaped, so re-escape backslashes before reparsing it.
  const href = link.href.replace(/\\/g, '\\\\').replace(/[<>]/g, encodeURIComponent);
  const title = link.title ? ` "${link.title.replace(/["\\]/g, (ch) => `\\${ch}`)}"` : '';
  return `[${label}]: <${href}>${title}`;
}

/**
 * Prepends the document's winning definitions for the labels this block references. Prepending
 * keeps first-definition-wins: a duplicate definition later in the block cannot override them.
 * Cost is one map lookup per bracketed span in the block, independent of the definition count.
 */
function withReferencedDefinitions(
  raw: string,
  definitions: ReadonlyMap<string, LinkDefinition>,
): string {
  if (definitions.size === 0 || !raw.includes('[')) return raw;
  const used = new Map<string, LinkDefinition>();
  for (const match of raw.matchAll(REFERENCE_LABEL_RE)) {
    const key = normalizeReferenceLabel(match[1] ?? '');
    const link = definitions.get(key);
    if (link && !used.has(key)) used.set(key, link);
  }
  if (used.size === 0) return raw;
  const prefix = [...used].map(([label, link]) => formatDefinition(label, link)).join('\n');
  return `${prefix}\n\n${raw}`;
}

type Definitions = ReadonlyMap<string, LinkDefinition>;

const lex = (source: string) => marked.lexer(source, { gfm: true, breaks: false });
type BlockToken = ReturnType<typeof lex>[number];
const isBlock = (token: BlockToken): boolean => token.type !== 'space' && token.type !== 'def';

function toBlock(
  token: BlockToken,
  definitions: Definitions,
  settled: boolean,
): MarkdownStreamBlock {
  if (token.type === 'code') {
    const codeToken = token as Tokens.Code;
    const cleanLang = (codeToken.lang ?? '').trim().split(/\s+/)[0] ?? '';
    const safeLang = SAFE_LANG_RE.test(cleanLang) ? cleanLang : '';
    const lower = safeLang.toLowerCase();
    const kind: MarkdownBlockKind =
      lower === 'mermaid' ? 'mermaid' : lower === 'spec' ? 'spec' : 'code';
    return { kind, raw: codeToken.raw, lang: safeLang, codeText: codeToken.text, settled };
  }
  return {
    kind: 'prose',
    raw: withReferencedDefinitions(token.raw, definitions),
    lang: '',
    codeText: '',
    settled,
  };
}

/**
 * Splits a Markdown document into top-level blocks so completed earlier blocks stay
 * memoized while only the active trailing block re-renders on streaming ticks.
 */
export function splitMarkdownBlocks(
  rawSource: string,
  isStreaming: boolean,
): readonly MarkdownStreamBlock[] {
  if (rawSource.length === 0) return [];
  const tokens = lex(healStreamingMarkdown(rawSource, isStreaming));
  // Every block is rendered in isolation, so a `[text][1]` reference cannot see a `[1]: …`
  // definition elsewhere in the reply. `tokens.links` is marked's document-wide, first-wins
  // map (nested definitions included); prepend only the definitions a block references so
  // a newly streamed definition does not invalidate settled blocks that never use it.
  const definitions = new Map<string, LinkDefinition>(Object.entries(tokens.links ?? {}));
  const blocks = tokens.filter(isBlock);
  return blocks.map((token, i) =>
    toBlock(token, definitions, !isStreaming || i < blocks.length - 1),
  );
}

/** Blocks at the end of a growing document that later text can still change. */
const OPEN_BLOCKS = 2;

/** A link definition up to the first character of its title. */
const DEFINITION_TITLE_RE =
  /(?:^|\n)[ \t>]*\[(?:[^[\]\\]|\\.)+\]:\s*(?:<[^\n>]*>|[^<\s]\S*)\s+(["'(])/g;

/** Where a link definition begins whose title has not ended yet: it takes in all blocks up to its end. */
function openDefinitionStart(tokens: readonly BlockToken[], text: string): number {
  if (!text.includes(']:')) return text.length;
  // The next end of a title for each kind of quote, so many titles are still read in one pass.
  const ends = new Map<string, number>();
  let index = 0;
  let tokenEnd = tokens[0]?.raw.length ?? text.length;
  for (const match of text.matchAll(DEFINITION_TITLE_RE)) {
    // A match can begin with the line break before it.
    while (match.index + 1 >= tokenEnd && index < tokens.length) {
      index += 1;
      tokenEnd += tokens[index]?.raw.length ?? text.length;
    }
    if (tokens[index]?.type === 'code') continue;
    const close = match[1] === '(' ? ')' : (match[1] ?? '');
    const start = match.index + match[0].length;
    let at = ends.get(close) ?? 0;
    if (at < start) {
      at = start;
      while (at < text.length && text[at] !== close) at += text[at] === '\\' ? 2 : 1;
      ends.set(close, at);
    }
    if (at >= text.length) return match.index;
  }
  return text.length;
}

const NO_REPAIRS = {
  bold: false,
  boldItalic: false,
  comparisonOperators: false,
  htmlTags: false,
  images: false,
  inlineCode: false,
  italic: false,
  links: false,
  setextHeadings: false,
  singleTilde: false,
  strikethrough: false,
};
const leavesMathOpen = (raw: string): boolean =>
  raw.includes('$$') && remend(raw, { ...NO_REPAIRS, katex: true }) !== raw;

/** Whether `remend` would take what follows for code; `marked` may not, for example inside HTML. */
const leavesFenceOpen = (raw: string): boolean => {
  if (!raw.includes('```') && !raw.includes('~~~')) return false;
  const text = `${raw}\n\n`;
  return isWithinCodeBlock(text, text.length);
};

/** How many of the `done` tokens stay as they are whatever follows; `text` starts with them. */
function finalCount(done: readonly BlockToken[], text: string): number {
  const definitionStart = openDefinitionStart(done, text);
  let count = 0;
  let end = 0;
  let mathOpen = false;
  for (const [index, token] of done.entries()) {
    end += token.raw.length;
    if (end > definitionStart || leavesFenceOpen(token.raw)) break;
    if (leavesMathOpen(token.raw)) mathOpen = !mathOpen;
    // Indented text right after a link definition is prose, but read on its own it would be code.
    if (!mathOpen && token.type !== 'def') count = index + 1;
  }
  return count;
}

/**
 * @primitive createBlockSplitter
 * @invariants
 * - Gives the blocks of `splitMarkdownBlocks` for a reply that grows at its end, but reads only the text
 *   after the blocks that can no longer change, so a tick costs the same in a long reply as in a short one.
 * - A block is final once two more have begun after it, unless it is inside `$$`, a link definition or, for
 *   `remend`, a code fence that has not ended. Link definitions carry over in both directions.
 * - Text that did not grow from the last one, or that is complete, is read in full.
 * @consumers `<MarkdownStream />`
 */
export function createBlockSplitter(): typeof splitMarkdownBlocks {
  let last = '';
  let prefix = '';
  let finalTokens: BlockToken[] = [];
  let finalLinks: Record<string, LinkDefinition> = {};
  let finalBlocks: MarkdownStreamBlock[] = [];
  let finalBlocksKey = '';

  const reset = (): void => {
    prefix = '';
    finalTokens = [];
    finalLinks = {};
    finalBlocks = [];
    finalBlocksKey = '';
  };

  return (rawSource, isStreaming) => {
    // marked rewrites carriage returns, so its tokens would not line up with the source.
    if (!isStreaming || rawSource.length === 0 || rawSource.includes('\r')) {
      reset();
      last = '';
      return splitMarkdownBlocks(rawSource, isStreaming);
    }
    if (!rawSource.startsWith(last)) reset();
    last = rawSource;
    const rest = rawSource.slice(prefix.length);
    const tokens = lex(healStreamingMarkdown(rest, true));
    const definitions: Definitions = new Map(
      Object.entries({ ...(tokens.links ?? {}), ...finalLinks }),
    );
    const key = definitions.size === 0 ? '' : JSON.stringify([...definitions]);
    if (key !== finalBlocksKey) {
      finalBlocks = finalTokens.map((token) => toBlock(token, definitions, true));
      finalBlocksKey = key;
    }
    const open = tokens.filter(isBlock);
    const blocks = [
      ...finalBlocks,
      ...open.map((token, i) => toBlock(token, definitions, i < open.length - 1)),
    ];

    const firstOpen = open.at(-OPEN_BLOCKS);
    const before = firstOpen ? tokens.slice(0, tokens.indexOf(firstOpen)) : [];
    const done = before.slice(0, finalCount(before, rest));
    const doneText = done.map((token) => token.raw).join('');
    if (doneText.length > 0 && rest.startsWith(doneText)) {
      prefix += doneText;
      const doneBlocks = done.filter(isBlock);
      finalTokens = [...finalTokens, ...doneBlocks];
      finalBlocks = blocks.slice(0, finalTokens.length);
      if ((tokens.links && Object.keys(tokens.links).length > 0) || doneText.includes(']:')) {
        finalLinks = { ...(lex(doneText).links ?? {}), ...finalLinks };
      }
    }
    return blocks;
  };
}
