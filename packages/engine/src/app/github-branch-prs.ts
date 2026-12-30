import { GITHUB_BRANCH_PR_MAX, type GithubBranchPr } from '@usagii/shared';

/** Asks for the most GitHub gives at once: many forks can use the same branch name, and one request is quick. */
const BRANCH_QUERY = `query($owner: String!, $name: String!, $branch: String!) { repository(owner: $owner, name: $name) {
  defaultBranchRef { name }
  pullRequests(first: 100, headRefName: $branch, orderBy: { field: UPDATED_AT, direction: DESC }) {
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
    readonly pullRequests: { readonly nodes?: readonly (BranchNode | null)[] | null };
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
  const { repository } = await ask(BRANCH_QUERY, { owner, name, branch });
  if (!repository) return null;
  if (repository.defaultBranchRef?.name === branch) return [];
  // Someone else's fork can use the same branch name.
  const owners = ownersOf(remotes);
  const own = (repository.pullRequests.nodes ?? []).filter(
    (node): node is BranchNode =>
      node !== null && owners.has(node.headRepositoryOwner?.login.toLowerCase() ?? ''),
  );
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
