/** Sample projects, sessions and pull requests for the kit's sessions pane. */
import type { GithubBranchPr, ProjectRecord, ThreadListItem } from '@usagii/shared';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Sample projects for the kit. Their ids start with kit- so they never match a real project. */
const kitProject = (projectId: string, name: string, defaultBranch: string): ProjectRecord => ({
  projectId,
  name,
  rootPath: `C:/Users/you/projects/${name}`,
  envKind: 'windows',
  distro: null,
  defaultBranch,
  createdAt: 0,
  updatedAt: 0,
});
export const KIT_PROJECTS: readonly ProjectRecord[] = [
  kitProject('kit-usagii', 'usagii', 'dev'),
  kitProject('kit-site', 'usagii-site', 'main'),
  kitProject('kit-notes', 'nihongo-notes', 'main'),
  kitProject('kit-docs', 'usagii-docs', 'main'),
];

/** A sample session and where it runs. */
export interface KitThread extends ThreadListItem {
  /** The sample project this chat belongs to, if any. */
  readonly project?: string;
  /** The worktree branch shown on the row, if any. */
  readonly worktree?: string;
  /** The branch of a chat that works in the project folder itself (no worktree). */
  readonly branch?: string;
}

export function sampleThreads(now: number): KitThread[] {
  const base = { archived: false, pinned: false, activeTurnId: null } as const;
  return [
    {
      ...base,
      threadId: 'kit-composer',
      title: 'Composer and model picker redesign',
      updatedAt: now - 2 * MINUTE,
      activeTurnId: 'kit-turn',
      project: 'kit-usagii',
      worktree: 'feat/composer-redesign',
      lastReply:
        'The picker now opens from the model name, and the effort slider sits under it. Two tests still expect the old button.',
      diffStats: { additions: 1840, deletions: 612 },
    },
    {
      ...base,
      threadId: 'kit-explorer',
      title: 'Folder tree file explorer',
      updatedAt: now - 25 * MINUTE,
      reviewStatus: 'needs_review',
      project: 'kit-usagii',
      worktree: 'feat/folder-tree',
      diffStats: { additions: 420, deletions: 96 },
    },
    {
      ...base,
      threadId: 'kit-approval',
      title: 'Add Experiential Labs to providers',
      updatedAt: now - 3 * HOUR,
      reviewStatus: 'needs_input',
      attention: {
        kind: 'permission',
        title: 'Run a command',
        detail: 'bun add @experiential/sdk --filter @usagii/engine',
      },
      project: 'kit-usagii',
      branch: 'dev',
    },
    ...[
      'Fix the flaky terminal resize test',
      'Rename profiles without losing keys',
      'Cache the model list between starts',
      'Sort providers by last use',
      'Shorter names for worktree folders',
      'Explain why a commit was blocked',
    ].map((title, index) => ({
      ...base,
      threadId: `kit-more-${index}`,
      title,
      updatedAt: now - (index + 5) * HOUR,
      reviewStatus: index === 0 ? ('completed' as const) : ('idle' as const),
      lastReply: 'Done. The change is small and has a test.',
      project: 'kit-usagii',
      worktree: `fix/sample-${index + 1}`,
    })),
    {
      ...base,
      threadId: 'kit-landing',
      title: 'Landing page hero copy',
      updatedAt: now - 6 * HOUR,
      project: 'kit-site',
      branch: 'main',
    },
    {
      ...base,
      threadId: 'kit-kana',
      title: 'Spaced repetition for kana cards',
      updatedAt: now - 2 * DAY,
      project: 'kit-notes',
      branch: 'main',
    },
    {
      ...base,
      threadId: 'kit-pinned',
      title: 'Release checklist',
      pinned: true,
      updatedAt: now - 5 * DAY,
      lastReply: 'Everything on the list is done except the changelog, which needs your notes.',
    },
    {
      ...base,
      threadId: 'kit-loose',
      title: 'Quick question about Solid effects',
      updatedAt: now - 40 * MINUTE,
      lastReply: 'Yes. In Solid 2 an effect has a compute part and an apply part.',
    },
    {
      ...base,
      threadId: 'kit-old',
      title: 'Old CI timeout investigation',
      archived: true,
      updatedAt: now - 20 * DAY,
      project: 'kit-usagii',
    },
  ];
}

/** Pull requests for the hover card, as GitHub would answer. */
export const kitPullRequests = async (_root: string, branch: string): Promise<GithubBranchPr[]> => {
  const pr = (number: number, title: string, state: GithubBranchPr['state'], draft = false) => ({
    repo: 'acme/usagii',
    number,
    title,
    state,
    draft,
  });
  if (branch === 'feat/composer-redesign')
    return [
      pr(214, 'Composer and model picker', 'open'),
      pr(198, 'Pill buttons in the composer', 'merged'),
    ];
  return branch === 'fix/sample-1' ? [pr(207, 'Steady terminal resize', 'closed')] : [];
};
