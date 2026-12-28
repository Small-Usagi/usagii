import { realpathSync } from 'node:fs';

/**
 * Compares two worktree paths. WSL paths are Linux coordinates (`\` is a filename character and
 * case matters, so only trailing `/` are dropped). Native Windows paths fold separators and case,
 * and fall back to `realpathSync.native` so 8.3 short paths (`RUNNER~1`) and symlinks match Git's
 * canonical long paths.
 */
export function sameWorktreePath(a: string, b: string, wsl: boolean): boolean {
  const norm = (p: string) =>
    wsl ? p.replace(/\/+$/, '') : p.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
  if (norm(a) === norm(b)) return true;
  if (wsl) return false;
  try {
    return norm(realpathSync.native(a)) === norm(realpathSync.native(b));
  } catch {
    return false;
  }
}
