import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runIsolatedGit } from './isolated-git';
import { makeTempDir, type TempDirOptions, type TempDirTracker } from './temp-dir';

export interface InitGitRepoOptions {
  /** Initial branch name (e.g. `'main'`). When omitted, uses git's default branch. */
  readonly branch?: string;
  /** Files to write relative to the repository root before committing. */
  readonly files?: Readonly<Record<string, string>>;
  /** Commit message for the initial commit. Defaults to `'init'`. */
  readonly commitMessage?: string;
  /**
   * Whether to stage and create an initial commit.
   * Defaults to `true` when `files` has at least one entry, `false` otherwise.
   */
  readonly commit?: boolean;
  /** Git `user.email` config value. Defaults to `'test@example.invalid'`. */
  readonly userEmail?: string;
  /** Git `user.name` config value. Defaults to `'test'`. */
  readonly userName?: string;
  /** Whether to set `core.autocrlf false`. Defaults to `true`. */
  readonly disableAutocrlf?: boolean;
}

export interface MakeRepoOptions extends InitGitRepoOptions {
  /** Temp directory prefix. Defaults to `'usagii-repo-'`. */
  readonly prefix?: string;
  /** Realpath canonicalization mode for the temp dir. Defaults to `'native'`. */
  readonly realpath?: TempDirOptions['realpath'];
  /** Optional tracker to register the created repo directory for cleanup. */
  readonly tracker?: TempDirTracker;
  /** Optional raw array to push the created repo directory into for cleanup. */
  readonly trackIn?: string[];
}

/** Runs `git -C <cwd> ...args` isolated from any inherited developer checkout env vars. */
export const runGit = runIsolatedGit;

/** Initializes a git repository in an existing directory with standard test user config and optional initial files/commit. */
export function initGitRepo(repoDir: string, options: InitGitRepoOptions = {}): string {
  const initArgs = options.branch ? ['init', '-q', '-b', options.branch] : ['init', '-q'];
  runGit(repoDir, ...initArgs);
  runGit(repoDir, 'config', 'user.email', options.userEmail ?? 'test@example.invalid');
  runGit(repoDir, 'config', 'user.name', options.userName ?? 'test');
  if (options.disableAutocrlf !== false) {
    runGit(repoDir, 'config', 'core.autocrlf', 'false');
  }

  const entries = options.files ? Object.entries(options.files) : [];
  for (const [relPath, content] of entries) {
    const fullPath = join(repoDir, relPath);
    mkdirSync(dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, content);
  }

  const shouldCommit = options.commit ?? entries.length > 0;
  if (shouldCommit) {
    runGit(repoDir, 'add', '.');
    runGit(repoDir, 'commit', '--no-gpg-sign', '-qm', options.commitMessage ?? 'init');
  }

  return repoDir;
}

/** Creates a temporary directory and initializes a git repository inside it. */
export function makeRepo(options: MakeRepoOptions = {}): string {
  const prefix = options.prefix ?? 'usagii-repo-';
  const realpath = options.realpath ?? 'native';
  const repoDir = options.tracker
    ? options.tracker.make(prefix, { realpath })
    : makeTempDir(prefix, { realpath });
  if (options.trackIn) {
    options.trackIn.push(repoDir);
  }
  return initGitRepo(repoDir, options);
}
