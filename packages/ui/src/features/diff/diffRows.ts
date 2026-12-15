import type { GitDiffLine } from '@usagii/shared';

/** A `[start, end)` character range inside one line of code. */
export type CharRange = readonly [number, number];

const LANGUAGE_BY_EXTENSION: Readonly<Record<string, string>> = {
  mts: 'ts',
  cts: 'ts',
  markdown: 'md',
  htm: 'html',
};

/** Highlighter language for a file path, taken from its extension (`ts`, `py`, `css`, …). */
export function languageFromPath(filePath: string): string {
  const base = filePath.slice(filePath.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return '';
  const ext = base.slice(dot + 1).toLowerCase();
  return LANGUAGE_BY_EXTENSION[ext] ?? ext;
}

const WORD_PATTERN = /\w+|\s+|[^\w\s]/g;
/** Lines with more pieces than this skip word marks (the LCS table grows with the square). */
const MAX_WORD_PIECES = 240;
/** Below this share of unchanged text the pair reads as a rewrite, so no word marks are drawn. */
const MIN_SHARED_RATIO = 0.25;

interface Piece {
  readonly text: string;
  readonly start: number;
}

function splitPieces(text: string): Piece[] {
  const pieces: Piece[] = [];
  for (const match of text.matchAll(WORD_PATTERN)) {
    pieces.push({ text: match[0], start: match.index ?? 0 });
  }
  return pieces;
}

function mergeRanges(ranges: CharRange[]): CharRange[] {
  const out: CharRange[] = [];
  for (const range of ranges) {
    const last = out[out.length - 1];
    if (last && range[0] <= last[1]) {
      out[out.length - 1] = [last[0], Math.max(last[1], range[1])];
    } else {
      out.push(range);
    }
  }
  return out;
}

/** Trims whitespace off each range's ends so marks hug the changed words. */
function hugRanges(text: string, ranges: CharRange[]): CharRange[] {
  const out: CharRange[] = [];
  for (const [rawStart, rawEnd] of ranges) {
    let start = rawStart;
    let end = rawEnd;
    while (start < end && /\s/.test(text[start] ?? '')) start++;
    while (end > start && /\s/.test(text[end - 1] ?? '')) end--;
    if (end > start) out.push([start, end]);
  }
  return out;
}

/**
 * Word-level changes between a removed line and the added line that replaced it, as character
 * ranges on each side. Returns `null` when the lines share too little to make marks useful.
 */
export function wordDiffRanges(
  oldText: string,
  newText: string,
): { readonly old: readonly CharRange[]; readonly new: readonly CharRange[] } | null {
  const a = splitPieces(oldText);
  const b = splitPieces(newText);
  if (a.length === 0 || b.length === 0) return null;
  if (a.length > MAX_WORD_PIECES || b.length > MAX_WORD_PIECES) return null;

  const width = b.length + 1;
  const table = new Uint16Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i * width + j] =
        a[i]?.text === b[j]?.text
          ? (table[(i + 1) * width + j + 1] ?? 0) + 1
          : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0);
    }
  }

  const oldRanges: CharRange[] = [];
  const newRanges: CharRange[] = [];
  let shared = 0;
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    const pa = a[i];
    const pb = b[j];
    if (pa && pb && pa.text === pb.text) {
      if (pa.text.trim()) shared += pa.text.length;
      i++;
      j++;
    } else if (
      pa &&
      (!pb || (table[(i + 1) * width + j] ?? 0) >= (table[i * width + j + 1] ?? 0))
    ) {
      oldRanges.push([pa.start, pa.start + pa.text.length]);
      i++;
    } else if (pb) {
      newRanges.push([pb.start, pb.start + pb.text.length]);
      j++;
    }
  }

  const longest = Math.max(oldText.trim().length, newText.trim().length, 1);
  if (shared / longest < MIN_SHARED_RATIO) return null;
  return {
    old: hugRanges(oldText, mergeRanges(oldRanges)),
    new: hugRanges(newText, mergeRanges(newRanges)),
  };
}

/**
 * Word marks for every line of a hunk, by line index. Each run of removed lines is paired, in
 * order, with the run of added lines right after it; unpaired and context lines get no marks.
 */
export function hunkWordMarks(lines: readonly GitDiffLine[]): ReadonlyArray<readonly CharRange[]> {
  const marks: (readonly CharRange[])[] = lines.map(() => []);
  let i = 0;
  while (i < lines.length) {
    if (lines[i]?.kind !== 'del') {
      i++;
      continue;
    }
    const dels: number[] = [];
    while (lines[i]?.kind === 'del') dels.push(i++);
    const adds: number[] = [];
    while (lines[i]?.kind === 'add') adds.push(i++);
    for (let k = 0; k < Math.min(dels.length, adds.length); k++) {
      const del = dels[k] as number;
      const add = adds[k] as number;
      const ranges = wordDiffRanges(lines[del]?.text ?? '', lines[add]?.text ?? '');
      if (!ranges) continue;
      marks[del] = ranges.old;
      marks[add] = ranges.new;
    }
  }
  return marks;
}

/** One row of the split view: the old side (left) and the new side (right), by line index. */
export interface SplitRow {
  readonly left: number | null;
  readonly right: number | null;
}

/** Pairs a hunk's lines for the split view; context lines sit on both sides. */
export function buildSplitRowIndexes(lines: readonly GitDiffLine[]): readonly SplitRow[] {
  const rows: SplitRow[] = [];
  let i = 0;
  while (i < lines.length) {
    if (lines[i]?.kind === 'context') {
      rows.push({ left: i, right: i });
      i++;
      continue;
    }
    const dels: number[] = [];
    while (lines[i]?.kind === 'del') dels.push(i++);
    const adds: number[] = [];
    while (lines[i]?.kind === 'add') adds.push(i++);
    if (dels.length === 0 && adds.length === 0) {
      i++;
      continue;
    }
    for (let k = 0; k < Math.max(dels.length, adds.length); k++) {
      rows.push({ left: dels[k] ?? null, right: adds[k] ?? null });
    }
  }
  return rows;
}

/** Splits note text on backticks so `code` spans can render as code chips. */
export function splitNoteCode(
  body: string,
): ReadonlyArray<{ readonly code: boolean; readonly text: string }> {
  const parts = body.split('`');
  // An odd count of backticks leaves the last one unclosed: keep it as plain text.
  if (parts.length % 2 === 0) {
    const tail = parts.pop() ?? '';
    parts[parts.length - 1] = `${parts[parts.length - 1] ?? ''}\`${tail}`;
  }
  return parts
    .map((text, index) => ({ code: index % 2 === 1, text }))
    .filter((part) => part.text.length > 0);
}
