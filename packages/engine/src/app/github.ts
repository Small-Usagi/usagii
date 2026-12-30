import type { AppEventData, ChatPlace, GithubItem, ProjectRecord } from '@usagii/shared';
import { GITHUB_ITEM_MAX } from '@usagii/shared';
import { TokenCounter } from '../context/tokenizer';
import type { WorktreeBinding } from '../db/acp-store';
import { defaultGitExec } from '../git/service';
import { gitArgvFor } from '../git/which-git';
import {
  type GhRunner,
  type GhSignIn,
  type GhSignInStarter,
  runGh,
  startGhSignIn,
} from '../mcp/github-cli';
import { maskSecretsWithPlaceholders } from '../preview/trace-redaction';
import type { AppFeatureContext, AppFeatureHandle } from './features';
import { GithubError, GithubItems, parseGithubTarget, repoFromRemotes } from './github-items';
import type { AppRouter } from './router';

const DEVICE_PAGE = 'https://github.com/login/device';

/** The clone a chat works in: its remotes as Git prints them, and its branch. */
export interface ChatClone {
  readonly remotes: string;
  readonly branch: string | null;
}

export interface AttachGithubDeps {
  readonly router: AppRouter;
  readonly gh: GhRunner;
  readonly startSignIn: GhSignInStarter;
  readonly openUrl: (url: string) => Promise<unknown>;
  /** `null` when the chat has no folder or the folder is not a Git clone. */
  readonly cloneOf: (chat: ChatPlace) => Promise<ChatClone | null>;
}

/**
 * @primitive attachGithub
 * @invariants
 * - `find`, `branchPrs` and `read` answer at once and report by event, because the shell relays one call at a time.
 * - Nothing on GitHub is changed: there are only reads.
 * - Secrets in an item's text are masked before it leaves the engine.
 * - One sign-in runs at a time; a new one or `stopSignIn` ends the one before, without a report.
 * @consumers `registerGithubFeature`, `packages/engine/test/app-github.test.ts`
 */
