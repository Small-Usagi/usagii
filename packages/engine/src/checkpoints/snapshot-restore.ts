import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmdirSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { pruneEmptyParents, resolveExactContainedPath } from '../git/contained-path';
import type { HardenedGit } from './hardened-git';
import { symlinkStaysInside } from './snapshot-capture';

/** One difference between the files now and the snapshot, as `git diff-tree --raw` reports it. */
export interface TreeChange {
  readonly path: string;
  /** `write`: the snapshot has this file (new, changed or another type). `delete`: it does not. */
  readonly action: 'write' | 'delete';
  readonly mode: '100644' | '100755' | '120000';
  readonly oid: string;
  /** The file is not in the tree of the files as they are now. */
  readonly absentNow: boolean;
}

export interface RestorePlan {
  readonly writes: readonly TreeChange[];
  readonly deletes: readonly TreeChange[];
  /** Differences left alone on purpose, by path, with the reason. */
  readonly preserved: Readonly<Record<string, string>>;
  /** Set when the restore must not start. */
  readonly conflict: string | null;
}

export interface RestoreEvidence {
  /** True when the snapshot knows, or cannot rule out, that this path existed when it was taken. */
  readonly mayHaveExisted: (path: string) => boolean;
  /** Paths that exist now and are missing from the tree of the files as they are now. */
  readonly skippedNow: (path: string) => boolean;
}

const REGULAR_MODES = new Set(['100644', '100755', '120000']);
const isMissing = (err: unknown): boolean => {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
};

/** Where `rel` belongs inside `root`: parents resolved (or still missing), its own link not followed. */
function entryPath(root: string, rel: string): string {
  try {
    return resolveExactContainedPath(root, rel, { forWrite: false, noFollowFinal: true });
  } catch (err) {
    if (!isMissing(err)) throw err;
    return resolveExactContainedPath(root, rel, { forWrite: true });
  }
}

/** Parses `git diff-tree -r --raw -z` output. Submodule entries come back separately. */
export function parseRawDiff(stdout: string): {
  readonly changes: readonly TreeChange[];
  readonly submodules: readonly string[];
} {
  const changes: TreeChange[] = [];
  const submodules: string[] = [];
  const fields = stdout.split('\0');
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [oldMode = '', newMode = '', , newOid = '', status = ''] = (fields[i] as string)
      .replace(/^:/, '')
      .split(' ');
    const path = fields[i + 1] as string;
    if (oldMode === '160000' || newMode === '160000') {
      submodules.push(path);
      continue;
    }
    const remove = status === 'D';
    const mode = remove ? oldMode : newMode;
    if (!REGULAR_MODES.has(mode)) continue;
    changes.push({
      path,
      action: remove ? 'delete' : 'write',
      mode: mode as TreeChange['mode'],
      oid: newOid,
      absentNow: status === 'A',
    });
  }
  return { changes, submodules };
}

/** A path the snapshot may name but a restore must never touch. */
function insideGitDir(path: string): boolean {
  // NTFS and HFS+ spellings of `.git` that a check for the plain name would miss.
  return path
    .split('/')
    .some((s) =>
      /^(?:\.git|git~\d+)[. ]*$/i.test(s.replace(/[\u200c-\u200f\u202a-\u202e\ufeff]/g, '')),
    );
}

/** True when `dir` holds anything the plan does not remove. */
function holdsOtherEntries(dir: string, rel: string, deletes: ReadonlySet<string>): boolean {
  return readdirSync(dir, { withFileTypes: true }).some((entry) => {
    const child = `${rel}/${entry.name}`;
    if (!entry.isDirectory()) return !deletes.has(child);
    // An empty folder may be a submodule or something the user made: not ours to remove.
    const abs = join(dir, entry.name);
    return readdirSync(abs).length === 0 || holdsOtherEntries(abs, child, deletes);
  });
}

/**
 * Why `change` cannot be written: a file stands where a folder is needed, or a folder with other
 * content stands where the file is needed. `null` when the way is free after the deletions.
 */
