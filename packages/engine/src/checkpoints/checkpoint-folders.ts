import { statSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalWorktreeKey } from '../git/worktree-key';

/** Current checkpoint root first (all writes), then the pre-rename root (read-only fallback). */
const CHECKPOINT_DIR_SEGMENTS = ['.usagii', '.uraura'] as const;

/** One path segment for an id, whatever characters it has. */
export function sanitizeSegment(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 128) || 'default';
  if (cleaned === raw && raw !== '.' && raw !== '..') return cleaned;
  // Lossy sanitising (`a/b` vs `a_b`) must not collide: suffix a short hash of the original.
  const hash = new Bun.CryptoHasher('sha256').update(raw).digest('hex').slice(0, 8);
  return `${cleaned.slice(0, 119)}-${hash}`;
}

/**
 * Error codes that leave a path's state unknown (the location is there but could not be read), so a
 * rewind attempt there may still be open. Any other failure (missing path, missing parent, a drive
 * or share that is not reachable) counts as absent, as `existsSync` does.
 */
const UNKNOWN_STAT_CODES: ReadonlySet<string> = new Set([
  'EACCES',
  'EPERM',
  'EIO',
  'ELOOP',
  'EMFILE',
  'ENFILE',
  'EBUSY',
]);

/**
 * True when `path` exists or cannot be checked. `existsSync` reports false for a path it may not
 * read, so an unreadable attempt would look absent; here a permission or I/O failure is not.
 */
export function pathPresentOrUnknown(
  path: string,
  stat: (path: string) => unknown = statSync,
): boolean {
  try {
    stat(path);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    return code !== undefined && UNKNOWN_STAT_CODES.has(code);
  }
}

export interface CheckpointFolderOptions {
  /** One fixed folder for every worktree. */
  readonly storageDir?: string;
  /** Holds a folder per worktree. */
  readonly storageRoot?: string;
}

/**
 * @primitive CheckpointFolders
 * @invariants
 * - Files are written under `storageRoot` (app data), so nothing is created in the user's own folder.
 * - Without it they go to `<worktreeRoot>/.usagii/checkpoints`, or to the one `storageDir`.
 * - Reading falls back to `.usagii/checkpoints` and the pre-rename `.uraura/checkpoints` in the worktree, so turns
 *   recorded there can still be rewound. An explicit `storageDir` has no fallback.
 * @consumers `TurnCheckpointStore`, `packages/engine/test/turn-checkpoint-store.test.ts`
 */
export class CheckpointFolders {
  constructor(private readonly options: CheckpointFolderOptions) {}

  write(worktreeRoot: string): string {
    const { storageDir, storageRoot } = this.options;
    if (storageDir) return storageDir;
    if (!storageRoot) return join(worktreeRoot, CHECKPOINT_DIR_SEGMENTS[0], 'checkpoints');
    const key = new Bun.CryptoHasher('sha256')
      .update(canonicalWorktreeKey(worktreeRoot))
      .digest('hex');
    return join(storageRoot, key.slice(0, 32));
  }

  /** In priority order. */
  read(worktreeRoot: string): readonly string[] {
    const { storageDir, storageRoot } = this.options;
    if (storageDir) return [storageDir];
    const inWorktree = CHECKPOINT_DIR_SEGMENTS.map((dir) => join(worktreeRoot, dir, 'checkpoints'));
    return storageRoot ? [this.write(worktreeRoot), ...inWorktree] : inWorktree;
  }

  /** Where rewind progress may be: the write location, and `.usagii` for one begun before `storageRoot`. */
  attempts(worktreeRoot: string): readonly string[] {
    const base = this.write(worktreeRoot);
    if (this.options.storageDir || !this.options.storageRoot) return [base];
    return [base, join(worktreeRoot, CHECKPOINT_DIR_SEGMENTS[0], 'checkpoints')];
  }

  /** The progress file of a thread's rewind: where one is open, else where a new one goes. */
  attempt(worktreeRoot: string, threadId: string, extension = '.json'): string {
    const name = sanitizeSegment(threadId);
    const open = this.attempts(worktreeRoot).find((dir) =>
      pathPresentOrUnknown(join(dir, 'rewinds', `${name}.json`)),
    );
    return join(open ?? this.write(worktreeRoot), 'rewinds', `${name}${extension}`);
  }
}
