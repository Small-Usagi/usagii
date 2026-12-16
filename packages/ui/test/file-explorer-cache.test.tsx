import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import type { ExplorerEntry } from '@usagii/shared';
import { createSignal, flush } from 'solid-js';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import {
  createDirectoryCacheStore,
  deriveFlatTreeRows,
  type ExplorerDirFetcher,
  type ExplorerDirFetchResult,
  normalizeDirPath,
} from '../src/features/explorer/directory-cache';
import { FileExplorerPane } from '../src/features/explorer/FileExplorerPane';
import { createI18n } from '../src/i18n/catalog';
import type { WorkspaceSession } from '../src/lib/workspace-session';

afterEach(() => cleanup());

const file = (relPath: string): ExplorerEntry => ({
  name: relPath.slice(relPath.lastIndexOf('/') + 1),
  relPath,
  isDir: false,
  sizeBytes: 42,
});
const dir = (relPath: string): ExplorerEntry => ({ ...file(relPath), isDir: true, sizeBytes: 0 });

describe('DirectoryCacheStore & flat tree derivation', () => {
  test('(a) flat tree derivation expands/collapses nested branches without evicting cached entries', async () => {
    const store = createDirectoryCacheStore();
    const calls: Array<[string, number]> = [];
    const fetcher: ExplorerDirFetcher = async (dirPath, depth) => {
      calls.push([dirPath, depth]);
      if (dirPath === '') {
        return {
          entries: [dir('src'), file('README.md')],
          childrenByDir: {
            src: [dir('src/components'), file('src/index.ts')],
          },
        };
      }
      if (dirPath === 'src/components') {
        return { entries: [file('src/components/Button.tsx')] };
      }
      return { entries: [] };
    };

    await store.fetchDir('/repo', '', fetcher, { depth: 2 });
    expect(calls).toEqual([['', 2]]);

    // Collapsed initially: only root entries visible.
    let flat = deriveFlatTreeRows(store.snapshot('/repo'));
    expect(flat.nodes.map((n) => `${n.depth}:${n.path}`)).toEqual(['0:src', '0:README.md']);

    // Expand 'src' -> already hydrated by depth-2 lookahead, so 0 new IPC calls!
    store.toggleDir('/repo', 'src', fetcher);
    expect(calls).toHaveLength(1);
    flat = deriveFlatTreeRows(store.snapshot('/repo'));
    expect(flat.nodes.map((n) => `${n.depth}:${n.path}`)).toEqual([
      '0:src',
      '1:src/components',
      '1:src/index.ts',
      '0:README.md',
    ]);

    // Expand nested 'src/components' -> fetches once.
    store.toggleDir('/repo', 'src/components', fetcher);
    await waitFor(() => expect(store.hasCached('/repo', 'src/components')).toBe(true));
    expect(calls).toEqual([
      ['', 2],
      ['src/components', 2],
    ]);
    flat = deriveFlatTreeRows(store.snapshot('/repo'));
    expect(flat.nodes.map((n) => `${n.depth}:${n.path}`)).toEqual([
      '0:src',
      '1:src/components',
      '2:src/components/Button.tsx',
      '1:src/index.ts',
      '0:README.md',
    ]);

    // Collapse 'src' -> hides nested rows, NEVER evicts cached entries!
    store.toggleDir('/repo', 'src', fetcher);
    flat = deriveFlatTreeRows(store.snapshot('/repo'));
    expect(flat.nodes.map((n) => `${n.depth}:${n.path}`)).toEqual(['0:src', '0:README.md']);
    expect(store.hasCached('/repo', 'src')).toBe(true);
    expect(store.hasCached('/repo', 'src/components')).toBe(true);

    // Re-expanding 'src' is a synchronous 0ms memory lookup with ZERO IPC calls!
    store.toggleDir('/repo', 'src', fetcher);
    expect(calls).toHaveLength(2);
    flat = deriveFlatTreeRows(store.snapshot('/repo'));
    expect(flat.nodes.map((n) => `${n.depth}:${n.path}`)).toEqual([
      '0:src',
      '1:src/components',
      '2:src/components/Button.tsx',
      '1:src/index.ts',
      '0:README.md',
    ]);
  });

  test('(b) deduplicates inFlight IPC on rapid hover prefetch + click', async () => {
    const store = createDirectoryCacheStore();
    let resolveSrc: ((entries: ExplorerEntry[]) => void) | undefined;
    let srcCalls = 0;

    const fetcher: ExplorerDirFetcher = (dirPath) => {
      if (dirPath === 'src') {
        srcCalls += 1;
        return new Promise((resolve) => {
          resolveSrc = (entries) => resolve({ entries });
        });
      }
      return Promise.resolve({ entries: [dir('src')] });
    };

    await store.fetchDir('/repo', '', fetcher, { depth: 1 });
    // Hover starts speculative prefetch.
    const hoverPromise = store.prefetchDir('/repo', 'src', fetcher);
    // Rapid second hover and immediate click while still in flight must share the same promise.
    const secondHover = store.prefetchDir('/repo', 'src', fetcher);
    store.toggleDir('/repo', 'src', fetcher);
    expect(srcCalls).toBe(1);
    expect(store.isInFlight('/repo', 'src')).toBe(true);

    resolveSrc?.([file('src/app.ts')]);
    await Promise.all([hoverPromise, secondHover]);
    expect(srcCalls).toBe(1);
    expect(store.peekEntries('/repo', 'src')?.map((e) => e.relPath)).toEqual(['src/app.ts']);
  });

  test('(c) depth-2 lookahead hydrates target directory and child subdirectories in one round-trip', async () => {
    const store = createDirectoryCacheStore();
    let ipcCalls = 0;
    const fetcher: ExplorerDirFetcher = async (dirPath) => {
      ipcCalls += 1;
      if (dirPath === '') {
        return {
          entries: [dir('packages'), dir('docs')],
          childrenByDir: {
            packages: [dir('packages/ui'), file('packages/README.md')],
            docs: [file('docs/PRIMITIVES.md')],
          },
        };
      }
      return { entries: [] };
    };

    await store.fetchDir('/repo', '', fetcher, { depth: 2 });
    expect(ipcCalls).toBe(1);
    expect(store.hasCached('/repo', 'packages')).toBe(true);
    expect(store.hasCached('/repo', 'docs')).toBe(true);

    // Expanding both folders needs 0 additional IPC calls.
    store.expandDir('/repo', 'packages', fetcher);
    store.expandDir('/repo', 'docs', fetcher);
    expect(ipcCalls).toBe(1);
    const flat = deriveFlatTreeRows(store.snapshot('/repo'));
    expect(flat.nodes.map((n) => n.path)).toEqual([
      'packages',
      'packages/ui',
      'packages/README.md',
      'docs',
      'docs/PRIMITIVES.md',
    ]);
  });

  test('(d) targeted watcher invalidation evicts only affected dir and refetches only when expanded', async () => {
    const store = createDirectoryCacheStore();
    let srcVersion = 1;
    const calls: string[] = [];
    const fetcher: ExplorerDirFetcher = async (dirPath) => {
      calls.push(dirPath);
      if (dirPath === '') {
        return {
          entries: [dir('src'), dir('docs')],
          childrenByDir: {
            src: [file(`src/v${srcVersion}.ts`)],
            docs: [file('docs/guide.md')],
          },
        };
      }
      if (dirPath === 'src') {
        return { entries: [file(`src/v${srcVersion}.ts`)] };
      }
      if (dirPath === 'docs') {
        return { entries: [file('docs/guide-v2.md')] };
      }
      return { entries: [] };
    };

    await store.fetchDir('/repo', '', fetcher, { depth: 2 });
    store.expandDir('/repo', 'src', fetcher);
    // 'docs' stays collapsed.
    calls.length = 0;

    // Watcher reports change in collapsed 'docs': evicted from cache, NOT re-fetched yet.
    await store.invalidateDir('/repo', 'docs', fetcher);
    expect(store.hasCached('/repo', 'docs')).toBe(false);
    expect(store.hasCached('/repo', 'src')).toBe(true);
    expect(calls).toEqual([]);

    // Watcher reports change in expanded 'src': evicted and immediately re-fetched.
    srcVersion = 2;
    await store.invalidateDir('/repo', 'src', fetcher);
    expect(calls).toEqual(['src']);
    expect(store.peekEntries('/repo', 'src')?.map((e) => e.relPath)).toEqual(['src/v2.ts']);
  });
});

