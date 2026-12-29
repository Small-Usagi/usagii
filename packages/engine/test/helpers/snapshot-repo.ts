import type { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  asAsyncCheckpointStore,
  type CheckpointStore,
  createCheckpointStore,
} from '../../src/db/checkpoint-store';
import { CheckpointManager, type CheckpointManagerOptions } from '../../src/git/checkpoint-manager';
import type { GitRoute } from '../../src/git/which-git';
import { memoryDb } from './db';
import { type MakeRepoOptions, makeRepo, runGit } from './git-repo';
import { isolatedNativeGitExec } from './isolated-git';
import { createTempDirTracker } from './temp-dir';

export const THREAD = '11111111-1111-4111-8111-111111111111';
export const T1 = '22222222-2222-4222-8222-222222222221';
export const T2 = '22222222-2222-4222-8222-222222222222';
export const T3 = '22222222-2222-4222-8222-222222222223';

/** Runs the host's own Git; production resolves `git.exe` or `wsl.exe -d` routes. */
export const nativeRoute = (root: string): GitRoute => ({
  env: 'windows',
  command: ['git', '-C', root],
});

export const temps = createTempDirTracker({ realpath: 'native' });

export function repoWith(
  files: Record<string, string>,
  options: Omit<MakeRepoOptions, 'files'> = {},
): string {
  return makeRepo({ prefix: 'usagii-snap-', branch: 'main', tracker: temps, files, ...options });
}

/** A store and a manager over real Git, with every log line kept. */
export function checkpoints(options: Partial<CheckpointManagerOptions> = {}): {
  readonly db: Database;
  readonly store: CheckpointStore;
  readonly manager: CheckpointManager;
  readonly logs: string[];
} {
  const db = memoryDb({ foreignKeys: true });
  let tick = 1_000;
  const store = createCheckpointStore(db, () => ++tick);
  const logs: string[] = [];
  const manager = new CheckpointManager({
    store: asAsyncCheckpointStore(store),
    execGit: isolatedNativeGitExec,
    resolveRoute: nativeRoute,
    log: (line) => {
      logs.push(line);
    },
    ...options,
  });
  return { db, store, manager, logs };
}

/** Bytes of the repository's real index. */
export const indexBytes = (repo: string): Buffer => readFileSync(join(repo, '.git', 'index'));
export const text = (repo: string, path: string): string => readFileSync(join(repo, path), 'utf8');
export const git = runGit;
