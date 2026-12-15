import { marked, type Tokens } from 'marked';
import remend from 'remend';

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

/**
 * Splits a Markdown document into top-level blocks so completed earlier blocks stay
 * memoized while only the active trailing block re-renders on 16ms streaming ticks.
 */
export function splitMarkdownBlocks(
  rawSource: string,
  isStreaming: boolean,
): readonly MarkdownStreamBlock[] {
  if (rawSource.length === 0) return [];
  const healed = healStreamingMarkdown(rawSource, isStreaming);
  const tokens = marked.lexer(healed, { gfm: true, breaks: false });

  // Reference definitions (`[1]: https://…`) render nothing on their own, but every
  // block is rendered in isolation, so append them to prose blocks or `[text][1]`
  // references in other blocks would render as literal brackets.
  const defsSuffix = tokens
    .filter((t) => t.type === 'def')
    .map((t) => t.raw.trim())
    .join('\n');
  const nonSpaceTokens = tokens.filter((t) => t.type !== 'space' && t.type !== 'def');
  const lastIdx = nonSpaceTokens.length - 1;
  const blocks: MarkdownStreamBlock[] = [];

  for (let i = 0; i < nonSpaceTokens.length; i++) {
    const token = nonSpaceTokens[i];
    if (!token) continue;
    const settled = !isStreaming || i < lastIdx;

    if (token.type === 'code') {
      const codeToken = token as Tokens.Code;
      const cleanLang = (codeToken.lang ?? '').trim().split(/\s+/)[0] ?? '';
      const safeLang = SAFE_LANG_RE.test(cleanLang) ? cleanLang : '';
      const lower = safeLang.toLowerCase();
      const kind: MarkdownBlockKind =
        lower === 'mermaid' ? 'mermaid' : lower === 'spec' ? 'spec' : 'code';

      blocks.push({
        kind,
        raw: codeToken.raw,
        lang: safeLang,
        codeText: codeToken.text,
        settled,
      });
      continue;
    }

    blocks.push({
      kind: 'prose',
      raw: defsSuffix ? `${token.raw.trimEnd()}\n\n${defsSuffix}\n` : token.raw,
      lang: '',
      codeText: '',
      settled,
    });
  }

  return blocks;
}
