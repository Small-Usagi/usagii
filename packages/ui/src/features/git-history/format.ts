import type { BlameRowOwner } from '../../primitives/code/BlameRow';

const localeOf = (): string | undefined =>
  (typeof document !== 'undefined' && document.documentElement.lang) || undefined;

export function formatFullDate(dateIso: string): string {
  const ms = Date.parse(dateIso);
  if (!Number.isFinite(ms)) return dateIso;
  return new Date(ms).toLocaleString(localeOf(), { dateStyle: 'medium', timeStyle: 'short' });
}

export function splitPath(path: string): { readonly base: string; readonly dir: string } {
  const at = path.lastIndexOf('/');
  return at === -1 ? { base: path, dir: '' } : { base: path.slice(at + 1), dir: path.slice(0, at) };
}

/** Git bodies are hard-wrapped near 72 columns: joins wrapped lines, keeps paragraphs and lists. */
export function unwrapBody(body: string): string {
  return body
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/([^\n])\n(?![\n\s*\-\d#>])/g, '$1 ')
    .replace(/\n{2,}/g, '\n');
}

const TONES: readonly BlameRowOwner['tone'][] = ['honey', 'violet', 'sky', 'emerald', 'slate'];

/** The same author always gets the same colour, in every file. */
export function authorTone(author: string): BlameRowOwner['tone'] {
  let hash = 0;
  for (const char of author) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  return TONES[hash % TONES.length] ?? 'slate';
}

/** Git's id for lines that are not committed yet. */
export const isUncommitted = (oid: string): boolean => /^0+$/.test(oid);