function obstacle(root: string, change: TreeChange, deletes: ReadonlySet<string>): string | null {
  const segments = change.path.split('/');
  for (let i = 1; i < segments.length; i += 1) {
    const ancestor = segments.slice(0, i).join('/');
    let st: ReturnType<typeof lstatSync>;
    try {
      const abs = resolveExactContainedPath(root, ancestor, {
        forWrite: false,
        noFollowFinal: true,
      });
      st = lstatSync(abs);
    } catch (err) {
      if (isMissing(err)) return null;
      return 'invalid_path';
    }
    if (st?.isSymbolicLink() && !deletes.has(ancestor)) return 'invalid_path';
    if (st && !st.isDirectory() && !st.isSymbolicLink() && !deletes.has(ancestor)) {
      return 'untracked_conflict';
    }
    if (st && !st.isDirectory()) return null;
  }
  try {
    const abs = resolveExactContainedPath(root, change.path, {
      forWrite: false,
      noFollowFinal: true,
    });
    if (lstatSync(abs).isDirectory() && holdsOtherEntries(abs, change.path, deletes)) {
      return 'untracked_conflict';
    }
    return null;
  } catch (err) {
    return isMissing(err) ? null : 'invalid_path';
  }
}

/**
 * @primitive planRestore / applyRestore (`packages/engine/src/checkpoints/snapshot-restore.ts`)
 * @invariants
 * - The plan is the difference between the tree of the files as they are now and the snapshot's
 *   tree, so a file that did not change is never rewritten and the real index is never read or
 *   written.
 * - A file is deleted only when the snapshot proves it did not exist then. A path it skipped, or
 *   saw ignored, stays (`preserved`). So does a file that exists now but could not be captured,
 *   because an undo could not bring it back.
 * - Every path is resolved again inside the worktree right before it is touched, never through a
 *   link, and never inside `.git`. Links that would leave the worktree are not created.
 * - Deletions run before writes, so a rename that only changes case survives. Files are written
 *   beside their target and renamed over it, with the executable bit of the snapshot. In WSL,
 *   where that bit cannot be set through the share, Git writes the planned files itself.
 * - `planRestore` changes nothing; a returned `conflict` means nothing may be applied.
 * @consumers `CheckpointManager`, `packages/engine/test/snapshot-restore.integration.test.ts`
 */
export async function planRestore(
  git: HardenedGit,
  currentTree: string,
  targetTree: string,
  evidence: RestoreEvidence,
): Promise<RestorePlan> {
  const raw = await git.must([
    'diff-tree',
    '--no-renames',
    '-r',
    '--raw',
    '-z',
    currentTree,
    targetTree,
  ]);
  const { changes, submodules } = parseRawDiff(raw.stdout);
  const preserved: Record<string, string> = Object.create(null);
  for (const path of submodules) preserved[path] = 'submodule';
  const root = git.ctx.fsTop;
  const writes: TreeChange[] = [];
  const deletes: TreeChange[] = [];
  for (const change of changes) {
    if (insideGitDir(change.path)) preserved[change.path] = 'git_directory';
    else if (change.action === 'delete') {
      if (evidence.mayHaveExisted(change.path)) preserved[change.path] = 'not_in_snapshot';
      else deletes.push(change);
    } else if (evidence.skippedNow(change.path)) preserved[change.path] = 'not_captured_now';
    else writes.push(change);
  }
  return { writes, deletes, preserved, conflict: firstObstacle(root, writes, deletes) };
}

/** Puts `staged` at `target` in one step, keeping its mode; links are created, never followed. */
function placeFile(staged: string, target: string): void {
  mkdirSync(dirname(target), { recursive: true });
  const temp = `${target}.usagii-${randomUUID().slice(0, 8)}.tmp`;
  try {
    const st = lstatSync(staged);
    if (st.isSymbolicLink()) symlinkSync(readlinkSync(staged), temp);
    else {
      copyFileSync(staged, temp);
      chmodSync(temp, st.mode & 0o777);
    }
    renameSync(temp, target);
  } catch (err) {
    rmSync(temp, { force: true });
    throw err;
  }
}

