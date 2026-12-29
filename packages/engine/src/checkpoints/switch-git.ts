import type { GitExecFn } from '../git/service';
import { gitRouteFor } from '../git/which-git';
import { type HardenedGit, resolveGitContext, withHardenedGit } from './hardened-git';
import { captureWorktreeTree, commitTree, DEFAULT_SNAPSHOT_LIMITS } from './snapshot-capture';

/** Budget for each Git command of a switch: the user waits for it, and there is a fallback. */
const SWITCH_GIT_TIMEOUT_MS = 5_000;
/** Text diff that starts no program: not the repository's own, and not one inside a submodule. */
const DIFF = [
  'diff',
  '-U3',
  '--no-color',
  '--no-ext-diff',
  '--no-textconv',
  '--ignore-submodules=dirty',
] as const;

export interface SwitchGitInput {
  readonly worktreeRoot?: string;
  readonly distro?: string;
  readonly gitExec: GitExecFn;
}

export interface SwitchDiff {
  readonly text: string;
  /** The text ends early, at `maxBytes`. */
  readonly truncated: boolean;
}

/**
 * @primitive withSwitchGit (`packages/engine/src/checkpoints/switch-git.ts`)
 * @invariants
 * - Everything an agent switch reads from Git goes through {@link withHardenedGit}: a private copy
 *   of the index, and none of the repository's filters, hooks, monitors or diff programs.
 * - `null` outside a checkout and on any failure or timeout; the caller then hands over without it.
 * @consumers `captureSwitchBase`, `diffSinceSwitch`, `diffFromHead`,
 *   `packages/engine/test/switch-git.integration.test.ts`
 */
async function withSwitchGit<T>(
  input: SwitchGitInput,
  fn: (git: HardenedGit) => Promise<T | null>,
): Promise<T | null> {
  if (!input.worktreeRoot) return null;
  const execGit: GitExecFn = (argv, options) =>
    input.gitExec(argv, { ...options, timeoutMs: SWITCH_GIT_TIMEOUT_MS });
  try {
    const ctx = await resolveGitContext(execGit, gitRouteFor(input.worktreeRoot, input.distro));
    return ctx ? await withHardenedGit({ execGit, ctx }, fn) : null;
  } catch {
    return null;
  }
}

/**
 * The state later changes are measured from: `HEAD` when no tracked file differs from it, else a
 * commit of the tracked files as they are. No ref, stash, index or file is written, so Git may
 * delete that commit after its usual two weeks; warm sessions end long before.
 */
export function captureSwitchBase(input: SwitchGitInput): Promise<string | null> {
  return withSwitchGit(input, async (git) => {
    const { treeOid, headOid } = await captureWorktreeTree(git, DEFAULT_SNAPSHOT_LIMITS, 'tracked');
    if (headOid) {
      const head = await git.must(['rev-parse', '--verify', '-q', `${headOid}^{tree}`]);
      if (head.stdout.trim() === treeOid) return headOid;
    }
    return commitTree(git, treeOid, headOid, 'usagii agent switch');
  });
}

/**
 * Changes to tracked files, committed or not, since `base` from {@link captureSwitchBase}, and the
 * names of the untracked files. Both sides hold the bytes on disk, so a filter shows no change.
 */
export function diffSinceSwitch(
  input: SwitchGitInput & { readonly base: string; readonly maxBytes: number },
): Promise<(SwitchDiff & { readonly untracked: readonly string[] }) | null> {
  return withSwitchGit(input, async (git) => {
    const now = await captureWorktreeTree(git, DEFAULT_SNAPSHOT_LIMITS, 'tracked');
    const diff = await git.must([...DIFF, input.base, now.treeOid, '--'], {
      truncateAtBytes: input.maxBytes,
    });
    const others = await git
      .run(['ls-files', '--others', '--exclude-standard', '-z'])
      .catch(() => null);
    // Tracked files the capture left out are not in its index, so Git lists them here too.
    const skipped = new Set(now.skipped.map((s) => s.path));
    const untracked =
      others?.exitCode === 0
        ? others.stdout.split('\0').filter((name) => name && !skipped.has(name))
        : [];
    return { text: diff.stdout, truncated: diff.truncated === true, untracked };
  });
}

/** Uncommitted changes to tracked files. */
export function diffFromHead(
  input: SwitchGitInput & { readonly maxBytes: number },
): Promise<SwitchDiff | null> {
  return withSwitchGit(input, async (git) => {
    if (!(await git.seedFromRealIndex())) await git.must(['read-tree', 'HEAD']);
    const diff = await git.must([...DIFF, 'HEAD', '--'], { truncateAtBytes: input.maxBytes });
    return { text: diff.stdout, truncated: diff.truncated === true };
  });
}
