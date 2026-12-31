import {
  closeSync,
  constants,
  lstatSync,
  openSync,
  readlinkSync,
  realpathSync,
  type Stats,
} from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { resolveExactContainedPath } from '../git/contained-path';
import { firstOid } from '../git/git-context';
import { allSettledOrThrow, type HardenedGit, SnapshotGitError } from './hardened-git';

/** Largest untracked or filtered file (Git LFS and the like) a snapshot stores: 5 MiB. */
export const MAX_SNAPSHOT_FILE_BYTES = 5 * 1024 * 1024;
/** Total bytes of untracked files a snapshot stores, and separately of filtered files: 25 MiB. */
export const MAX_UNTRACKED_TOTAL_BYTES = 25 * 1024 * 1024;
/** Most untracked files a snapshot stores. */
export const MAX_UNTRACKED_FILES = 2_000;
/** Longest ignored-and-present listing a snapshot records; past it absence cannot be proved. */
export const MAX_IGNORED_ENTRIES = 20_000;
/** Longest skipped listing; past it, skipped paths are recorded by their directory. */
export const MAX_SKIPPED_ENTRIES = 2_000;

export type SnapshotSkipReason =
  | 'file_too_large'
  | 'total_limit'
  | 'file_limit'
  | 'nested_repository'
  | 'symlink_escape'
  | 'not_a_file'
  | 'unrepresentable_path'
  | 'unreadable';

/** One path (or `dir/`) that exists but is not in the snapshot. */
export interface SkippedPath {
  readonly path: string;
  readonly reason: SnapshotSkipReason;
}

export interface SnapshotLimits {
  readonly maxFileBytes: number;
  readonly maxTotalBytes: number;
  readonly maxFiles: number;
}

export const DEFAULT_SNAPSHOT_LIMITS: SnapshotLimits = {
  maxFileBytes: MAX_SNAPSHOT_FILE_BYTES,
  maxTotalBytes: MAX_UNTRACKED_TOTAL_BYTES,
  maxFiles: MAX_UNTRACKED_FILES,
};

export interface WorktreeTree {
  /** Tree of the working files (tracked edits plus the untracked files within the limits). */
  readonly treeOid: string;
  /** Tree of what was staged; `null` during a merge conflict, without an index or for `'tracked'`. */
  readonly indexTreeOid: string | null;
  readonly headOid: string | null;
  /** Tree of `headOid`; only looked up for `'tracked'`. */
  readonly headTreeOid: string | null;
  readonly skipped: readonly SkippedPath[];
  /** Paths that exist but are ignored (`dir/` for a directory); `null` when unknown. */
  readonly ignored: readonly string[] | null;
}

/** Directories of the older per-file store, which lie inside the worktree. */
const LEGACY_STORE = /(?:^|\/)\.(?:usagii|uraura)\/checkpoints\//;

const splitNul = (text: string): string[] => text.split('\0').filter((p) => p.length > 0);
const joinNul = (paths: readonly string[]): string => paths.map((p) => `${p}\0`).join('');

interface IndexEntries {
  readonly tracked: readonly string[];
  readonly submodules: readonly string[];
  readonly unmerged: boolean;
}

/** Parses `ls-files --stage -z` (`<mode> <oid> <stage>\t<path>`). */
function parseIndexEntries(stdout: string): IndexEntries {
  const tracked: string[] = [];
  const submodules: string[] = [];
  let unmerged = false;
  for (const line of splitNul(stdout)) {
    const tab = line.indexOf('\t');
    const path = line.slice(tab + 1);
    if (line[tab - 1] !== '0') unmerged = true;
    if (line.startsWith('160000')) submodules.push(path);
    else tracked.push(path);
  }
  return { tracked, submodules, unmerged };
}

/** True when a symlink with `target`, sitting at `linkPath`, stays inside `root`. */
export function symlinkStaysInside(root: string, linkPath: string, target: string): boolean {
  if (!target || isAbsolute(target) || /^[A-Za-z]:|^[\\/]/.test(target)) return false;
  const inside = (candidate: string): boolean => {
    const rel = relative(root, candidate);
    return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
  };
  const lexical = resolve(dirname(linkPath), target);
  if (!inside(lexical)) return false;
  try {
    return inside(realpathSync.native(lexical));
  } catch {
    // The target does not exist (yet): its lexical position decides.
    return true;
  }
}

