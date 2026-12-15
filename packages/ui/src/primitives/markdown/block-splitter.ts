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

  // Every block is rendered in isolation, so a `[text][1]` reference cannot see a `[1]: …`
  // definition elsewhere in the reply. `tokens.links` is marked's document-wide, first-wins
  // map (nested definitions included); prepend only the definitions a block references so
  // a newly streamed definition does not invalidate settled blocks that never use it.
  const definitions = new Map<string, LinkDefinition>(Object.entries(tokens.links ?? {}));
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
      raw: withReferencedDefinitions(token.raw, definitions),
      lang: '',
      codeText: '',
      settled,
    });
  }

  return blocks;
}
