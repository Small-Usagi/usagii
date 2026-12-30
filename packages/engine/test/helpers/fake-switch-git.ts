import type { GitExecFn, GitExecResult } from '../../src/git/service';

export interface FakeSwitchGitReplies {
  readonly head?: string;
  /** Commit of the uncommitted edits; without it the tree is clean and `head` is the base. */
  readonly dirtyCommit?: string;
  readonly untracked?: string;
  readonly diff?: GitExecResult | Error;
  readonly delayMs?: number;
}

const HEAD_TREE = '1'.repeat(40);
const DIRTY_TREE = '2'.repeat(40);

/** A `GitExecFn` that answers what an agent switch asks, without a repository. */
export function fakeSwitchGit(
  replies: FakeSwitchGitReplies = {},
  calls: Array<readonly string[]> = [],
): GitExecFn {
  const ok = (stdout: string): GitExecResult => ({ exitCode: 0, stdout, stderr: '' });
  return async (argv, options) => {
    calls.push(argv);
    if (replies.delayMs) await Bun.sleep(replies.delayMs);
    const has = (arg: string): boolean => argv.includes(arg);
    if (has('--show-toplevel')) return ok('C:/repo\nC:/repo/.git\n');
    if (has('--git-path')) {
      const env: Readonly<Record<string, string>> = options?.env ?? {};
      const hooks = Object.keys(env).find((name) => env[name] === 'core.hooksPath') ?? '';
      return ok(`${env.GIT_INDEX_FILE ?? ''}\n${env[hooks.replace('KEY', 'VALUE')] ?? ''}\n`);
    }
    if (has('--abbrev-ref')) return ok('main\n');
    if (has('rev-parse')) {
      return ok(`${argv.at(-1)?.endsWith('^{tree}') ? HEAD_TREE : (replies.head ?? '')}\n`);
    }
    if (has('write-tree')) return ok(`${replies.dirtyCommit ? DIRTY_TREE : HEAD_TREE}\n`);
    if (has('commit-tree')) return ok(`${replies.dirtyCommit ?? ''}\n`);
    if (has('--others')) return ok(replies.untracked ?? '');
    if (has('diff')) {
      if (replies.diff instanceof Error) throw replies.diff;
      return replies.diff ?? ok('');
    }
    return ok('');
  };
}