export function attachGithub(deps: AttachGithubDeps): { dispose(): void } {
  const { router } = deps;
  const items = new GithubItems(deps.gh);
  const tokens = new TokenCounter();
  let signIn: GhSignIn | null = null;

  const find = async (
    chat: ChatPlace,
    query: string,
  ): Promise<Omit<AppEventData<'github.found'>, 'id'>> => {
    const clone = await deps.cloneOf(chat);
    const repo = clone ? repoFromRemotes(clone.remotes) : null;
    const branch = clone?.branch ?? null;
    const words = query.trim();
    const target = parseGithubTarget(words);
    try {
      if (target?.repo) {
        const same = repo?.toLowerCase() === target.repo.toLowerCase();
        const item = await items.one(target.repo, target.number, same ? branch : null);
        return { outcome: 'ok', repo, items: item ? [item] : [] };
      }
      if (!repo) return { outcome: 'no_repo', repo, items: [] };
      let found: GithubItem[];
      if (target) {
        const [item, others] = await Promise.all([
          items.one(repo, target.number, branch),
          items.search(repo, words, branch),
        ]);
        found = [
          ...(item ? [item] : []),
          ...others.filter((other) => other.number !== target.number),
        ];
      } else {
        found = await (words ? items.search(repo, words, branch) : items.open(repo, branch));
      }
      return { outcome: 'ok', repo, items: found.slice(0, GITHUB_ITEM_MAX) };
    } catch (error) {
      const outcome = error instanceof GithubError ? error.outcome : 'unreachable';
      // A repository this account can't see is as good as none.
      return { outcome: outcome === 'not_found' ? 'no_repo' : outcome, repo, items: [] };
    }
  };

  router.handle('github.find', ({ id, chat, query }) => {
    void find(chat, query)
      .catch(() => ({ outcome: 'unreachable' as const, repo: null, items: [] }))
      .then((result) => router.emit('github.found', { id, ...result }));
    return {};
  });

  const branchPrs = async (
    chat: ChatPlace,
    branch: string,
  ): Promise<Omit<AppEventData<'github.branchPrs'>, 'id'>> => {
    const clone = await deps.cloneOf(chat);
    const repo = clone ? repoFromRemotes(clone.remotes) : null;
    if (!clone || !repo) return { outcome: 'no_repo', items: [] };
    try {
      return { outcome: 'ok', items: await items.forBranch(repo, branch, clone.remotes) };
    } catch (error) {
      const outcome = error instanceof GithubError ? error.outcome : 'unreachable';
      return { outcome: outcome === 'not_found' ? 'no_repo' : outcome, items: [] };
    }
  };

  router.handle('github.branchPrs', ({ id, chat, branch }) => {
    void branchPrs(chat, branch)
      .catch(() => ({ outcome: 'unreachable' as const, items: [] }))
      .then((result) => router.emit('github.branchPrs', { id, ...result }));
    return {};
  });

  router.handle('github.read', ({ id, repo, kind, number, include }) => {
    void items
      .read(repo, kind, number, include)
      .then(({ content, available }) => {
        const masked = maskSecretsWithPlaceholders(content);
        const text = masked.text.slice(0, 65_536);
        return {
          outcome: 'ok' as const,
          content: text,
          tokens: tokens.countTokens(text),
          masked: masked.findings.length,
          available,
        };
      })
      .catch((error) => ({
        outcome: error instanceof GithubError ? error.outcome : ('unreachable' as const),
        content: '',
        tokens: 0,
        masked: 0,
        available: [],
      }))
      .then((result) => router.emit('github.read', { id, ...result }));
    return {};
  });

  const stop = (): void => {
    const running = signIn;
    signIn = null;
    running?.stop();
  };
  router.handle('github.signIn', () => {
    stop();
    const started = deps.startSignIn((code) => {
      if (signIn !== started) return;
      router.emit('github.signIn', { state: 'code', code });
      void deps.openUrl(DEVICE_PAGE).catch(() => undefined);
    });
    signIn = started;
    if (!started) {
      router.emit('github.signIn', { state: 'failed', code: null });
      return {};
    }
    void started.finished
      .catch(() => false)
      .then((ok) => {
        if (signIn !== started) return;
        signIn = null;
        router.emit('github.signIn', { state: ok ? 'done' : 'failed', code: null });
      });
    return {};
  });
  router.handle('github.stopSignIn', () => {
    stop();
    return {};
  });
  return { dispose: stop };
}

/** Pull requests and issues of a chat's repository, for attaching them to a message. */
export function registerGithubFeature(ctx: AppFeatureContext): AppFeatureHandle | undefined {
  const git = async (root: string, distro: string | undefined, args: readonly string[]) => {
    const result = await defaultGitExec([...gitArgvFor(root, distro), ...args]);
    return result.exitCode === 0 ? result.stdout : null;
  };
  return attachGithub({
    router: ctx.router,
    gh: runGh,
    startSignIn: startGhSignIn,
    openUrl: (url) => ctx.host.request('url.open', { url }),
    cloneOf: async (chat) => {
      const root = await ctx.chat.chatRoot(chat);
      if (!root) return null;
      const binding = chat.threadId
        ? await ctx.worker
            .acpOp<WorktreeBinding | null>('getThreadWorktree', { threadId: chat.threadId })
            .catch(() => null)
        : null;
      const projects = await ctx.worker.projectOp<ProjectRecord[]>('listProjects', undefined);
      const distro =
        binding?.distro ?? projects.find((item) => item.rootPath === root)?.distro ?? undefined;
      try {
        const remotes = await git(root, distro, ['remote', '-v']);
        if (remotes === null) return null;
        const branch = await git(root, distro, ['branch', '--show-current']);
        return { remotes, branch: branch?.trim() || null };
      } catch {
        return null;
      }
    },
  });
}
