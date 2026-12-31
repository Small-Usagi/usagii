import { GIT_LOG_PAGE_MAX, type GitBlame, type GitCommitEntry } from '@usagii/shared';
import type { Accessor } from 'solid-js';
import { type AsyncEntry, createAsyncLru } from './async-lru';
import type { PayloadOf, WorkspaceSessionIpc } from './engine-ipc';
import { createSyncedSignal } from './sync-signal';

export type GitCommitDetail = PayloadOf<'git.show.result'>;

/** The commits loaded so far for the whole repository, or for one file. */
export interface GitHistoryFeed {
  readonly commits: readonly GitCommitEntry[];
  readonly status: 'loading' | 'ready' | 'error';
  readonly hasMore: boolean;
  readonly loadingMore: boolean;
  /** The last older page could not be read: stop asking on scroll, but offer another try. */
  readonly moreFailed?: boolean;
  /** Where paging starts, so a commit made meanwhile cannot shift the next page. */
  readonly rev?: string;
}

/** A version of a file picked in Blame. */
export interface GitFileVersionChoice {
  readonly file: string;
  readonly commit: GitCommitEntry;
}

export interface GitHistoryStore {
  readonly lens: Accessor<'history' | 'blame'>;
  readonly setLens: (lens: 'history' | 'blame') => void;
  /** The file both views are about; `null` is the whole repository. */
  readonly file: Accessor<string | null>;
  readonly setFile: (filePath: string | null) => void;
  /** `null` is the newest version. */
  readonly version: Accessor<GitFileVersionChoice | null>;
  readonly setVersion: (choice: GitFileVersionChoice | null) => void;
  /** The commit that last changed the file as of `rev`; rejects when Git could not be asked. */
  readonly lastChange: (filePath: string, rev: string) => Promise<GitCommitEntry | undefined>;
  readonly feed: (filePath: string | null) => GitHistoryFeed | undefined;
  /** Shows what is cached at once and checks for newer commits behind it. */
  readonly ensureFeed: (filePath: string | null) => Promise<void>;
  readonly loadMore: (filePath: string | null) => Promise<void>;
  readonly detail: (oid: string) => AsyncEntry<GitCommitDetail> | undefined;
  readonly loadDetail: (oid: string) => Promise<void>;
  readonly patch: (oid: string, filePath: string) => AsyncEntry<GitCommitDetail> | undefined;
  readonly loadPatch: (oid: string, filePath: string, oldFilePath?: string) => Promise<void>;
  /** `rev: null` is the working tree, uncommitted lines included. */
  readonly blame: (filePath: string, rev: string | null) => AsyncEntry<GitBlame> | undefined;
  readonly loadBlame: (filePath: string, rev: string | null) => Promise<void>;
  /** The commit History opens and scrolls to, until another file or view is chosen. */
  readonly target: Accessor<string | null>;
  readonly setTarget: (oid: string | null) => void;
  /** Opens the History view of the whole repository on a commit. */
  readonly openCommit: (oid: string) => void;
  /** Opens the Blame view on a file and starts everything it needs in parallel. */
  readonly openBlame: (filePath: string) => Promise<void>;
  /** Another checkout is shown: forget the chosen file (the caches are keyed by checkout). */
  readonly reset: () => void;
}

interface GitHistoryDeps {
  readonly ipc: WorkspaceSessionIpc;
  readonly repoPath: Accessor<string | null>;
  readonly distro: () => string | undefined;
  readonly headOid: () => string | null | undefined;
  /** Changes identity whenever Git status was read again, which is when a working-tree blame ages. */
  readonly statusStamp: () => object | null;
  /** The short log the session already holds, shown until the first full page lands. */
  readonly seed: () => readonly GitCommitEntry[];
}

/** Whole pages read again after a new commit, so a long list does not shrink under the reader. */
const REVALIDATE_PAGES_MAX = 5;
const FEEDS_MAX = 12;

/** Whether a fresh first page still starts the shown list. Labels count: a push only moves refs. */
function sameStart(a: readonly GitCommitEntry[], b: readonly GitCommitEntry[]): boolean {
  if (b.length < GIT_LOG_PAGE_MAX && a.length !== b.length) return false;
  return b.every((commit, i) => {
    const old = a[i];
    return old?.oid === commit.oid && (old.refs ?? []).join() === (commit.refs ?? []).join();
  });
}

