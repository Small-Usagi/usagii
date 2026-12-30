import { GITHUB_BRANCH_PR_MAX, type GithubBranchPr } from '@usagii/shared';

/** Pages of 20 pull requests looked through for one branch, so a name many forks use ends too. */
const BRANCH_PAGES = 5;
/** No page is asked for after this: with one more request (30 s at most) the answer is still within the 70 s the window waits. */
const BRANCH_SCAN_MS = 30_000;
const BRANCH_QUERY = `query($owner: String!, $name: String!, $branch: String!, $after: String) { repository(owner: $owner, name: $name) {
  defaultBranchRef { name }
  pullRequests(first: 20, after: $after, headRefName: $branch, orderBy: { field: UPDATED_AT, direction: DESC }) {
    pageInfo { hasNextPage endCursor }
    nodes { number title state isDraft headRepositoryOwner { login } }
  }
} }`;

interface BranchNode {
  readonly number: number;
  readonly title: string;
  readonly state: string;
  readonly isDraft: boolean;
  readonly headRepositoryOwner: { readonly login: string } | null;
}
interface BranchAnswer {
  readonly repository: {
    readonly defaultBranchRef: { readonly name: string } | null;
    readonly pullRequests: {
      readonly nodes?: readonly (BranchNode | null)[] | null;
      readonly pageInfo?: { readonly hasNextPage: boolean; readonly endCursor: string | null };
    };
  } | null;
}

/** The accounts a clone's GitHub remotes belong to, in lower case. */
function ownersOf(remotes: string): Set<string> {
  const found = remotes.toLowerCase().matchAll(/github\.com(?::\d+)?[/:]([\w-]+)\//g);
  return new Set([...found].map((match) => match[1] ?? ''));
}

/** Branches a whole team works on: their pull requests are not one session's. */
const SHARED_BRANCHES = new Set(['main', 'master', 'dev', 'develop', 'trunk']);

/** The newest pull requests made from `branch` in this clone, whatever their state; `null` without that repository. */
export async function findBranchPrs(
  ask: (query: string, variables: Readonly<Record<string, string>>) => Promise<BranchAnswer>,
  repo: string,
  branch: string,
  remotes: string,
): Promise<GithubBranchPr[] | null> {
  if (SHARED_BRANCHES.has(branch.toLowerCase())) return [];
  const [owner = '', name = ''] = repo.split('/');
  // Someone else's fork can use the same branch name.
  const owners = ownersOf(remotes);
  const own: BranchNode[] = [];
  let after: string | null | undefined;
  const started = Date.now();
  for (let page = 0; page < BRANCH_PAGES; page += 1) {
    const { repository } = await ask(BRANCH_QUERY, {
      owner,
      name,
      branch,
      ...(after ? { after } : {}),
    });
    if (!repository) return null;
    if (repository.defaultBranchRef?.name === branch) return [];
    const { pullRequests } = repository;
    for (const node of pullRequests.nodes ?? []) {
      if (node && owners.has(node.headRepositoryOwner?.login.toLowerCase() ?? '')) own.push(node);
    }
    after = pullRequests.pageInfo?.hasNextPage ? pullRequests.pageInfo.endCursor : null;
    if (!after || own.length >= GITHUB_BRANCH_PR_MAX) break;
    if (Date.now() - started >= BRANCH_SCAN_MS) break;
  }
  return own.slice(0, GITHUB_BRANCH_PR_MAX).map((node) => {
    const state = node.state.toLowerCase();
    return {
      repo,
      number: node.number,
      title: node.title.slice(0, 1024),
      state: state === 'open' || state === 'merged' ? state : 'closed',
      draft: node.isDraft,
    };
  });
}
