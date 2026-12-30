import type { GithubBranchPr } from '@usagii/shared';
import type { AppRpc } from './app-rpc';
import { createGithubClient } from './github-attach';

/** Long enough that moving over the list asks once, short enough that a merge shows soon. */
const FRESH_MS = 90_000;
const MAX_KEPT = 200;

export type FindBranchPullRequests = (
  projectRoot: string,
  branch: string,
) => Promise<readonly GithubBranchPr[]>;

/**
 * @primitive createBranchPullRequests
 * @invariants
 * - The pull requests made from a branch, newest first, merged and closed ones too; asks once per branch and minute.
 * - Never rejects: signed out, offline or not on GitHub is an empty list.
 * @consumers `sessionDrawers` (the sessions pane's hover card)
 */
export function createBranchPullRequests(
  rpc: AppRpc,
  now: () => number = Date.now,
): { readonly find: FindBranchPullRequests; readonly dispose: () => void } {
  const client = createGithubClient(rpc);
  const kept = new Map<
    string,
    { readonly at: number; readonly items: Promise<readonly GithubBranchPr[]> }
  >();
  return {
    find: (projectRoot, branch) => {
      const key = `${projectRoot}\n${branch}`;
      const held = kept.get(key);
      if (held && now() - held.at < FRESH_MS) return held.items;
      const items = client.branchPrs({ project: projectRoot }, branch).then((found) => found.items);
      kept.delete(key);
      kept.set(key, { at: now(), items });
      const oldest = kept.keys().next().value;
      if (kept.size > MAX_KEPT && oldest !== undefined) kept.delete(oldest);
      return items;
    },
    dispose: client.dispose,
  };
}
