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

export type ExplorerDirFetcher = (
  dirPath: string,
  depth: 1 | 2,
) => Promise<ExplorerDirFetchResult | null>;

/** Read-only snapshot of one workspace's cached directory state for reactive derivation. */
export interface WorkspaceDirectorySnapshot {
  readonly entriesByDir: ReadonlyMap<string, readonly ExplorerEntry[]>;
  readonly expandedPaths: ReadonlySet<string>;
  readonly loadingDirs: ReadonlySet<string>;
  readonly failedDirs: ReadonlySet<string>;
  readonly version: number;
}

interface WorkspaceDirBucket {
  readonly entriesByDir: Map<string, readonly ExplorerEntry[]>;
  readonly expandedPaths: Set<string>;
  readonly loadingDirs: Set<string>;
  readonly failedDirs: Set<string>;
  readonly inFlight: Map<string, Promise<readonly ExplorerEntry[] | null>>;
  generation: number;
}

export function normalizeDirPath(relPath: string): string {
  const cleaned = relPath
    .trim()
    .replaceAll('\\', '/')
    .replace(/^\/+|\/+$/g, '');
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
   * depth-2 `childrenByDir` lookahead entries in a single reactive update.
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
   * folder is a synchronous 0ms lookup without IPC (unless previously failed).
   */
  toggleDir(rootPath: string, dirPath: string, fetcher: ExplorerDirFetcher): void;
  /** Expands `dirPath` if collapsed, fetching only if uncached or previously failed. */
  expandDir(rootPath: string, dirPath: string, fetcher: ExplorerDirFetcher): void;
  /** Collapses `dirPath` while retaining all cached children in memory. */
  collapseDir(rootPath: string, dirPath: string): void;
  /** Expands every directory in `chain` and fetches any missing/failed ones. */
  expandChain(rootPath: string, chain: readonly string[], fetcher: ExplorerDirFetcher): void;
  /** Collapses all expanded directories in `rootPath` while keeping the directory cache intact. */
  collapseAll(rootPath: string): void;
  /**
   * Watcher invalidation: evicts ONLY `dirPath` from `entriesByDir` (preserving all other cached
   * branches) and immediately re-fetches if `dirPath` is root (`''`) or currently expanded.
   */
  invalidateDir(
    rootPath: string,
    dirPath: string,
    fetcher?: ExplorerDirFetcher,
  ): Promise<readonly ExplorerEntry[] | null>;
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
 * - Deduplicates concurrent `fetchDir` / `prefetchDir` requests via per-workspace `inFlight` Map.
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
        generation: 0,
      };
      buckets.set(rootPath, bucket);
    }
    return bucket;
  };

  const fetchDir: DirectoryCacheStore['fetchDir'] = (rootPath, rawDir, fetcher, options) => {
    const dirPath = normalizeDirPath(rawDir);
    const bucket = getBucket(rootPath);
    const force = options?.force === true;
    const silent = options?.silent === true;
    const depth: 1 | 2 = options?.depth ?? 2;

    if (!force && bucket.entriesByDir.has(dirPath) && !bucket.failedDirs.has(dirPath)) {
      return Promise.resolve(bucket.entriesByDir.get(dirPath) ?? []);
    }
    const existing = bucket.inFlight.get(dirPath);
    if (existing) {
      return existing;
    }

    const startedGen = bucket.generation;
    if (!silent) {
      bucket.loadingDirs.add(dirPath);
      bucket.failedDirs.delete(dirPath);
      bumpVersion();
    }

    let rawPromise: Promise<ExplorerDirFetchResult | null>;
    try {
      rawPromise = Promise.resolve(fetcher(dirPath, depth));
    } catch {
      rawPromise = Promise.resolve(null);
    }

    const promise = rawPromise
      .catch(() => null)
      .then((result) => {
        if (bucket.inFlight.get(dirPath) === promise) {
          bucket.inFlight.delete(dirPath);
        }
        if (bucket.generation !== startedGen) {
          return null;
        }
        bucket.loadingDirs.delete(dirPath);
        if (result === null) {
          if (!silent) {
            bucket.failedDirs.add(dirPath);
            bumpVersion();
          }
          return null;
        }
        bucket.failedDirs.delete(dirPath);
        bucket.entriesByDir.set(dirPath, result.entries);
        if (result.childrenByDir) {
          for (const [subDir, subEntries] of Object.entries(result.childrenByDir)) {
            const normSub = normalizeDirPath(subDir);
            if (!normSub) continue;
            bucket.failedDirs.delete(normSub);
            bucket.entriesByDir.set(normSub, subEntries);
          }
        }
        bumpVersion();
        return result.entries;
      });

    bucket.inFlight.set(dirPath, promise);
    return promise;
  };

  const prefetchDir: DirectoryCacheStore['prefetchDir'] = (rootPath, rawDir, fetcher) => {
    const dirPath = normalizeDirPath(rawDir);
    const bucket = getBucket(rootPath);
    if (bucket.entriesByDir.has(dirPath) && !bucket.failedDirs.has(dirPath)) {
      return Promise.resolve(bucket.entriesByDir.get(dirPath) ?? []);
    }
    if (bucket.inFlight.has(dirPath)) {
      return bucket.inFlight.get(dirPath) ?? Promise.resolve(null);
    }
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
    if (!bucket.entriesByDir.has(dirPath) || bucket.failedDirs.has(dirPath)) {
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
        if (!bucket.entriesByDir.has(dirPath) || bucket.failedDirs.has(dirPath)) {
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
      const existed = bucket.entriesByDir.delete(dirPath);
      bucket.failedDirs.delete(dirPath);
      if (existed) {
        bumpVersion();
      }
      if (fetcher && (dirPath === '' || bucket.expandedPaths.has(dirPath))) {
        return fetchDir(rootPath, dirPath, fetcher, { depth: 2, force: true });
      }
      return Promise.resolve(null);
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
