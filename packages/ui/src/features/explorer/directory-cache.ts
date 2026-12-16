import type { ExplorerEntry } from '@usagii/shared';
import { createSignal } from 'solid-js';
import { EXTERNAL_STORE_SIGNAL, syncFlush } from '../../lib/sync-signal';

/** Flat visible-row representation of one entry in the virtualized explorer tree. */
export interface FlatTreeNode {
  readonly path: string;
  readonly name: string;
  readonly kind: 'dir' | 'file';
  readonly depth: number;
  readonly isExpanded: boolean;
  readonly isLoading: boolean;
  readonly hasChildren: boolean;
  readonly gitStatus?: string;
  readonly sizeBytes: number;
  readonly parentPath: string;
  readonly hasChangedDescendant?: boolean;
}

/** Discriminated row union rendered inside the virtualized explorer track. */
export type ExplorerFlatRow =
  | { readonly rowKind: 'node'; readonly key: string; readonly node: FlatTreeNode }
  | {
      readonly rowKind: 'loading';
      readonly key: string;
      readonly dirPath: string;
      readonly depth: number;
    }
  | {
      readonly rowKind: 'error';
      readonly key: string;
      readonly dirPath: string;
      readonly depth: number;
    }
  | {
      readonly rowKind: 'empty';
      readonly key: string;
      readonly dirPath: string;
      readonly depth: number;
    };

/** Normalized response shape returned by directory listing fetchers (supports depth-2 lookahead). */
export interface ExplorerDirFetchResult {
  readonly entries: readonly ExplorerEntry[];
  readonly childrenByDir?: Readonly<Record<string, readonly ExplorerEntry[]>>;
}

/**
 * Lists one folder. `speculative` is `true` for silent prefetches (hover, focus, idle warming,
 * revalidation), so the fetcher can keep their failures out of user-facing error state.
 */
export type ExplorerDirFetcher = (
  dirPath: string,
  depth: 1 | 2,
  options?: { readonly speculative?: boolean },
) => Promise<ExplorerDirFetchResult | null>;

/** Read-only snapshot of one workspace's cached directory state for reactive derivation. */
export interface WorkspaceDirectorySnapshot {
  readonly entriesByDir: ReadonlyMap<string, readonly ExplorerEntry[]>;
  readonly expandedPaths: ReadonlySet<string>;
  readonly loadingDirs: ReadonlySet<string>;
  readonly failedDirs: ReadonlySet<string>;
  readonly version: number;
}

interface InFlightListing {
  readonly promise: Promise<readonly ExplorerEntry[] | null>;
  /** Request ticket: listings and invalidations share one increasing sequence per workspace. */
  readonly ticket: number;
  /** A visible (non-silent) caller started or joined it, so it publishes loading and failure. */
  foreground: boolean;
}

interface WorkspaceDirBucket {
  readonly entriesByDir: Map<string, readonly ExplorerEntry[]>;
  readonly expandedPaths: Set<string>;
  readonly loadingDirs: Set<string>;
  readonly failedDirs: Set<string>;
  readonly inFlight: Map<string, InFlightListing>;
  /** Ticket of the listing whose entries (direct or lookahead) each folder currently shows. */
  readonly writtenAt: Map<string, number>;
  /** Sequence value at each folder's latest invalidation; older listings may not write it. */
  readonly invalidatedAt: Map<string, number>;
  /** Cached folders that may be out of date; expanding one refetches it in the background. */
  readonly staleDirs: Set<string>;
  seq: number;
  generation: number;
}

/**
 * Canonical cache key for a worktree-relative path: forward slashes, no leading/trailing slash,
 * `''` (or `.`) for the root. Never trims whitespace, so `report.txt ` and `report.txt` stay distinct.
 */
export function normalizeDirPath(relPath: string): string {
  const cleaned = relPath.replaceAll('\\', '/').replace(/^\/+|\/+$/g, '');
  return cleaned === '.' ? '' : cleaned;
}