/** A listing the test settles by hand. */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('DirectoryCacheStore write ordering, invalidation and promotion', () => {
  test('an older parent lookahead never overwrites a newer direct child listing', async () => {
    const store = createDirectoryCacheStore();
    const rootListing = deferred<ExplorerDirFetchResult | null>();
    const fetcher: ExplorerDirFetcher = (dirPath) =>
      dirPath === '' ? rootListing.promise : Promise.resolve({ entries: [file('src/new.ts')] });

    const root = store.fetchDir('/repo', '', fetcher, { depth: 2 });
    await store.fetchDir('/repo', 'src', fetcher, { depth: 1 });
    expect(store.peekEntries('/repo', 'src')?.map((e) => e.relPath)).toEqual(['src/new.ts']);

    rootListing.resolve({
      entries: [dir('src')],
      childrenByDir: { src: [file('src/old.ts')] },
    });
    await root;
    expect(store.peekEntries('/repo', '')?.map((e) => e.relPath)).toEqual(['src']);
    expect(store.peekEntries('/repo', 'src')?.map((e) => e.relPath)).toEqual(['src/new.ts']);
  });

  test('a pending listing never repopulates a folder invalidated after it started', async () => {
    const store = createDirectoryCacheStore();
    const listings: Array<ReturnType<typeof deferred<ExplorerDirFetchResult | null>>> = [];
    const fetcher: ExplorerDirFetcher = (dirPath) => {
      if (dirPath === '') {
        return Promise.resolve({ entries: [dir('src'), dir('docs')] });
      }
      const next = deferred<ExplorerDirFetchResult | null>();
      listings.push(next);
      return next.promise;
    };
    await store.fetchDir('/repo', '', fetcher, { depth: 1 });

    // Collapsed folder: the pre-change listing is discarded, the folder stays uncached.
    const stale = store.prefetchDir('/repo', 'docs', fetcher);
    await store.invalidateDir('/repo', 'docs', fetcher);
    listings[0]?.resolve({ entries: [file('docs/old.md')] });
    await stale;
    expect(store.hasCached('/repo', 'docs')).toBe(false);

    // Expanded folder: invalidation starts a fresh listing instead of joining the old one.
    store.expandDir('/repo', 'src', fetcher);
    expect(listings).toHaveLength(2);
    const fresh = store.invalidateDir('/repo', 'src', fetcher);
    expect(listings).toHaveLength(3);
    listings[2]?.resolve({ entries: [file('src/added.ts'), file('src/a.ts')] });
    await fresh;
    listings[1]?.resolve({ entries: [file('src/a.ts')] });
    await Promise.resolve();
    await Promise.resolve();
    expect(store.peekEntries('/repo', 'src')?.map((e) => e.relPath)).toEqual([
      'src/added.ts',
      'src/a.ts',
    ]);
    expect(store.snapshot('/repo').loadingDirs.has('src')).toBe(false);
  });

  test('expanding a folder joins its pending prefetch and promotes it to visible loading and failure', async () => {
    const store = createDirectoryCacheStore();
    const options: Array<{ readonly speculative?: boolean } | undefined> = [];
    let pending = deferred<ExplorerDirFetchResult | null>();
    let calls = 0;
    const fetcher: ExplorerDirFetcher = (dirPath, _depth, opts) => {
      if (dirPath === '') return Promise.resolve({ entries: [dir('beta'), dir('gamma')] });
      calls += 1;
      options.push(opts);
      return pending.promise;
    };
    await store.fetchDir('/repo', '', fetcher, { depth: 1 });

    // A prefetch nobody opens fails quietly.
    const quiet = store.prefetchDir('/repo', 'gamma', fetcher);
    expect(options[0]).toEqual({ speculative: true });
    expect(store.snapshot('/repo').loadingDirs.has('gamma')).toBe(false);
    pending.resolve(null);
    await quiet;
    expect(store.snapshot('/repo').failedDirs.has('gamma')).toBe(false);

    pending = deferred<ExplorerDirFetchResult | null>();
    const hover = store.prefetchDir('/repo', 'beta', fetcher);
    store.expandDir('/repo', 'beta', fetcher);
    expect(calls).toBe(2);
    expect(store.snapshot('/repo').loadingDirs.has('beta')).toBe(true);
    pending.resolve(null);
    await hover;
    expect(store.snapshot('/repo').loadingDirs.has('beta')).toBe(false);
    expect(store.snapshot('/repo').failedDirs.has('beta')).toBe(true);
    const rows = deriveFlatTreeRows(store.snapshot('/repo')).rows;
    expect(rows.some((r) => r.rowKind === 'error' && r.dirPath === 'beta')).toBe(true);
  });

  test('revalidate keeps cached rows, refetches root and expanded folders, and marks the rest stale', async () => {
    const store = createDirectoryCacheStore();
    let version = 1;
    const calls: string[] = [];
    const fetcher: ExplorerDirFetcher = async (dirPath, _depth, opts) => {
      calls.push(`${dirPath}:${opts?.speculative === true}`);
      if (dirPath === '') {
        return {
          entries: [dir('src'), dir('lib'), file(`root-v${version}.md`)],
          childrenByDir: { lib: [dir('lib/deep')] },
        };
      }
      if (dirPath === 'src') return { entries: [file(`src/v${version}.ts`)] };
      return { entries: [file(`${dirPath}/v${version}.ts`)] };
    };
    await store.fetchDir('/repo', '', fetcher, { depth: 2 });
    store.expandDir('/repo', 'src', fetcher);
    await waitFor(() => expect(store.hasCached('/repo', 'src')).toBe(true));
    await store.fetchDir('/repo', 'lib/deep', fetcher);
    calls.length = 0;

    version = 2;
    const pending = store.revalidate('/repo', fetcher);
    // Rows stay visible while revalidating.
    expect(store.peekEntries('/repo', 'src')?.map((e) => e.relPath)).toEqual(['src/v1.ts']);
    expect(store.snapshot('/repo').loadingDirs.size).toBe(0);
    await pending;
    expect(calls.sort()).toEqual([':true', 'src:true']);
    expect(store.peekEntries('/repo', '')?.map((e) => e.relPath)).toContain('root-v2.md');
    expect(store.peekEntries('/repo', 'src')?.map((e) => e.relPath)).toEqual(['src/v2.ts']);

    // A collapsed cached folder nobody refreshed is stale: expanding it refetches in place.
    expect(store.peekEntries('/repo', 'lib/deep')?.map((e) => e.relPath)).toEqual([
      'lib/deep/v1.ts',
    ]);
    store.expandDir('/repo', 'lib', fetcher);
    store.expandDir('/repo', 'lib/deep', fetcher);
    await waitFor(() =>
      expect(store.peekEntries('/repo', 'lib/deep')?.map((e) => e.relPath)).toEqual([
        'lib/deep/v2.ts',
      ]),
    );
  });

  test('normalizeDirPath keeps names that end in spaces distinct', () => {
    expect(normalizeDirPath('report.txt ')).toBe('report.txt ');
    expect(normalizeDirPath('\\src\\a.ts/')).toBe('src/a.ts');
    expect(normalizeDirPath('.')).toBe('');
  });
});

