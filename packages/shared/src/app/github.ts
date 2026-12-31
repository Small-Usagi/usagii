import { z } from 'zod';
import {
  type AppEventMap,
  type AppMethodMap,
  type AppSettingMap,
  appMethod,
  chatPlaceSchema,
} from './contract';

export const GITHUB_KINDS = ['pr', 'issue'] as const;
export type GithubKind = (typeof GITHUB_KINDS)[number];

/** What can go along with an item; its description always does. Issues only have comments. */
export const GITHUB_EXTRAS = ['changes', 'comments', 'checks'] as const;
export const githubExtraSchema = z.enum(GITHUB_EXTRAS);
export type GithubExtra = z.infer<typeof githubExtraSchema>;

/** Pull requests one branch shows. */
export const GITHUB_BRANCH_PR_MAX = 5;

/** Rows one search shows. */
export const GITHUB_ITEM_MAX = 100;

const count = z.int().min(0);
/** Made up by the window, so it can tell the answer to its last question from an older one. */
const requestId = z.string().min(1).max(64);
const repo = z
  .string()
  .max(140)
  .regex(/^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+$/)
  .refine((value) => !/\/\.\.?$/.test(value), 'invalid repository name');
const number = z.int().min(1).max(999_999_999);

export const githubItemSchema = z.strictObject({
  repo,
  kind: z.enum(GITHUB_KINDS),
  number,
  title: z.string().max(1024),
  author: z.string().max(128),
  /** ISO time. */
  updatedAt: z.string().max(40),
  state: z.enum(['open', 'closed', 'merged']),
  draft: z.boolean(),
  /** The pull request of the branch the chat works on. */
  yourBranch: z.boolean(),
  comments: count,
  /** `null` when nothing checks it. */
  checks: z
    .strictObject({ state: z.enum(['passed', 'running', 'failed']), failed: count })
    .nullable(),
});
export type GithubItem = z.infer<typeof githubItemSchema>;

/** A pull request made from one branch, open or not. */
export const githubBranchPrSchema = githubItemSchema.pick({
  repo: true,
  number: true,
  title: true,
  state: true,
  draft: true,
});
export type GithubBranchPr = z.infer<typeof githubBranchPrSchema>;

/** Why there is no answer: `gh` is missing, nobody is signed in, or GitHub can't be reached. */
const problem = ['no_program', 'signed_out', 'unreachable'] as const;

/** Pull requests and issues for the composer: methods and events on the app channel. */
export const GITHUB_METHODS = {
  /**
   * Without `query` the open items of the chat's repository, else what matches: words, a number or a link.
   * Answers at once; the rows arrive as `github.found`.
   */
  'github.find': appMethod(
    z.strictObject({ id: requestId, chat: chatPlaceSchema, query: z.string().max(1024) }),
    z.strictObject({}),
  ),
  /**
   * The newest pull requests made from `branch`, merged and closed ones too. Answers at once; they arrive as
   * `github.branchPrs`. A branch everyone shares (`main`, `dev`…) has none.
   */
  'github.branchPrs': appMethod(
    z.strictObject({ id: requestId, chat: chatPlaceSchema, branch: z.string().min(1).max(255) }),
    z.strictObject({}),
  ),
  /** Loads one item as text for an agent. Answers at once; the text arrives as `github.read`. */
  'github.read': appMethod(
    z.strictObject({
      id: requestId,
      repo,
      kind: z.enum(GITHUB_KINDS),
      number,
      include: z.array(githubExtraSchema).max(GITHUB_EXTRAS.length),
    }),
    z.strictObject({}),
  ),
  /** Signs in with GitHub's own program and opens the browser. Reports as `github.signIn`. */
  'github.signIn': appMethod(z.strictObject({}), z.strictObject({})),
  'github.stopSignIn': appMethod(z.strictObject({}), z.strictObject({})),
} as const satisfies AppMethodMap;

export const GITHUB_EVENTS = {
  'github.found': z.strictObject({
    id: requestId,
    outcome: z.enum(['ok', 'no_repo', ...problem]),
    /** The chat's repository; `null` when its project is not on GitHub. */
    repo: repo.nullable(),
    items: z.array(githubItemSchema).max(GITHUB_ITEM_MAX),
  }),
  'github.branchPrs': z.strictObject({
    id: requestId,
    outcome: z.enum(['ok', 'no_repo', ...problem]),
    items: z.array(githubBranchPrSchema).max(GITHUB_BRANCH_PR_MAX),
  }),
  'github.read': z.strictObject({
    id: requestId,
    outcome: z.enum(['ok', 'not_found', ...problem]),
    /** Secrets in it are already masked. */
    content: z.string().max(65_536),
    tokens: count,
    masked: count,
    /** What this item has to offer, so a chip only shows switches that do something. */
    available: z.array(githubExtraSchema).max(GITHUB_EXTRAS.length),
  }),
  'github.signIn': z.strictObject({
    state: z.enum(['code', 'done', 'failed']),
    /** The one-time code to type on github.com. */
    code: z.string().max(16).nullable(),
  }),
} as const satisfies AppEventMap;

export const GITHUB_SETTINGS = {} as const satisfies AppSettingMap;