export function parentDirPath(relPath: string): string {
  const normalized = normalizeDirPath(relPath);
  const idx = normalized.lastIndexOf('/');
  return idx > 0 ? normalized.slice(0, idx) : '';
}

/**
 * Derives the flat list of currently visible rows (entries + inline loading/error/empty notes)
 * by walking only expanded directories in `snapshot`. Runs in O(visible rows) time.
 */
export function deriveFlatTreeRows(
  snapshot: WorkspaceDirectorySnapshot,
  gitFlagByPath: ReadonlyMap<string, string> = new Map(),
  changedDirs: ReadonlySet<string> = new Set(),
): { readonly nodes: readonly FlatTreeNode[]; readonly rows: readonly ExplorerFlatRow[] } {
  const nodes: FlatTreeNode[] = [];
  const rows: ExplorerFlatRow[] = [];

  const visitDir = (dirPath: string, depth: number): void => {
    const entries = snapshot.entriesByDir.get(dirPath);
    const isLoading = snapshot.loadingDirs.has(dirPath);
    const isFailed = snapshot.failedDirs.has(dirPath);

    if (entries && entries.length > 0) {
      for (const entry of entries) {
        const path = normalizeDirPath(entry.relPath);
        const isDir = entry.isDir;
        const isExpanded = isDir && snapshot.expandedPaths.has(path);
        const childEntries = isDir ? snapshot.entriesByDir.get(path) : undefined;
        const hasChildren = isDir ? childEntries === undefined || childEntries.length > 0 : false;
        const gitStatus = isDir ? undefined : gitFlagByPath.get(path);
        const node: FlatTreeNode = {
          path,
          name: entry.name,
          kind: isDir ? 'dir' : 'file',
          depth,
          isExpanded,
          isLoading: isDir && snapshot.loadingDirs.has(path),
          hasChildren,
          ...(gitStatus ? { gitStatus } : {}),
          sizeBytes: entry.sizeBytes,
          parentPath: dirPath,
          ...(isDir && changedDirs.has(path) ? { hasChangedDescendant: true } : {}),
        };
        nodes.push(node);
        rows.push({ rowKind: 'node', key: `node:${path}`, node });
        if (isExpanded) {
          visitDir(path, depth + 1);
        }
      }
    } else if (isLoading) {
      rows.push({
        rowKind: 'loading',
        key: `loading:${dirPath}`,
        dirPath,
        depth,
      });
    } else if (isFailed) {
      rows.push({
        rowKind: 'error',
        key: `error:${dirPath}`,
        dirPath,
        depth,
      });
    } else if (entries !== undefined && entries.length === 0) {
      rows.push({
        rowKind: 'empty',
        key: `empty:${dirPath}`,
        dirPath,
        depth,
      });
    }
  };

  visitDir('', 0);
  return { nodes, rows };
}