export interface AppliedRestore {
  readonly restored: readonly string[];
  readonly removed: readonly string[];
  /** Links that would leave the worktree, by path. */
  readonly refused: Readonly<Record<string, string>>;
  /** Something moved into the way since the plan was made: nothing was changed. */
  readonly conflict: string | null;
}

/** The first reason `writes` cannot be applied, `null` when the way is free. */
function firstObstacle(
  root: string,
  writes: readonly TreeChange[],
  deletes: readonly TreeChange[],
): string | null {
  const deleted = new Set(deletes.map((d) => d.path));
  for (const change of writes) {
    const reason = obstacle(root, change, deleted);
    if (reason) return reason;
  }
  return null;
}

/** Applies a {@link planRestore} plan without a `conflict`. A throw means an unknown outcome. */
export async function applyRestore(
  git: HardenedGit,
  targetTree: string,
  plan: RestorePlan,
): Promise<AppliedRestore> {
  const root = git.ctx.fsTop;
  const inWsl = git.ctx.route.env === 'wsl';
  const refused: Record<string, string> = Object.create(null);
  const removed: string[] = [];
  const restored: string[] = [];

  // Everything Git must do first happens before the first file changes.
  let writes = [...plan.writes];
  const stageDir = git.tempPath('files');
  const stagedPath = (path: string): string => join(stageDir.fs, ...path.split('/'));
  if (writes.length > 0) {
    await git.must(['read-tree', targetTree]);
    if (!inWsl) {
      mkdirSync(stageDir.fs, { recursive: true, mode: 0o700 });
      await checkoutIndex(git, targetTree, writes, [
        `--prefix=${stageDir.git.replaceAll('\\', '/')}/`,
      ]);
    }
    for (const link of writes.filter((w) => w.mode === '120000')) {
      let target: string;
      if (inWsl) target = (await git.must(['cat-file', 'blob', link.oid])).stdout;
      // Without link support Git writes a plain file holding the target: nothing can escape.
      else if (!lstatSync(stagedPath(link.path)).isSymbolicLink()) continue;
      else target = readlinkSync(stagedPath(link.path));
      if (!symlinkStaysInside(root, entryPath(root, link.path), target)) {
        refused[link.path] = 'symlink_escape';
      }
    }
    writes = writes.filter((w) => !(w.path in refused));
  }

  // Checked again: the caller recorded its progress since the plan was made.
  const conflict = firstObstacle(root, writes, plan.deletes);
  if (conflict) return { restored, removed, refused, conflict };

  for (const { path } of plan.deletes) {
    let abs: string;
    try {
      abs = resolveExactContainedPath(root, path, { forWrite: false, noFollowFinal: true });
      if (lstatSync(abs).isDirectory()) continue;
    } catch (err) {
      if (isMissing(err)) continue;
      throw err;
    }
    rmSync(abs, { force: true });
    removed.push(path);
    pruneEmptyParents(dirname(abs), root);
  }
  for (const { path } of writes) {
    const abs = entryPath(root, path);
    // Only an empty folder can be left here: anything else was a conflict in the plan.
    if (lstatSync(abs, { throwIfNoEntry: false })?.isDirectory()) rmdirSync(abs);
    if (!inWsl) placeFile(stagedPath(path), abs);
    restored.push(path);
  }
  if (inWsl && writes.length > 0) await checkoutIndex(git, targetTree, writes, ['--force']);
  return { restored, removed, refused, conflict: null };
}

/** Writes `files` of the loaded index with the snapshot's own attributes (line endings). */
async function checkoutIndex(
  git: HardenedGit,
  tree: string,
  files: readonly TreeChange[],
  flags: readonly string[],
): Promise<void> {
  await git.must(['checkout-index', ...flags, '-z', '--stdin'], {
    stdin: files.map((f) => `${f.path}\0`).join(''),
    env: { GIT_ATTR_SOURCE: tree },
  });
}
