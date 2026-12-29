import { z } from 'zod';
import { hasWorktreeRelativeShape } from './worktree-path';

const REFINE_MSG = { message: 'invalid git history value' } as const;

function utf8Bytes(min: number, max: number) {
  return z.string().refine((s) => {
    const n = new TextEncoder().encode(s).length;
    return n >= min && n <= max;
  }, REFINE_MSG);
}

const repoPath = utf8Bytes(1, 1024).refine((s) => s.trim().length > 0, REFINE_MSG);
const relPath = utf8Bytes(1, 1024).refine(hasWorktreeRelativeShape, REFINE_MSG);
const relPathOpt = utf8Bytes(0, 1024)
  .refine((p) => p === '' || hasWorktreeRelativeShape(p), REFINE_MSG)
  .optional();
const distroOpt = z.string().min(1).max(64).optional();
/** A commit id as Git prints it. Hex only, so it can never be read as a Git option or a range. */
const commitOid = z.string().regex(/^[0-9a-f]{4,64}$/);

/** Most commits one `git.log` page holds. */
export const GIT_LOG_PAGE_MAX = 200;
/** Most lines one `git.blame.result` holds; a longer file is cut there and marked `truncated`. */
export const GIT_BLAME_LINES_MAX = 20_000;
/** Most files one `git.show.result` lists; `fileCount` still counts them all. */
export const GIT_SHOW_FILES_MAX = 300;

/**
 * @primitive gitCommitEntrySchema (`GitCommitEntry`)
 * @invariants Strict `git.log.result` entries accept omitted `parents` and
 * `refs`. Each array has at most 16 entries; parent OIDs are 4–64 characters
 * and ref labels are 1–128 UTF-8 bytes.
 * @consumers `GitService`, `WorkspaceService`, the UI workspace session
 * (Inspector history) and `createGitHistoryStore`.
 */
export const gitCommitEntrySchema = z.strictObject({
  oid: z.string().min(4).max(64),
  shortOid: z.string().min(4).max(16),
  author: utf8Bytes(0, 128),
  dateIso: z.string().max(64),
  subject: utf8Bytes(0, 512),
  parents: z.array(z.string().min(4).max(64)).max(16).optional(),
  refs: z.array(utf8Bytes(1, 128)).max(16).optional(),
});
export type GitCommitEntry = z.infer<typeof gitCommitEntrySchema>;

export const gitBlameCommitSchema = z.strictObject({
  oid: z.string().min(4).max(64),
  author: utf8Bytes(0, 512),
  dateIso: z.string().max(64),
  summary: utf8Bytes(0, 2048),
  /** The file before this commit, which may have had another name; absent when the commit added it. */
  previous: z.strictObject({ oid: commitOid, filePath: utf8Bytes(1, 1024) }).optional(),
});
export type GitBlameCommit = z.infer<typeof gitBlameCommitSchema>;

export const gitBlameSpanSchema = z.strictObject({
  /** Index into `commits`. */
  commit: z.int().nonnegative(),
  /** How many consecutive lines that commit last changed. */
  lines: z.int().positive(),
});
export type GitBlameSpan = z.infer<typeof gitBlameSpanSchema>;

/**
 * @primitive Git history payloads (`git.log`, `git.blame`, `git.show`)
 * @invariants
 * - `git.log` pages with `skip` from a fixed `rev`, so a new commit cannot shift a later page.
 * - `git.blame.result` names each commit once and run-length encodes ownership (`spans`), because a
 *   per-line author and summary made one file's reply about five times larger. The span lines add
 *   up to `lines.length`. Without `rev` it blames the working tree, whose uncommitted lines carry an
 *   all-zero oid.
 * - `git.show` without `filePath` is the light summary (message body and per-file counts, no hunks);
 *   with it, the one file's hunks. A merge is compared with its first parent.
 * - Every reply that names a full `rev` / `oid` is immutable and safe to cache.
 * @consumers `GitService`, `WorkspaceService`, `createGitHistoryStore`
 */
export const gitLogPayloadSchema = z.strictObject({
  repoPath,
  limit: z.int().min(1).max(GIT_LOG_PAGE_MAX).optional(),
  skip: z.int().min(0).max(10_000_000).optional(),
  rev: commitOid.optional(),
  filePath: relPathOpt,
  distro: distroOpt,
});

export const gitLogResultPayloadSchema = z.strictObject({
  repoPath: utf8Bytes(1, 1024),
  commits: z.array(gitCommitEntrySchema).max(GIT_LOG_PAGE_MAX),
  hasMore: z.boolean().optional(),
});

export const gitBlamePayloadSchema = z.strictObject({
  repoPath,
  filePath: relPath,
  rev: commitOid.optional(),
  distro: distroOpt,
});

export const gitBlameResultPayloadSchema = z.strictObject({
  repoPath: utf8Bytes(1, 1024),
  filePath: utf8Bytes(1, 1024),
  commits: z.array(gitBlameCommitSchema).max(GIT_BLAME_LINES_MAX),
  spans: z.array(gitBlameSpanSchema).max(GIT_BLAME_LINES_MAX),
  lines: z.array(z.string().max(65_536)).max(GIT_BLAME_LINES_MAX),
  truncated: z.boolean(),
});
export type GitBlame = z.infer<typeof gitBlameResultPayloadSchema>;

export const gitShowPayloadSchema = z.strictObject({
  repoPath,
  oid: commitOid,
  filePath: relPath.optional(),
  /** The path before a rename, so Git reports the rename instead of an added file. */
  oldFilePath: relPath.optional(),
  distro: distroOpt,
});
