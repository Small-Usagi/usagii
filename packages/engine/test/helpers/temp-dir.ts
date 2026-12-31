import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface TempDirOptions {
  /** Base directory for `mkdtempSync`. Defaults to `os.tmpdir()`. */
  readonly baseDir?: string;
  /**
   * Canonicalize the returned path via `realpathSync` (`true`) or `realpathSync.native` (`'native'`).
   * Useful on macOS (`/var` -> `/private/var`) and Windows (8.3 short paths) when passing dirs to git.
   */
  readonly realpath?: boolean | 'native';
}

export interface TempDirTracker {
  /** Tracked directory paths awaiting cleanup. */
  readonly dirs: string[];
  /** Create a new temporary directory, register it for cleanup, and return its path. */
  readonly make: (prefix: string, options?: TempDirOptions) => string;
  /** Register an externally created directory for cleanup and return it. */
  readonly track: (dir: string) => string;
  /** Recursively remove all tracked directories (LIFO) and clear the tracker. */
  readonly cleanup: () => void;
}

/** Create a temporary directory with optional realpath canonicalization. */
export function makeTempDir(prefix: string, options: TempDirOptions = {}): string {
  const raw = mkdtempSync(join(options.baseDir ?? tmpdir(), prefix));
  if (options.realpath === 'native') return realpathSync.native(raw);
  if (options.realpath) return realpathSync(raw);
  return raw;
}

/**
 * Removes a directory, waiting up to two seconds for Windows to let go of files another thread or process just closed.
 * Bun ignores `rmSync`'s own `maxRetries`.
 */
function removeDir(dir: string): void {
  const giveUpAt = Date.now() + 2000;
  for (;;) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      if (!['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(code) || Date.now() >= giveUpAt) throw error;
      Bun.sleepSync(50);
    }
  }
}

/** Recursively remove a list of tracked directories (LIFO) and empty the array. */
export function cleanupTempDirs(dirs: string[]): void {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir && existsSync(dir)) removeDir(dir);
  }
}

/** Create a per-suite tracker for temporary directories with a single `cleanup()` call for `afterEach`. */
export function createTempDirTracker(defaultOptions: TempDirOptions = {}): TempDirTracker {
  const dirs: string[] = [];
  const make = (prefix: string, options?: TempDirOptions): string => {
    const dir = makeTempDir(prefix, options ? { ...defaultOptions, ...options } : defaultOptions);
    dirs.push(dir);
    return dir;
  };
  const track = (dir: string): string => {
    dirs.push(dir);
    return dir;
  };
  const cleanup = (): void => {
    cleanupTempDirs(dirs);
  };
  return { dirs, make, track, cleanup };
}