/** Reactive per-workspace directory cache with retained collapsed branches, in-flight dedupe, and lookahead hydration. */
export interface DirectoryCacheStore {
  /** Reactive snapshot for `rootPath` (re-triggers memos/effects on mutations). */
  snapshot(rootPath: string): WorkspaceDirectorySnapshot;
  /** Returns cached entries synchronously without subscribing (0ms lookup). */
  peekEntries(rootPath: string, dirPath: string): readonly ExplorerEntry[] | undefined;
  /** True when `dirPath` is cached and did not fail. */
  hasCached(rootPath: string, dirPath: string): boolean;
  /** True when `dirPath` currently has an in-flight IPC listing. */
  isInFlight(rootPath: string, dirPath: string): boolean;
  /** All cached entries across every loaded directory of `rootPath` (for search). */
  allCachedEntries(rootPath: string): readonly ExplorerEntry[];
  /**
   * Fetches `dirPath` (deduplicated against `inFlight`), hydrating both `dirPath` and any
   * depth-2 `childrenByDir` lookahead entries in a single reactive update. A visible call that
   * joins a pending silent prefetch promotes it: loading shows at once and a failure is shown.
   */
  fetchDir(
    rootPath: string,
    dirPath: string,
    fetcher: ExplorerDirFetcher,
    options?: { readonly depth?: 1 | 2; readonly force?: boolean; readonly silent?: boolean },
  ): Promise<readonly ExplorerEntry[] | null>;
  /** Speculatively prefetches `dirPath` (`depth: 2`) if uncached and not already in flight. */
  prefetchDir(
    rootPath: string,
    dirPath: string,
    fetcher: ExplorerDirFetcher,
  ): Promise<readonly ExplorerEntry[] | null>;
  /**
   * Toggles expansion of `dirPath`. Collapsing NEVER evicts cached entries; expanding a cached
   * folder is a synchronous 0ms lookup without IPC (unless previously failed; a stale folder
   * shows its cached rows and refetches in the background).
   */
  toggleDir(rootPath: string, dirPath: string, fetcher: ExplorerDirFetcher): void;
  /** Expands `dirPath` if collapsed, fetching only if uncached, failed, or stale. */
  expandDir(rootPath: string, dirPath: string, fetcher: ExplorerDirFetcher): void;
  /** Collapses `dirPath` while retaining all cached children in memory. */
  collapseDir(rootPath: string, dirPath: string): void;
  /** Expands every directory in `chain` and fetches any missing/failed ones. */
  expandChain(rootPath: string, chain: readonly string[], fetcher: ExplorerDirFetcher): void;
  /** Collapses all expanded directories in `rootPath` while keeping the directory cache intact. */
  collapseAll(rootPath: string): void;
  /**
   * Watcher invalidation of ONLY `dirPath` (every other cached branch is kept). Listings that
   * started before the invalidation can no longer write `dirPath`, directly or through lookahead.
   * The root (`''`) and expanded folders keep their rows and refetch at once in the background;
   * a collapsed folder is evicted and lists again when expanded.
   */
  invalidateDir(
    rootPath: string,
    dirPath: string,
    fetcher?: ExplorerDirFetcher,
  ): Promise<readonly ExplorerEntry[] | null>;
  /**
   * Revalidates a workspace whose cache may be out of date (the worktree became active again or
   * the pane remounted): every cached folder is marked stale, and the root plus each expanded
   * folder refetch silently while their cached rows stay visible.
   */
  revalidate(rootPath: string, fetcher: ExplorerDirFetcher): Promise<void>;
  /** Bumps the workspace generation counter so any stale in-flight responses are discarded. */
  bumpGeneration(rootPath: string): void;
  /** Returns visible uncached depth-2 subdirectories under currently expanded folders for idle warming. */
  uncachedSubdirs(rootPath: string): readonly string[];
}

/**
 * @primitive createDirectoryCacheStore
 * @invariants
 * - Module-scoped/imperative store using `EXTERNAL_STORE_SIGNAL` + `syncFlush()` so reactive updates
 *   settle deterministically across Solid 2.0 dev/prod builds and survive pane collapses/tab switches.
 * - Collapsing a directory removes it from `expandedPaths` only; cached `entriesByDir` are never evicted.
 * - Deduplicates concurrent `fetchDir` / `prefetchDir` requests via per-workspace `inFlight` Map; a
 *   visible caller joining a silent prefetch promotes it (loading now, failure on settlement).
 * - Orders writes per directory: every listing takes a ticket from one increasing sequence, and a
 *   folder (requested or lookahead) is written only by a listing newer than both the one it shows
 *   and its latest `invalidateDir`. An older parent lookahead never overwrites a newer direct
 *   listing, and a pending listing never repopulates a folder invalidated after it started.
 * - Guards async completions with a per-workspace `generation` counter so mid-flight workspace switches
 *   discard stale responses cleanly.
 * @consumers `FileExplorerPane.tsx`
 */
