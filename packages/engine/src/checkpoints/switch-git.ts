import type { GitExecFn } from '../git/service';
import { gitArgvFor, gitRouteFor } from '../git/which-git';
import {
  allSettledOrThrow,
  type HardenedGit,
  listGitConfig,
  resolveGitContext,
  withHardenedGit,
} from './hardened-git';
import {
  captureWorktreeTree,
  commitTree,
  DEFAULT_SNAPSHOT_LIMITS,
  type WorktreeTree,
} from './snapshot-capture';

/** Budget for each Git command of a switch: the user waits for it, and there is a fallback. */
const SWITCH_GIT_TIMEOUT_MS = 5_000;
/** The branch name is only a label in the handoff. */
const BRANCH_TIMEOUT_MS = 2_500;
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

export interface SwitchDelta extends SwitchDiff {
  readonly untracked: readonly string[];
  /** What {@link captureSwitchBase} would return for the same files; `null` unless asked for. */
  readonly nextBase: string | null;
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
    const route = gitRouteFor(input.worktreeRoot, input.distro);
    const [ctx, listedConfig] = await Promise.all([
      resolveGitContext(execGit, route),
      listGitConfig(execGit, route),
    ]);
    return ctx ? await withHardenedGit({ execGit, ctx, listedConfig }, fn) : null;
  } catch {
    return null;
  }
}

/** `HEAD` when `now` holds the same tracked files, else a new commit of them. */
function baseOf(git: HardenedGit, now: WorktreeTree): Promise<string> {
  return now.headOid && now.headTreeOid === now.treeOid
    ? Promise.resolve(now.headOid)
    : commitTree(git, now.treeOid, now.headOid, 'usagii agent switch');
}

/**
 * The state later changes are measured from: `HEAD` when no tracked file differs from it, else a
 * commit of the tracked files as they are. No ref, stash, index or file is written, so Git may
 * delete that commit after its usual two weeks; warm sessions end long before.
 */
export function captureSwitchBase(input: SwitchGitInput): Promise<string | null> {
  return withSwitchGit(input, async (git) =>
    baseOf(git, await captureWorktreeTree(git, DEFAULT_SNAPSHOT_LIMITS, 'tracked')),
  );
}

/**
 * Changes to tracked files, committed or not, since `base` from {@link captureSwitchBase}, and the
 * names of the untracked files. Both sides hold the bytes on disk, so a filter shows no change.
 * `withNextBase` also returns the base for the switch now being made, from the same capture.
 */
export function diffSinceSwitch(
  input: SwitchGitInput & {
    readonly base: string;
    readonly maxBytes: number;
    readonly withNextBase?: boolean;
  },
): Promise<SwitchDelta | null> {
  return withSwitchGit(input, async (git) => {
    const now = await captureWorktreeTree(git, DEFAULT_SNAPSHOT_LIMITS, 'tracked');
    const [diff, others, nextBase] = await allSettledOrThrow([
      git.must([...DIFF, input.base, now.treeOid, '--'], { truncateAtBytes: input.maxBytes }),
      git.run(['ls-files', '--others', '--exclude-standard', '-z']).catch(() => null),
      input.withNextBase ? baseOf(git, now).catch(() => null) : Promise.resolve(null),
    ]);
    // Tracked files the capture left out are not in its index, so Git lists them here too.
    const skipped = new Set(now.skipped.map((s) => s.path));
    const untracked =
      others?.exitCode === 0
        ? others.stdout.split('\0').filter((name) => name && !skipped.has(name))
        : [];
    return { text: diff.stdout, truncated: diff.truncated === true, untracked, nextBase };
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

/** The checked-out branch (`HEAD` when detached); empty when it cannot be read. */
export async function currentBranch(input: SwitchGitInput): Promise<string> {
  if (!input.worktreeRoot) return '';
  try {
    const result = await input.gitExec(
      [...gitArgvFor(input.worktreeRoot, input.distro), 'rev-parse', '--abbrev-ref', 'HEAD'],
      { timeoutMs: BRANCH_TIMEOUT_MS },
    );
    return result.exitCode === 0 ? (result.stdout.trim().split('\n')[0]?.slice(0, 256) ?? '') : '';
  } catch {
    return '';
  }
}
