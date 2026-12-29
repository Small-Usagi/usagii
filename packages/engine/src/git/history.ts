import {
  GIT_BLAME_LINES_MAX,
  GIT_LOG_PAGE_MAX,
  GIT_SHOW_FILES_MAX,
  type GitBlame,
  type GitBlameCommit,
  type GitBlameSpan,
  type GitCommitEntry,
  type GitDiffFile,
} from '@usagii/shared';
import { parseUnifiedDiff, unquoteGitPath } from './diff-parser';

/** Runs one Git command in the repository a caller already resolved. */
export type GitHistoryRun = (
  args: readonly string[],
  options?: { readonly allowNonZero?: boolean },
) => Promise<{ readonly exitCode: number; readonly stdout: string }>;

export interface GitLogPage {
  readonly commits: GitCommitEntry[];
  readonly hasMore: boolean;
}

export interface GitCommitDetail {
  readonly body: string;
  readonly files: GitDiffFile[];
  readonly fileCount: number;
  readonly addedCount: number;
  readonly removedCount: number;
  readonly truncated: boolean;
}

export type GitBlameData = Pick<GitBlame, 'commits' | 'spans' | 'lines' | 'truncated'>;

const BLAME_TEXT_MAX_CHARS = 4 * 1024 * 1024;
const LINE_MAX_CHARS = 65_536;
const PATH_MAX_BYTES = 1024;
const BODY_MAX_CHARS = 16_384;
/** A longer patch is cut at a hunk boundary: nobody reads it inline, and it would stall the pane. */
const PATCH_LINES_MAX = 3000;
/** Most hunks `gitDiffFileSchema` accepts for one file. */
const PATCH_HUNKS_MAX = 512;

const literal = (path: string): string => `:(literal)${path}`;

/** Cuts `text` to `maxBytes` of UTF-8 without splitting a character. */
function clipUtf8(text: string, maxBytes: number): string {
  if (text.length * 3 <= maxBytes) return text;
  const bytes = new TextEncoder().encode(text);
  if (bytes.length <= maxBytes) return text;
  return new TextDecoder().decode(bytes.subarray(0, maxBytes)).replace(/\uFFFD+$/, '');
}

function parseLog(raw: string): GitCommitEntry[] {
  const commits: GitCommitEntry[] = [];
  for (const rawRecord of raw.split('\u001e')) {
    const record = rawRecord.trim();
    if (!record) continue;
    const [
      oid = '',
      shortOid = '',
      author = '',
      dateIso = '',
      subject = '',
      rawParents = '',
      rawRefs = '',
    ] = record.split('\u001f');
    if (oid.length < 4) continue;
    const parents = rawParents
      .trim()
      .split(/\s+/)
      .filter((p) => p.length >= 4)
      .slice(0, 16);
    const refs = rawRefs
      .split(',')
      .map((r) =>
        r
          .trim()
          .replace(/^HEAD\s*->\s*/, '')
          .replace(/^tag:\s*/, ''),
      )
      .filter((r) => r.length > 0 && r !== 'HEAD' && !r.endsWith('/HEAD'))
      .map((r) => clipUtf8(r, 128))
      .slice(0, 16);
    commits.push({
      oid,
      shortOid: (shortOid || oid.slice(0, 7)).slice(0, 16),
      author: clipUtf8(author, 128),
      dateIso: dateIso.slice(0, 64),
      subject: clipUtf8(subject, 512),
      ...(parents.length > 0 ? { parents } : {}),
      ...(refs.length > 0 ? { refs } : {}),
    });
  }
  return commits;
}

export async function readGitLog(
  run: GitHistoryRun,
  input: {
    readonly limit?: number;
    readonly skip?: number;
    readonly rev?: string;
    readonly filePath?: string;
  },
): Promise<GitLogPage> {
  const limit = Math.min(GIT_LOG_PAGE_MAX, Math.max(1, input.limit ?? 50));
  // One commit past the page answers "is there more?" without a second, full-history count.
  const args = [
    'log',
    '--topo-order',
    input.rev ?? 'HEAD',
    '-n',
    String(limit + 1),
    ...(input.skip ? [`--skip=${input.skip}`] : []),
    '--format=%H%x1f%h%x1f%an%x1f%aI%x1f%s%x1f%P%x1f%D%x1e',
    '--',
    ...(input.filePath ? [literal(input.filePath)] : []),
  ];
  let res = await run(args, { allowNonZero: true });
  if (res.exitCode !== 0) {
    // Only a repository without a first commit has an empty history; any other failure is one.
    const head = await run(['rev-parse', '--verify', '--quiet', 'HEAD'], { allowNonZero: true });
    if (head.exitCode === 1 && !input.rev) return { commits: [], hasMore: false };
    res = await run(args);
  }
  const commits = parseLog(res.stdout);
  return { commits: commits.slice(0, limit), hasMore: commits.length > limit };
}