interface IdleWindow {
  requestIdleCallback?: (cb: () => void) => number;
  cancelIdleCallback?: (id: number) => void;
}

/** Holds idle callbacks so idle warming cannot run unless the test flushes it. */
function holdIdleCallbacks(): { restore: () => void; pending: () => number } {
  const w = window as unknown as IdleWindow;
  const original = { request: w.requestIdleCallback, cancel: w.cancelIdleCallback };
  const queued = new Map<number, () => void>();
  let nextId = 1;
  w.requestIdleCallback = (cb) => {
    const id = nextId++;
    queued.set(id, cb);
    return id;
  };
  w.cancelIdleCallback = (id) => {
    queued.delete(id);
  };
  return {
    pending: () => queued.size,
    restore: () => {
      if (original.request) w.requestIdleCallback = original.request;
      else delete w.requestIdleCallback;
      if (original.cancel) w.cancelIdleCallback = original.cancel;
      else delete w.cancelIdleCallback;
    },
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function renderPane(session: WorkspaceSession) {
  const i18n = createI18n('en');
  return render(() => (
    <PrimitiveI18nProvider i18n={i18n}>
      <FileExplorerPane mode="sidebar" session={session} />
    </PrimitiveI18nProvider>
  ));
}

describe('FileExplorerPane keyboard navigation & speculative hover prefetch', () => {
  test('supports ArrowRight/ArrowDown/ArrowLeft/Enter focus movement and 50ms hover prefetch', async () => {
    const idle = holdIdleCallbacks();
    try {
      const opened: string[] = [];
      const listCalls: Array<[string, number]> = [];
      const session = {
        activeWorktreePath: () => '/repo',
        explorerRelPath: () => '',
        explorerEntries: () => [],
        previewFile: () => null,
        openExplorerDir: async () => {},
        openExplorerFile: async (rel: string) => {
          opened.push(rel);
          return true;
        },
        listExplorerDirWithLookahead: async (relPath: string, depth: 1 | 2 = 2) => {
          listCalls.push([relPath, depth]);
          if (relPath === '') {
            return {
              entries: [dir('alpha'), dir('beta'), file('index.ts')],
              childrenByDir: {
                alpha: [file('alpha/a.ts')],
              },
            };
          }
          if (relPath === 'beta') {
            return { entries: [file('beta/b.ts')] };
          }
          return { entries: [] };
        },
      } as unknown as WorkspaceSession;

      const view = renderPane(session);
      const row = (path: string) =>
        view.container.querySelector<HTMLElement>(`[data-explorer-entry="${path}"]`);
      const focusedEntry = () =>
        (document.activeElement as HTMLElement | null)?.getAttribute('data-explorer-entry') ?? null;

      await waitFor(() => expect(row('alpha')).not.toBeNull());
      expect(listCalls).toEqual([['', 2]]);
      // Idle warming is queued but held, so only the hover handler can list 'beta'.
      await waitFor(() => expect(idle.pending()).toBeGreaterThan(0));

      const betaBtn = row('beta');
      expect(betaBtn).not.toBeNull();
      if (betaBtn) fireEvent.pointerEnter(betaBtn);
      await sleep(20);
      expect(listCalls.filter(([rel]) => rel === 'beta')).toHaveLength(0);
      await sleep(60);
      expect(listCalls.filter(([rel]) => rel === 'beta')).toEqual([['beta', 2]]);

      // ArrowRight on 'alpha' expands it immediately from depth-2 cache (0 new IPC calls).
      const alphaBtn = row('alpha');
      expect(alphaBtn).not.toBeNull();
      if (alphaBtn) fireEvent.keyDown(alphaBtn, { key: 'ArrowRight' });
      await waitFor(() => expect(row('alpha/a.ts')).not.toBeNull());

      // ArrowRight again moves focus to the first child; Enter on the focused row opens it.
      const alphaAgain = row('alpha');
      if (alphaAgain) fireEvent.keyDown(alphaAgain, { key: 'ArrowRight' });
      await waitFor(() => expect(focusedEntry()).toBe('alpha/a.ts'));
      fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Enter' });
      expect(opened).toEqual(['alpha/a.ts']);

      // ArrowDown moves focus to the next row.
      fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'ArrowDown' });
      await waitFor(() => expect(focusedEntry()).toBe('beta'));

      // ArrowLeft on 'alpha' collapses it.
      const alphaLast = row('alpha');
      if (alphaLast) fireEvent.keyDown(alphaLast, { key: 'ArrowLeft' });
      await waitFor(() => expect(row('alpha/a.ts')).toBeNull());
    } finally {
      // Unmount first: the pane cancels its held idle task through the stubbed API.
      cleanup();
      idle.restore();
    }
  });

  test('the Tab stop falls back to the first mounted row when the remembered row is gone', async () => {
    const [root, setRoot] = createSignal('/one');
    const session = {
      activeWorktreePath: root,
      explorerRelPath: () => '',
      explorerEntries: () => [],
      previewFile: () => null,
      openExplorerDir: async () => {},
      openExplorerFile: async () => true,
      listExplorerDirWithLookahead: async (relPath: string) => {
        if (relPath !== '') return { entries: [] };
        return root() === '/one'
          ? { entries: [file('a.ts'), file('z.ts')] }
          : { entries: [file('b.ts')] };
      },
    } as unknown as WorkspaceSession;
    const view = renderPane(session);
    const row = (path: string) =>
      view.container.querySelector<HTMLElement>(`[data-explorer-entry="${path}"]`);

    await waitFor(() => expect(row('z.ts')).not.toBeNull());
    expect(row('a.ts')?.getAttribute('tabindex')).toBe('0');
    const z = row('z.ts');
    if (z) fireEvent.focus(z);
    await waitFor(() => expect(row('z.ts')?.getAttribute('tabindex')).toBe('0'));
    expect(row('a.ts')?.getAttribute('tabindex')).toBe('-1');

    // The remembered 'z.ts' does not exist in the other worktree: its first row takes the stop.
    setRoot('/two');
    flush();
    await waitFor(() => expect(row('b.ts')).not.toBeNull());
    expect(row('b.ts')?.getAttribute('tabindex')).toBe('0');
    expect(view.container.querySelectorAll('[role="treeitem"][tabindex="0"]').length).toBe(1);
  });

  test('returning to a cached worktree shows its rows at once and revalidates them', async () => {
    const [root, setRoot] = createSignal('/a');
    let aVersion = 1;
    const calls: string[] = [];
    const session = {
      activeWorktreePath: root,
      explorerRelPath: () => '',
      explorerEntries: () => [],
      previewFile: () => null,
      openExplorerDir: async () => {},
      openExplorerFile: async () => true,
      listExplorerDirWithLookahead: async (relPath: string) => {
        calls.push(`${root()}:${relPath}`);
        if (relPath !== '') return { entries: [] };
        return root() === '/a'
          ? { entries: [file(`a-v${aVersion}.ts`)] }
          : { entries: [file('b.ts')] };
      },
    } as unknown as WorkspaceSession;
    const view = renderPane(session);
    const row = (path: string) =>
      view.container.querySelector<HTMLElement>(`[data-explorer-entry="${path}"]`);

    await waitFor(() => expect(row('a-v1.ts')).not.toBeNull());
    setRoot('/b');
    flush();
    await waitFor(() => expect(row('b.ts')).not.toBeNull());

    // A file was added to /a while it was inactive.
    aVersion = 2;
    calls.length = 0;
    setRoot('/a');
    flush();
    expect(row('a-v1.ts')).not.toBeNull();
    await waitFor(() => expect(row('a-v2.ts')).not.toBeNull());
    expect(calls).toEqual(['/a:']);
  });

  test('engine watcher pushes refresh the affected cached folder', async () => {
    let version = 1;
    let notify: ((rootPath: string, relPath: string) => void) | undefined;
    let unsubscribed = false;
    const session = {
      activeWorktreePath: () => '/repo',
      explorerRelPath: () => '',
      explorerEntries: () => [],
      previewFile: () => null,
      openExplorerDir: async () => {},
      openExplorerFile: async () => true,
      onExplorerDirChanged: (listener: (rootPath: string, relPath: string) => void) => {
        notify = listener;
        return () => {
          unsubscribed = true;
        };
      },
      listExplorerDirWithLookahead: async (relPath: string) =>
        relPath === '' ? { entries: [file(`v${version}.ts`)] } : { entries: [] },
    } as unknown as WorkspaceSession;
    const view = renderPane(session);
    const row = (path: string) =>
      view.container.querySelector<HTMLElement>(`[data-explorer-entry="${path}"]`);

    await waitFor(() => expect(row('v1.ts')).not.toBeNull());
    version = 2;
    notify?.('/repo', '');
    await waitFor(() => expect(row('v2.ts')).not.toBeNull());
    expect(row('v1.ts')).toBeNull();
    view.unmount();
    expect(unsubscribed).toBe(true);
  });
});