function lstatContained(root: string, rel: string): { readonly abs: string; readonly st: Stats } {
  const abs = resolveExactContainedPath(root, rel, { forWrite: false, noFollowFinal: true });
  return { abs, st: lstatSync(abs) };
}

/** Records skipped paths by directory once there are too many, so the listing stays bounded. */
export function boundSkipped(skipped: readonly SkippedPath[]): SkippedPath[] {
  let current = [...skipped];
  while (current.length > MAX_SKIPPED_ENTRIES) {
    const deepest = Math.max(...current.map((s) => s.path.split('/').filter(Boolean).length));
    if (deepest <= 1) break;
    const byPath = new Map<string, SkippedPath>();
    for (const entry of current) {
      const parts = entry.path.split('/').filter(Boolean);
      const path = parts.length === deepest ? `${parts.slice(0, -1).join('/')}/` : entry.path;
      if (!byPath.has(path)) byPath.set(path, { path, reason: entry.reason });
    }
    current = [...byPath.values()];
  }
  return current.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** Untracked paths within the limits, shallow ones first so a deep dependency folder cannot starve sources. */
function selectUntracked(
  root: string,
  paths: readonly string[],
  limits: SnapshotLimits,
  skipped: SkippedPath[],
): string[] {
  const depth = (p: string): number => p.split('/').length;
  const picked: string[] = [];
  let total = 0;
  for (const path of [...paths].sort((a, b) => depth(a) - depth(b) || (a < b ? -1 : 1))) {
    const skip = (reason: SnapshotSkipReason): void => {
      skipped.push({ path, reason });
    };
    if (path.endsWith('/')) {
      skip('nested_repository');
      continue;
    }
    if (path.includes('\uFFFD')) {
      skip('unrepresentable_path');
      continue;
    }
    if (picked.length >= limits.maxFiles) {
      skip('file_limit');
      continue;
    }
    try {
      const { abs, st } = lstatContained(root, path);
      if (st.isSymbolicLink()) {
        if (symlinkStaysInside(root, abs, readlinkSync(abs))) picked.push(path);
        else skip('symlink_escape');
      } else if (!st.isFile()) skip('not_a_file');
      else if (st.size > limits.maxFileBytes) skip('file_too_large');
      else if (total + st.size > limits.maxTotalBytes) skip('total_limit');
      else {
        total += st.size;
        picked.push(path);
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      // Gone since the listing: nothing to store.
      if (code === 'ENOENT' || code === 'ENOTDIR') continue;
      skip(code ? 'unreadable' : 'unrepresentable_path');
    }
  }
  return picked;
}

/** Adds `paths` to the isolated index; a path Git cannot read is recorded and left out. */
async function addPaths(
  git: HardenedGit,
  paths: readonly string[],
  skipped: SkippedPath[],
): Promise<void> {
  if (paths.length === 0) return;
  // `--remove`: a file deleted since it was listed is simply left out.
  const added = await git.run(['update-index', '--add', '--remove', '-z', '--stdin'], {
    stdin: joinNul(paths),
  });
  if (added.exitCode === 0) return;
  // One unreadable file fails the whole batch: add what can be read, one failure at a time.
  await git.run(
    ['add', '--force', '--ignore-errors', '--pathspec-from-file=-', '--pathspec-file-nul'],
    { stdin: joinNul(paths), env: { GIT_LITERAL_PATHSPECS: '1' } },
  );
  const present = new Set(splitNul((await git.must(['ls-files', '-z'])).stdout));
  for (const path of paths) if (!present.has(path)) skipped.push({ path, reason: 'unreadable' });
}

function isPathUnreadable(root: string, rel: string): boolean {
  try {
    const { abs, st } = lstatContained(root, rel);
    if (st.isSymbolicLink()) return false;
    if (!st.isFile()) return true;
    const fd = openSync(abs, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    closeSync(fd);
    return false;
  } catch {
    return true;
  }
}

/**
 * Tracked edits and deletions, without entering submodules (`add -u` would run their own filters).
 * A file that cannot be read leaves the tree and is recorded, so a rewind never touches it.
 */
async function stageTracked(
  git: HardenedGit,
  entries: IndexEntries,
  skipped: SkippedPath[],
): Promise<void> {
  if (entries.tracked.length === 0) return;
  const pathspecs = ['.', ...entries.submodules.map((p) => `:(exclude,top,literal)${p}`)];
  const res = await git.run(
    ['add', '-u', '--ignore-errors', '--pathspec-from-file=-', '--pathspec-file-nul'],
    { stdin: joinNul(pathspecs) },
  );
  if (res.exitCode === 0) return;
  const unread = await git.must(['diff-files', '--name-only', '--ignore-submodules=all', '-z']);
  const paths = splitNul(unread.stdout);
  if (paths.length === 0) throw new SnapshotGitError('add');
  const unreadable = paths.filter((path) => isPathUnreadable(git.ctx.fsTop, path));
  if (unreadable.length === 0) throw new SnapshotGitError('add');
  for (const path of unreadable) skipped.push({ path, reason: 'unreadable' });
  await git.must(['update-index', '--force-remove', '-z', '--stdin'], {
    stdin: joinNul(unreadable),
  });
  if (unreadable.length < paths.length) {
    const unreadableSet = new Set(unreadable);
    const readable = paths.filter((path) => !unreadableSet.has(path));
    await git.must(['add', '-u', '--pathspec-from-file=-', '--pathspec-file-nul'], {
      stdin: joinNul(readable),
      env: { GIT_LITERAL_PATHSPECS: '1' },
    });
  }
}

/**
 * Files behind a filter driver: a clean one's index entry is the filter's output (an LFS pointer),
 * not the bytes on disk. Their entries are rebuilt from the real bytes, within the limits.
 */
async function storeFilteredBytes(
  git: HardenedGit,
  entries: IndexEntries,
  limits: SnapshotLimits,
  skipped: SkippedPath[],
): Promise<void> {
  if (git.filterDrivers.length === 0 || entries.tracked.length === 0) return;
  const attrs = await git.must(['check-attr', '-z', '--stdin', 'filter'], {
    stdin: joinNul([...new Set(entries.tracked)]),
  });
  const drivers = new Set(git.filterDrivers);
  const fields = attrs.stdout.split('\0');
  const filtered: string[] = [];
  for (let i = 0; i + 2 < fields.length; i += 3) {
    if (drivers.has(fields[i + 2] as string)) filtered.push(fields[i] as string);
  }
  if (filtered.length === 0) return;
  const store: string[] = [];
  let total = 0;
  for (const path of filtered) {
    try {
      const { st } = lstatContained(git.ctx.fsTop, path);
      if (!st.isFile()) store.push(path);
      else if (st.size > limits.maxFileBytes) skipped.push({ path, reason: 'file_too_large' });
      else if (total + st.size > limits.maxTotalBytes) {
        skipped.push({ path, reason: 'total_limit' });
      } else {
        total += st.size;
        store.push(path);
      }
    } catch {
      // Deleted: leaving it out of the tree is exactly its state.
    }
  }
  await git.must(['update-index', '--force-remove', '-z', '--stdin'], { stdin: joinNul(filtered) });
  await addPaths(git, store, skipped);
}

/**
 * Paths that exist but are ignored right now (`dir/` for an ignored directory). `--directory` also
 * reports a directory that merely holds only ignored files; it is dropped when those are listed.
 * `null` when Git fails or the listing exceeds {@link MAX_IGNORED_ENTRIES}.
 */
async function listIgnored(git: HardenedGit): Promise<string[] | null> {
  const listed = await git.run([
    'ls-files',
    '--others',
    '--ignored',
    '--exclude-standard',
    '--directory',
    '-z',
  ]);
  if (listed.exitCode !== 0) return null;
  const all = [...new Set(splitNul(listed.stdout))].sort();
  if (all.length > MAX_IGNORED_ENTRIES) return null;
  const dirs = all.filter((e) => e.endsWith('/'));
  if (dirs.length === 0) return all;
  const checked = await git.run(['check-ignore', '--no-index', '-z', '--stdin'], {
    stdin: joinNul(dirs),
  });
  if (checked.exitCode !== 0 && checked.exitCode !== 1) return null;
  const ignoredDirs = new Set(splitNul(checked.stdout));
  return all.filter(
    (e, i) => !e.endsWith('/') || ignoredDirs.has(e) || !(all[i + 1]?.startsWith(e) ?? false),
  );
}

/**
 * @primitive captureWorktreeTree (`packages/engine/src/checkpoints/snapshot-capture.ts`)
 * @invariants
 * - Works on the isolated index of its {@link HardenedGit} only: the real `.git/index`, `HEAD`,
 *   branches and stash are never written, and no file of the worktree changes.
 * - The temporary index starts as a copy of the real one (fast stat cache), else from `HEAD`, else
 *   empty (unborn `HEAD`). Conflict stages are resolved to the file on disk, there only.
 * - Every path that exists and is not in the tree is in `skipped` or `ignored`; `ignored: null`
 *   means that is not known, and a rewind must then not delete anything on this evidence.
 * - Files behind a filter driver are stored as the bytes on disk, never as the filter's output.
 *   Submodules, nested repositories and links that leave the worktree are never stored.
 * - With `scope: 'tracked'` files Git does not track are neither stored nor listed, and what was
 *   staged is not stored either.
 * - Commands that only read run side by side; one that writes the index always runs alone on it.
 * @consumers `CheckpointManager`, `captureSwitchBase` and `diffSinceSwitch`,
 *   `packages/engine/test/snapshot-capture.test.ts`,
 *   `packages/engine/test/snapshot-security.integration.test.ts`
 */
export async function captureWorktreeTree(
  git: HardenedGit,
  limits: SnapshotLimits = DEFAULT_SNAPSHOT_LIMITS,
  scope: 'all' | 'tracked' = 'all',
): Promise<WorktreeTree> {
  const skipped: SkippedPath[] = [];
  const seeded = await git.seedFromRealIndex();
  const oidOf = async (rev: string): Promise<string | null> =>
    firstOid((await git.run(['rev-parse', '--verify', '-q', rev])).stdout);
  const [headOid, seededList] = await allSettledOrThrow([
    oidOf('HEAD^{commit}'),
    seeded ? git.run(['ls-files', '--stage', '-z']) : Promise.resolve(null),
  ]);
  // Never touches the index, so it can run alongside everything below.
  const headTree =
    scope === 'tracked' && headOid
      ? oidOf(`${headOid}^{tree}`).catch(() => null)
      : Promise.resolve(null);
  let listed = seededList;
  if (listed?.exitCode !== 0) {
    // No index yet, or a copy Git cannot read.
    await git.must(headOid ? ['read-tree', headOid] : ['read-tree', '--empty']);
    listed = await git.must(['ls-files', '--stage', '-z']);
  }
  const entries = parseIndexEntries(listed.stdout);
  const indexTreeOid =
    entries.unmerged || scope === 'tracked'
      ? null
      : firstOid((await git.run(['write-tree', '--missing-ok'])).stdout);

  await stageTracked(git, entries, skipped);
  await storeFilteredBytes(git, entries, limits, skipped);
  const alreadySkipped = new Set(skipped.map((s) => s.path));
  // The runner rejects on a timeout or an oversized listing. The tracked files are still worth
  // keeping then; only what else exists is unknown.
  const untracked =
    scope === 'all'
      ? await git.run(['ls-files', '--others', '--exclude-standard', '-z']).catch(() => null)
      : null;
  let ignored: string[] | null = null;
  if (untracked?.exitCode === 0) {
    const others = splitNul(untracked.stdout).filter(
      (p) => !alreadySkipped.has(p) && !LEGACY_STORE.test(p),
    );
    await addPaths(git, selectUntracked(git.ctx.fsTop, others, limits, skipped), skipped);
    ignored = await listIgnored(git).catch(() => null);
  }

  const treeOid = firstOid((await git.must(['write-tree', '--missing-ok'])).stdout);
  if (!treeOid) throw new SnapshotGitError('write-tree');
  const headTreeOid = await headTree;
  return { treeOid, indexTreeOid, headOid, headTreeOid, skipped: boundSkipped(skipped), ignored };
}

const IDENTITY = {
  GIT_AUTHOR_NAME: 'Usagii',
  GIT_AUTHOR_EMAIL: 'checkpoints@usagii.invalid',
  GIT_COMMITTER_NAME: 'Usagii',
  GIT_COMMITTER_EMAIL: 'checkpoints@usagii.invalid',
} as const;

/** Commit wrapping `treeOid`, chained on `parent`; reachable only once a ref names it. */
export async function commitTree(
  git: HardenedGit,
  treeOid: string,
  parent: string | null,
  message: string,
): Promise<string> {
  const args = ['commit-tree', treeOid, ...(parent ? ['-p', parent] : []), '-m', message];
  const oid = firstOid((await git.must(args, { env: IDENTITY })).stdout);
  if (!oid) throw new SnapshotGitError('commit-tree');
  return oid;
}
