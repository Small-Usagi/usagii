import { realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import type { MutationKind } from '../../acp/worktree-broker';

/**
 * A path as the file system spells it, so two spellings match exactly when they are one file: only the file system knows
 * whether `A.txt` is `a.txt`, and on Windows each folder can differ. What isn't there yet keeps its spelling.
 */
function realName(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(realName(parent), basename(path));
  }
}

/** Names one command or one file, however its path is written. */
export function callKey(
  kind: MutationKind | 'fs.read',
  worktreeRoot: string,
  subject: string,
): string {
  return `${kind}:${kind === 'terminal.exec' ? subject : realName(resolve(worktreeRoot, subject))}`;
}
