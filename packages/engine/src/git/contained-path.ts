import { randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve, win32 } from 'node:path';
import { classifyPath } from '../wsl/paths';
import { canonicalWorktreeKey } from './worktree-key';

/**
 * Exact-path containment check for Git-reported relative paths: unlike `resolveContainedPath`,
 * never trims trailing whitespace so POSIX/WSL filenames like `notes.txt ` are preserved verbatim.
 * Rejects control characters, NTFS ADS, traversal, symlink escapes, and paths that native Windows
 * NTFS cannot represent faithfully (trailing space or dot in a segment).
 */
export function resolveExactContainedPath(
  worktreeRoot: string,
  relPath: string,
  options: { readonly forWrite: boolean; readonly noFollowFinal?: boolean },
): string {
  if (!relPath || relPath.includes('\0')) {
    throw new Error('invalid_path');
  }
  if (relPath.startsWith('/') || relPath.startsWith('\\') || /^[A-Za-z]:/.test(relPath)) {
    throw new Error('invalid_path');
  }
  const rootClass = classifyPath(worktreeRoot);
  if (rootClass.kind === 'unc') throw new Error('invalid_path');
  if (rootClass.kind !== 'posix' && relPath.includes('\\')) {
    // Git paths are `/`-separated; a literal `\` is a filename character that Windows (native or
    // through the WSL UNC share) would read as a separator, aliasing another path.
    throw new Error('unrepresentable_path');
  }
  // POSIX roots split on `/` only, preserving a literal `\` inside a filename.
  const segments = relPath.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..' || s.includes(':'))) {
    throw new Error('invalid_path');
  }
  if (rootClass.kind === 'windows' && segments.some((s) => /[. ]$/.test(s))) {
    // Native Windows NTFS strips trailing spaces/dots; refuse rather than aliasing another file.
    throw new Error('unrepresentable_path');
  }
  const isWinStyle = rootClass.kind === 'windows' || rootClass.kind === 'wsl';
  const rootReal = realpathSync.native(worktreeRoot);
  const lexicalTarget = resolve(rootReal, ...segments);
  const isInside = (candidate: string): boolean => {
    const rel = isWinStyle ? win32.relative(rootReal, candidate) : relative(rootReal, candidate);
    if (rel === '') return true;
    if (isWinStyle ? win32.isAbsolute(rel) : isAbsolute(rel)) return false;
    return rel !== '..' && !rel.startsWith('..\\') && !rel.startsWith('../');
  };
  if (!isInside(lexicalTarget)) throw new Error('invalid_path');

  let targetReal: string;
  if (options.forWrite) {
    const missing: string[] = [];
    let cursor = lexicalTarget;
    while (lstatSync(cursor, { throwIfNoEntry: false }) === undefined) {
      const parent = dirname(cursor);
      if (parent === cursor) throw new Error('invalid_path');
      // Host basename: on POSIX a literal `\` (even a leading one) is part of the name.
      missing.unshift(basename(cursor));
      cursor = parent;
    }
    if (missing.length === 0) {
      // Never write through a symlink at the final entry: a restore would land on whatever file
      // it points to (even one inside the worktree) while reporting the captured path restored.
      const entry = resolve(realpathSync.native(dirname(lexicalTarget)), basename(lexicalTarget));
      if (lstatSync(entry).isSymbolicLink()) throw new Error('symlink_entry');
      targetReal = entry;
    } else {
      targetReal = resolve(realpathSync.native(cursor), ...missing);
    }
  } else if (options.noFollowFinal) {
    // Resolve the parent chain (catches symlinked ancestor directories escaping the root) without
    // following a symlink at the final entry, so the caller can inspect the entry itself via lstat.
    const parentReal = realpathSync.native(dirname(lexicalTarget));
    if (!isInside(parentReal)) throw new Error('invalid_path');
    targetReal = resolve(parentReal, basename(lexicalTarget));
  } else {
    targetReal = realpathSync.native(lexicalTarget);
  }
  if (!isInside(targetReal)) throw new Error('invalid_path');
  return targetReal;
}

/** Removes empty directories from `startDir` upward, stopping strictly inside `rootDir`. */
export function pruneEmptyParents(startDir: string, rootDir: string): void {
  const rootKey = canonicalWorktreeKey(rootDir);
  let cursor = startDir;
  while (cursor && canonicalWorktreeKey(cursor) !== rootKey) {
    try {
      rmdirSync(cursor);
    } catch {
      break;
    }
    const parent = dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
}

export function safeRealpath(target: string): string {
  try {
    return realpathSync.native(target);
  } catch {
    return target;
  }
}

export function safeRealpathOrAncestor(target: string): string {
  try {
    return realpathSync.native(target);
  } catch {
    const missing: string[] = [];
    let cursor = target;
    while (!existsSync(cursor)) {
      const parent = dirname(cursor);
      if (parent === cursor) return target;
      missing.unshift(basename(cursor));
      cursor = parent;
    }
    try {
      const base = realpathSync.native(cursor);
      return missing.length === 0 ? base : resolve(base, ...missing);
    } catch {
      return target;
    }
  }
}

export function writeFileAtomic(target: string, data: string | Uint8Array): void {
  const dir = dirname(target);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const tmp = `${target}.usagii-${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmp, data);
  try {
    // `renameSync` over an existing file is atomic on POSIX and replaces on Windows (NTFS).
    renameSync(tmp, target);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}