/**
 * Parses `git blame --porcelain`, which describes a commit only the first time it appears
 * (`--line-porcelain` repeats it on every line and is about five times larger).
 */
export function parsePorcelainBlame(raw: string): GitBlameData {
  const commits: GitBlameCommit[] = [];
  const indexByOid = new Map<string, number>();
  const spans: GitBlameSpan[] = [];
  const lines: string[] = [];
  let current = -1;
  let chars = 0;
  let at = 0;
  while (at < raw.length) {
    let end = raw.indexOf('\n', at);
    if (end === -1) end = raw.length;
    const row = raw.slice(at, raw[end - 1] === '\r' ? end - 1 : end);
    at = end + 1;
    if (row.startsWith('\t')) {
      if (current < 0) continue;
      const text = row.slice(1, 1 + LINE_MAX_CHARS);
      chars += text.length;
      if (lines.length >= GIT_BLAME_LINES_MAX || chars > BLAME_TEXT_MAX_CHARS) {
        return { commits, spans, lines, truncated: true };
      }
      lines.push(text);
      const last = spans.at(-1);
      if (last?.commit === current) {
        spans[spans.length - 1] = { commit: current, lines: last.lines + 1 };
      } else {
        spans.push({ commit: current, lines: 1 });
      }
      continue;
    }
    const oid = /^([0-9a-f]{40,64}) \d+ \d+/.exec(row)?.[1];
    if (oid) {
      const known = indexByOid.get(oid);
      if (known !== undefined) {
        current = known;
      } else {
        // An owner past the line cap would have no line, and one more than the reply may hold.
        if (lines.length >= GIT_BLAME_LINES_MAX) return { commits, spans, lines, truncated: true };
        current = commits.length;
        indexByOid.set(oid, current);
        commits.push({ oid, author: '', dateIso: '', summary: '' });
      }
      continue;
    }
    const commit = commits[current];
    if (!commit) continue;
    if (row.startsWith('author ')) {
      commits[current] = { ...commit, author: clipUtf8(row.slice(7).trim(), 128) };
    } else if (row.startsWith('author-time ')) {
      const seconds = Number.parseInt(row.slice(12), 10);
      if (Number.isFinite(seconds)) {
        commits[current] = { ...commit, dateIso: new Date(seconds * 1000).toISOString() };
      }
    } else if (row.startsWith('summary ')) {
      commits[current] = { ...commit, summary: clipUtf8(row.slice(8).trim(), 512) };
    } else if (row.startsWith('previous ')) {
      const previous = /^previous ([0-9a-f]{40,64}) (.+)$/.exec(row);
      const filePath = unquoteGitPath(previous?.[2] ?? '');
      // A path too long for the reply is left out: a cut one would name another file.
      if (previous?.[1] && filePath && Buffer.byteLength(filePath) <= PATH_MAX_BYTES) {
        commits[current] = { ...commit, previous: { oid: previous[1], filePath } };
      }
    }
  }
  return { commits, spans, lines, truncated: false };
}

export async function readGitBlame(
  run: GitHistoryRun,
  input: { readonly filePath: string; readonly rev?: string },
): Promise<GitBlameData> {
  // `git blame` takes a plain path, not a pathspec: `:(literal)` would be part of the file name.
  const res = await run([
    'blame',
    '--porcelain',
    ...(input.rev ? [input.rev] : []),
    '--',
    input.filePath,
  ]);
  return parsePorcelainBlame(res.stdout);
}

const STATUS_BY_LETTER: Readonly<Record<string, GitDiffFile['status']>> = {
  A: 'added',
  C: 'added',
  D: 'deleted',
  R: 'renamed',
};