export function createDirectoryCacheStore(): DirectoryCacheStore {
  const buckets = new Map<string, WorkspaceDirBucket>();
  const [version, rawSetVersion] = createSignal(0, EXTERNAL_STORE_SIGNAL);
  const bumpVersion = (): void => {
    syncFlush(() => rawSetVersion((v) => v + 1));
  };

  const getBucket = (rootPath: string): WorkspaceDirBucket => {
    let bucket = buckets.get(rootPath);
    if (!bucket) {
      bucket = {
        entriesByDir: new Map(),
        expandedPaths: new Set(),
        loadingDirs: new Set(),
        failedDirs: new Set(),
        inFlight: new Map(),
        writtenAt: new Map(),
        invalidatedAt: new Map(),
        staleDirs: new Set(),
        seq: 0,
        generation: 0,
      };
      buckets.set(rootPath, bucket);
    }
    return bucket;
  };

  /** True when a listing with `ticket` is newer than what `dirPath` shows and its invalidation. */
  const mayWrite = (bucket: WorkspaceDirBucket, dirPath: string, ticket: number): boolean =>
    ticket > (bucket.writtenAt.get(dirPath) ?? -1) &&
    ticket > (bucket.invalidatedAt.get(dirPath) ?? -1);

  const needsFetch = (bucket: WorkspaceDirBucket, dirPath: string): boolean =>
    !bucket.entriesByDir.has(dirPath) ||
    bucket.failedDirs.has(dirPath) ||
    bucket.staleDirs.has(dirPath);

  const fetchDir: DirectoryCacheStore['fetchDir'] = (rootPath, rawDir, fetcher, options) => {
    const dirPath = normalizeDirPath(rawDir);
    const bucket = getBucket(rootPath);
    const force = options?.force === true;
    const silent = options?.silent === true;
    const depth: 1 | 2 = options?.depth ?? 2;

    if (
      !force &&
      bucket.entriesByDir.has(dirPath) &&
      !bucket.failedDirs.has(dirPath) &&
      !bucket.staleDirs.has(dirPath)
    ) {
      return Promise.resolve(bucket.entriesByDir.get(dirPath) ?? []);
    }
    const existing = bucket.inFlight.get(dirPath);
    if (existing) {
      if (!silent && !existing.foreground) {
        // Promote the pending prefetch: the user is now waiting on it.
        existing.foreground = true;
        if (!bucket.entriesByDir.has(dirPath) || bucket.failedDirs.has(dirPath)) {
          bucket.loadingDirs.add(dirPath);
          bucket.failedDirs.delete(dirPath);
          bumpVersion();
        }
      }
      return existing.promise;
    }

    const startedGen = bucket.generation;
    bucket.seq += 1;
    const ticket = bucket.seq;
    // A visible fetch of a folder that already shows rows (a stale refresh) keeps them in place.
    const showsLoading =
      !silent && (!bucket.entriesByDir.has(dirPath) || bucket.failedDirs.has(dirPath));
    if (showsLoading) {
      bucket.loadingDirs.add(dirPath);
      bucket.failedDirs.delete(dirPath);
      bumpVersion();
    }

    let rawPromise: Promise<ExplorerDirFetchResult | null>;
    try {
      rawPromise = Promise.resolve(fetcher(dirPath, depth, silent ? { speculative: true } : {}));
    } catch {
      rawPromise = Promise.resolve(null);
    }

    const record: InFlightListing = {
      ticket,
      foreground: !silent,
      promise: rawPromise
        .catch(() => null)
        .then((result) => {
          if (bucket.inFlight.get(dirPath) === record) {
            bucket.inFlight.delete(dirPath);
          }
          if (bucket.generation !== startedGen) {
            return null;
          }
          let changed = false;
          // Loading belongs to whichever listing is still pending for this folder.
          if (!bucket.inFlight.has(dirPath) && bucket.loadingDirs.delete(dirPath)) changed = true;

          if (result === null) {
            if (record.foreground && mayWrite(bucket, dirPath, ticket)) {
              if (!bucket.inFlight.has(dirPath)) {
                bucket.failedDirs.add(dirPath);
                changed = true;
              }
            }
            if (changed) bumpVersion();
            return null;
          }

          const write = (dir: string, entries: readonly ExplorerEntry[]): void => {
            if (!mayWrite(bucket, dir, ticket)) return;
            bucket.entriesByDir.set(dir, entries);
            bucket.writtenAt.set(dir, ticket);
            bucket.failedDirs.delete(dir);
            bucket.staleDirs.delete(dir);
            changed = true;
          };
          write(dirPath, result.entries);
          if (result.childrenByDir) {
            for (const [subDir, subEntries] of Object.entries(result.childrenByDir)) {
              const normSub = normalizeDirPath(subDir);
              if (!normSub || normSub === dirPath) continue;
              write(normSub, subEntries);
            }
          }
          if (changed) bumpVersion();
          return bucket.entriesByDir.get(dirPath) ?? null;
        }),
    };

    bucket.inFlight.set(dirPath, record);
    return record.promise;
  };

  const prefetchDir: DirectoryCacheStore['prefetchDir'] = (rootPath, rawDir, fetcher) => {
    const dirPath = normalizeDirPath(rawDir);
    const bucket = getBucket(rootPath);
    if (bucket.entriesByDir.has(dirPath) && !bucket.failedDirs.has(dirPath)) {
      return Promise.resolve(bucket.entriesByDir.get(dirPath) ?? []);
    }
    const pending = bucket.inFlight.get(dirPath);
    if (pending) return pending.promise;
    return fetchDir(rootPath, dirPath, fetcher, { depth: 2, silent: true });
  };

  const expandDir: DirectoryCacheStore['expandDir'] = (rootPath, rawDir, fetcher) => {
    const dirPath = normalizeDirPath(rawDir);
    const bucket = getBucket(rootPath);
    const alreadyExpanded = bucket.expandedPaths.has(dirPath);
    if (!alreadyExpanded) {
      bucket.expandedPaths.add(dirPath);
      bumpVersion();
    }
    if (needsFetch(bucket, dirPath)) {
      void fetchDir(rootPath, dirPath, fetcher, { depth: 2 });
    }
  };

  const collapseDir: DirectoryCacheStore['collapseDir'] = (rootPath, rawDir) => {
    const dirPath = normalizeDirPath(rawDir);
    const bucket = getBucket(rootPath);
    if (bucket.expandedPaths.delete(dirPath)) {
      bumpVersion();
    }
  };

  return {
    snapshot(rootPath) {
      const v = version();
      const bucket = getBucket(rootPath);
      return {
        entriesByDir: bucket.entriesByDir,
        expandedPaths: bucket.expandedPaths,
        loadingDirs: bucket.loadingDirs,
        failedDirs: bucket.failedDirs,
        version: v,
      };
    },
    peekEntries(rootPath, rawDir) {
      return getBucket(rootPath).entriesByDir.get(normalizeDirPath(rawDir));
    },
    hasCached(rootPath, rawDir) {
      const dirPath = normalizeDirPath(rawDir);
      const bucket = getBucket(rootPath);
      return bucket.entriesByDir.has(dirPath) && !bucket.failedDirs.has(dirPath);
    },
    isInFlight(rootPath, rawDir) {
      return getBucket(rootPath).inFlight.has(normalizeDirPath(rawDir));
    },
    allCachedEntries(rootPath) {
      version();
      const bucket = getBucket(rootPath);
      const seen = new Set<string>();
      const out: ExplorerEntry[] = [];
      for (const list of bucket.entriesByDir.values()) {
        for (const entry of list) {
          if (seen.has(entry.relPath)) continue;
          seen.add(entry.relPath);
          out.push(entry);
        }
      }
      return out;
    },
    fetchDir,
    prefetchDir,
    toggleDir(rootPath, rawDir, fetcher) {
      const dirPath = normalizeDirPath(rawDir);
      const bucket = getBucket(rootPath);
      if (bucket.expandedPaths.has(dirPath)) {
        collapseDir(rootPath, dirPath);
      } else {
        expandDir(rootPath, dirPath, fetcher);
      }
    },
    expandDir,
    collapseDir,
    expandChain(rootPath, chain, fetcher) {
      const bucket = getBucket(rootPath);
      let changed = false;
      const toFetch: string[] = [];
      for (const raw of chain) {
        const dirPath = normalizeDirPath(raw);
        if (!dirPath) continue;
        if (!bucket.expandedPaths.has(dirPath)) {
          bucket.expandedPaths.add(dirPath);
          changed = true;
        }
        if (needsFetch(bucket, dirPath)) {
          toFetch.push(dirPath);
        }
      }
      if (changed) bumpVersion();
      for (const dirPath of toFetch) {
        void fetchDir(rootPath, dirPath, fetcher, { depth: 2 });
      }
    },
    collapseAll(rootPath) {
      const bucket = getBucket(rootPath);
      if (bucket.expandedPaths.size > 0) {
        bucket.expandedPaths.clear();
        bumpVersion();
      }
    },
    invalidateDir(rootPath, rawDir, fetcher) {
      const dirPath = normalizeDirPath(rawDir);
      const bucket = getBucket(rootPath);
      bucket.seq += 1;
      bucket.invalidatedAt.set(dirPath, bucket.seq);
      // The pending listing read the folder before the change; later callers must not join it.
      const pending = bucket.inFlight.get(dirPath);
      if (pending) bucket.inFlight.delete(dirPath);
      const visible = dirPath === '' || bucket.expandedPaths.has(dirPath);
      let changed = bucket.failedDirs.delete(dirPath);
      if (visible && bucket.entriesByDir.has(dirPath)) {
        bucket.staleDirs.add(dirPath);
      } else {
        if (bucket.entriesByDir.delete(dirPath)) changed = true;
        bucket.writtenAt.delete(dirPath);
        bucket.staleDirs.delete(dirPath);
      }
      if (changed) bumpVersion();
      if (fetcher && visible) {
        return fetchDir(rootPath, dirPath, fetcher, {
          depth: 2,
          force: true,
          // Rows stay visible, so a refresh needs no loading row; a pending visible caller's
          // listing is replaced, so it keeps reporting failure.
          silent: pending ? !pending.foreground : bucket.entriesByDir.has(dirPath),
        });
      }
      return Promise.resolve(null);
    },
    async revalidate(rootPath, fetcher) {
      const bucket = getBucket(rootPath);
      if (bucket.entriesByDir.size === 0) return;
      for (const dirPath of bucket.entriesByDir.keys()) bucket.staleDirs.add(dirPath);
      const targets = ['', ...[...bucket.expandedPaths].filter((p) => p !== '')];
      await Promise.all(
        targets.map((dirPath) =>
          fetchDir(rootPath, dirPath, fetcher, { depth: 2, force: true, silent: true }),
        ),
      );
    },
    bumpGeneration(rootPath) {
      const bucket = getBucket(rootPath);
      bucket.generation += 1;
      bucket.inFlight.clear();
      bucket.loadingDirs.clear();
    },
    uncachedSubdirs(rootPath) {
      const bucket = getBucket(rootPath);
      const targets: string[] = [];
      const inspect = (dirPath: string): void => {
        const entries = bucket.entriesByDir.get(dirPath);
        if (!entries) return;
        for (const entry of entries) {
          if (!entry.isDir) continue;
          const childPath = normalizeDirPath(entry.relPath);
          if (!bucket.entriesByDir.has(childPath) && !bucket.inFlight.has(childPath)) {
            targets.push(childPath);
          } else if (bucket.expandedPaths.has(childPath)) {
            inspect(childPath);
          }
        }
      };
      inspect('');
      return targets;
    },
  };
}

const SESSION_CACHES = new WeakMap<object, DirectoryCacheStore>();

/**
 * Returns the persistent per-session `DirectoryCacheStore` so collapsed/expanded trees and
 * cached directories survive tab switches and pane collapses without leaking across test sessions.
 */
export function getDirectoryCacheForSession(session: object): DirectoryCacheStore {
  let store = SESSION_CACHES.get(session);
  if (!store) {
    store = createDirectoryCacheStore();
    SESSION_CACHES.set(session, store);
  }
  return store;
}