/**
 * @primitive createGitHistoryStore
 * @invariants
 * - Owned by the workspace session, so reopening the pane shows the last list, file and commits at once.
 * - Pages hold 200 commits: starting Git costs far more than reading a longer page.
 * - Commit details, patches and blame at a commit never change, so they are cached for the whole
 *   session; only the first log page and a working-tree blame are ever read again.
 * - Every key contains the checkout path: a reply that lands after a switch cannot show up elsewhere.
 * @consumers `WorkspaceSession.history`, `features/git-history`
 */
export function createGitHistoryStore(deps: GitHistoryDeps): GitHistoryStore {
  const [lens, setLens] = createSyncedSignal<'history' | 'blame'>('history');
  const [file, setFile] = createSyncedSignal<string | null>(null);
  const [target, setTarget] = createSyncedSignal<string | null>(null);
  const [version, setVersion] = createSyncedSignal<GitFileVersionChoice | null>(null);
  const [feeds, setFeeds] = createSyncedSignal<ReadonlyMap<string, GitHistoryFeed>>(new Map());
  const details = createAsyncLru<GitCommitDetail>(200);
  const patches = createAsyncLru<GitCommitDetail>(80);
  const blames = createAsyncLru<GitBlame>(40);
  const lastChanges = createAsyncLru<GitCommitEntry | undefined>(200);
  const inFlight = new Map<string, Promise<void>>();

  let stamp: object | null = null;
  let stampCount = 0;
  const worktreeStamp = (): number => {
    const next = deps.statusStamp();
    if (next !== stamp) {
      stamp = next;
      stampCount += 1;
    }
    return stampCount;
  };

  const keyOf = (...parts: readonly string[]): string =>
    [deps.repoPath() ?? '', ...parts].join('\u0000');
  const checkout = () => {
    const distro = deps.distro();
    return { repoPath: deps.repoPath() ?? '', ...(distro ? { distro } : {}) };
  };

  const writeFeed = (key: string, feed: GitHistoryFeed): void => {
    setFeeds((prev) => {
      const next = new Map(prev);
      next.delete(key);
      next.set(key, feed);
      const oldest = next.keys().next().value;
      if (next.size > FEEDS_MAX && oldest !== undefined) next.delete(oldest);
      return next;
    });
  };

  const once = (key: string, run: () => Promise<void>): Promise<void> => {
    const running = inFlight.get(key);
    if (running) return running;
    const promise = run().finally(() => inFlight.delete(key));
    inFlight.set(key, promise);
    return promise;
  };

  const ensureFeed = async (filePath: string | null): Promise<void> => {
    if (!deps.repoPath()) return;
    const key = keyOf('log', filePath ?? '');
    await once(key, async () => {
      const where = { ...checkout(), ...(filePath ? { filePath } : {}) };
      const seed = filePath ? [] : deps.seed();
      const start = feeds().get(key);
      if (!start || start.status === 'error') {
        writeFeed(key, {
          commits: seed,
          status: seed.length > 0 ? 'ready' : 'loading',
          hasMore: false,
          loadingMore: false,
        });
      }
      try {
        const readFirst = (at?: string) =>
          deps.ipc.getGitLog({ ...where, limit: GIT_LOG_PAGE_MAX, ...(at ? { rev: at } : {}) });
        // A file's newest commit is not HEAD, so its pages are pinned to the HEAD of this moment.
        // The one Git status last saw is nearly always still right, so both are read at once.
        const known = filePath ? (deps.headOid() ?? undefined) : undefined;
        const [guess, tip] = await Promise.all([
          // After a history rewrite the known HEAD may be gone; the fresh one below still works.
          known ? readFirst(known).catch(() => undefined) : filePath ? undefined : readFirst(),
          filePath ? deps.ipc.getGitLog({ ...checkout(), limit: 1 }) : undefined,
        ]);
        const head = tip?.commits[0]?.oid ?? known;
        const first = guess && head === known ? guess : await readFirst(head);
        const shown = feeds().get(key);
        const rev = filePath ? head : first.commits[0]?.oid;
        if (shown?.rev && sameStart(shown.commits, first.commits)) {
          if (shown.moreFailed) writeFeed(key, { ...shown, moreFailed: false });
          return;
        }
        let commits: readonly GitCommitEntry[] = first.commits;
        let hasMore = first.hasMore ?? false;
        const wanted = Math.min(
          shown?.commits.length ?? 0,
          GIT_LOG_PAGE_MAX * REVALIDATE_PAGES_MAX,
        );
        while (hasMore && commits.length < wanted) {
          const page = await deps.ipc.getGitLog({
            ...where,
            limit: GIT_LOG_PAGE_MAX,
            skip: commits.length,
            ...(rev ? { rev } : {}),
          });
          commits = [...commits, ...page.commits];
          hasMore = (page.hasMore ?? false) && page.commits.length > 0;
        }
        writeFeed(key, {
          commits,
          status: 'ready',
          hasMore,
          loadingMore: false,
          ...(rev ? { rev } : {}),
        });
      } catch {
        // A failed check behind a list that is already shown stays quiet.
        if ((feeds().get(key)?.commits.length ?? 0) > 0) return;
        writeFeed(key, { commits: [], status: 'error', hasMore: false, loadingMore: false });
      }
    });
  };

  const loadMore = async (filePath: string | null): Promise<void> => {
    const key = keyOf('log', filePath ?? '');
    const feed = feeds().get(key);
    if (feed?.status !== 'ready' || !feed.hasMore || feed.loadingMore) return;
    writeFeed(key, { ...feed, loadingMore: true });
    let page: PayloadOf<'git.log.result'> | undefined;
    try {
      page = await deps.ipc.getGitLog({
        ...checkout(),
        ...(filePath ? { filePath } : {}),
        limit: GIT_LOG_PAGE_MAX,
        skip: feed.commits.length,
        ...(feed.rev ? { rev: feed.rev } : {}),
      });
    } catch {
      // Handled below: the page stays `undefined`.
    }
    // The list was read again meanwhile: this page belongs to the old one.
    const shown = feeds().get(key);
    if (!shown?.loadingMore || shown.rev !== feed.rev) return;
    if (!page) {
      writeFeed(key, { ...feed, moreFailed: true });
      return;
    }
    const older = page.commits;
    writeFeed(key, {
      ...feed,
      commits: [...feed.commits, ...older],
      hasMore: (page.hasMore ?? false) && older.length > 0,
      moreFailed: false,
    });
  };

  const readCommit = async (
    oid: string,
    paths?: { readonly filePath: string; readonly oldFilePath?: string },
  ): Promise<GitCommitDetail> => {
    if (!deps.ipc.getGitCommit) throw new Error('git.show unavailable');
    return deps.ipc.getGitCommit({ ...checkout(), oid, ...paths });
  };

  const blameKey = (filePath: string, rev: string | null): string =>
    keyOf('blame', filePath, rev ?? `worktree:${worktreeStamp()}`);
  const loadBlame = (filePath: string, rev: string | null): Promise<void> =>
    deps.repoPath()
      ? blames.load(blameKey(filePath, rev), () =>
          deps.ipc.getGitBlame({ ...checkout(), filePath, ...(rev ? { rev } : {}) }),
        )
      : Promise.resolve();

  return {
    lens,
    setLens,
    file,
    setFile,
    version,
    setVersion,
    async lastChange(filePath, rev) {
      const key = keyOf('last', filePath, rev);
      await lastChanges.load(key, async () => {
        const page = await deps.ipc.getGitLog({ ...checkout(), filePath, rev, limit: 1 });
        return page.commits[0];
      });
      const entry = lastChanges.read(key);
      if (entry?.status === 'error') throw new Error('git.log failed');
      return entry?.value;
    },
    feed: (filePath) => feeds().get(keyOf('log', filePath ?? '')),
    ensureFeed,
    loadMore,
    detail: (oid) => details.read(keyOf(oid)),
    loadDetail: (oid) => details.load(keyOf(oid), () => readCommit(oid)),
    patch: (oid, filePath) => patches.read(keyOf(oid, filePath)),
    loadPatch: (oid, filePath, oldFilePath) =>
      patches.load(keyOf(oid, filePath), () =>
        readCommit(oid, {
          filePath,
          ...(oldFilePath && oldFilePath !== filePath ? { oldFilePath } : {}),
        }),
      ),
    blame: (filePath, rev) => blames.read(blameKey(filePath, rev)),
    loadBlame,
    target,
    setTarget,
    openCommit(oid) {
      setFile(null);
      setLens('history');
      // Through null, so the same commit opens again after the reader closed it.
      setTarget(null);
      setTarget(oid);
      void details.load(keyOf(oid), () => readCommit(oid));
    },
    async openBlame(filePath) {
      // The file may have been edited since Git status was read. First, so views that react to the
      // next lines ask for the same new entry.
      stampCount = worktreeStamp() + 1;
      setVersion(null);
      setFile(filePath);
      setLens('blame');
      await Promise.all([ensureFeed(filePath), loadBlame(filePath, null)]);
    },
    reset() {
      setTarget(null);
      setVersion(null);
      setFile(null);
    },
  };
}