/** Parses `git show --raw --numstat -z`: every status record first, then every count record. */
export function parseCommitSummary(raw: string): Omit<GitCommitDetail, 'body'> {
  const tokens = raw.split('\u0000');
  const statusByPath = new Map<string, GitDiffFile['status']>();
  const files: GitDiffFile[] = [];
  let fileCount = 0;
  let addedCount = 0;
  let removedCount = 0;
  for (let i = 0; i < tokens.length; i += 1) {
    const token = (tokens[i] ?? '').replace(/^\n+/, '');
    if (token.startsWith(':')) {
      const letter = token.slice(token.lastIndexOf(' ') + 1)[0] ?? 'M';
      if (letter === 'R' || letter === 'C') i += 1;
      i += 1;
      statusByPath.set(tokens[i] ?? '', STATUS_BY_LETTER[letter] ?? 'modified');
      continue;
    }
    const counts = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(token);
    if (!counts) continue;
    let oldPath = counts[3] ?? '';
    let newPath = oldPath;
    if (!newPath) {
      oldPath = tokens[i + 1] ?? '';
      newPath = tokens[i + 2] ?? '';
      i += 2;
    }
    if (!newPath) continue;
    const isBinary = counts[1] === '-';
    const added = isBinary ? 0 : Number(counts[1]);
    const removed = isBinary ? 0 : Number(counts[2]);
    fileCount += 1;
    addedCount += added;
    removedCount += removed;
    if (files.length >= GIT_SHOW_FILES_MAX) continue;
    files.push({
      oldPath: oldPath || newPath,
      newPath,
      status: statusByPath.get(newPath) ?? (oldPath === newPath ? 'modified' : 'renamed'),
      isBinary,
      addedCount: added,
      removedCount: removed,
      hunks: [],
    });
  }
  return { files, fileCount, addedCount, removedCount, truncated: fileCount > files.length };
}

/** Keeps whole hunks within the patch limits, without the raw patch text the viewer never reads. */
function trimPatch(file: GitDiffFile): { readonly file: GitDiffFile; readonly truncated: boolean } {
  const hunks: GitDiffFile['hunks'] = [];
  let count = 0;
  let clipped = false;
  for (const hunk of file.hunks) {
    if (hunks.length >= PATCH_HUNKS_MAX) break;
    if (hunks.length > 0 && count + hunk.lines.length > PATCH_LINES_MAX) break;
    count += hunk.lines.length;
    const lines = hunk.lines.slice(0, PATCH_LINES_MAX).map((line) => {
      if (line.text.length <= LINE_MAX_CHARS) return line;
      clipped = true;
      return { ...line, text: line.text.slice(0, LINE_MAX_CHARS) };
    });
    hunks.push({ ...hunk, patch: '', lines });
  }
  const kept = hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0);
  const total = file.hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0);
  return { file: { ...file, hunks }, truncated: clipped || kept < total };
}

export async function readGitCommit(
  run: GitHistoryRun,
  input: { readonly oid: string; readonly filePath?: string; readonly oldFilePath?: string },
): Promise<GitCommitDetail> {
  // `-m --first-parent`: a merge shows what it brought in, not an empty combined diff.
  const show = ['show', '-m', '--first-parent', '--no-color', '--no-ext-diff', '-M'];
  if (input.filePath) {
    const paths = new Set([input.oldFilePath ?? input.filePath, input.filePath]);
    const res = await run([...show, '--format=', input.oid, '--', ...[...paths].map(literal)]);
    const parsed = parseUnifiedDiff(res.stdout);
    const found =
      parsed.find((file) => file.newPath === input.filePath) ??
      parsed.find((file) => file.status !== 'deleted') ??
      parsed[0];
    // Git quotes unusual names in a patch header; the caller already has them as they are.
    const patch = found
      ? trimPatch({
          ...found,
          oldPath: input.oldFilePath ?? input.filePath,
          newPath: input.filePath,
        })
      : undefined;
    return {
      body: '',
      files: patch ? [patch.file] : [],
      fileCount: patch ? 1 : 0,
      addedCount: patch?.file.addedCount ?? 0,
      removedCount: patch?.file.removedCount ?? 0,
      truncated: patch?.truncated ?? false,
    };
  }
  const res = await run([...show, '--format=%b%x1e', '--raw', '--numstat', '-z', input.oid, '--']);
  const cut = res.stdout.indexOf('\u001e');
  return {
    body: res.stdout.slice(0, Math.max(0, cut)).trim().slice(0, BODY_MAX_CHARS),
    ...parseCommitSummary(res.stdout.slice(cut + 1)),
  };
}
