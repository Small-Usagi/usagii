import { readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { toWslUnc } from '../wsl/paths';

/** A WSL worktree's Linux root as this host can read it (`\\wsl.localhost\…` on Windows). */
export function hostReadableRoot(root: string, distro?: string): string {
  return process.platform === 'win32' && distro && root.startsWith('/')
    ? toWslUnc(distro, root)
    : root;
}

/**
 * Reads a UTF-8 file inside `root`, or `null` when it is missing, not a file, over `maxBytes`, or
 * resolves (also through a symlink) outside the worktree.
 */
export async function readWorktreeFile(
  root: string,
  relPath: string,
  maxBytes = 512 * 1024,
): Promise<string | null> {
  try {
    const [realRoot, realFile] = await Promise.all([
      realpath(root),
      realpath(resolve(root, relPath)),
    ]);
    const rel = relative(realRoot, realFile);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null;
    const info = await stat(realFile);
    if (!info.isFile() || info.size > maxBytes) return null;
    return await readFile(realFile, 'utf8');
  } catch {
    return null;
  }
}
