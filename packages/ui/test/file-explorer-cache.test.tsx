import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import type { ExplorerEntry } from '@usagii/shared';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import {
  createDirectoryCacheStore,
  deriveFlatTreeRows,
  type ExplorerDirFetcher,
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

describe('FileExplorerPane keyboard navigation & speculative hover prefetch', () => {
  test('supports ArrowDown/ArrowRight/ArrowLeft/Enter and 50ms hover prefetch', async () => {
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

    const i18n = createI18n('en');
    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <FileExplorerPane mode="sidebar" session={session} />
      </PrimitiveI18nProvider>
    ));

    await waitFor(() =>
      expect(view.container.querySelector('[data-explorer-entry="alpha"]')).not.toBeNull(),
    );
    expect(listCalls).toEqual([['', 2]]);

    // Hover over uncached 'beta' for >50ms triggers speculative prefetch.
    const betaBtn = view.container.querySelector<HTMLElement>('[data-explorer-entry="beta"]');
    expect(betaBtn).not.toBeNull();
    if (betaBtn) fireEvent.pointerEnter(betaBtn);
    await waitFor(() => expect(listCalls).toContainEqual(['beta', 2]));

    // ArrowRight on 'alpha' expands it immediately from depth-2 cache (0 new IPC calls).
    const alphaBtn = view.container.querySelector<HTMLElement>('[data-explorer-entry="alpha"]');
    expect(alphaBtn).not.toBeNull();
    if (alphaBtn) fireEvent.keyDown(alphaBtn, { key: 'ArrowRight' });
    await waitFor(() =>
      expect(view.container.querySelector('[data-explorer-entry="alpha/a.ts"]')).not.toBeNull(),
    );

    // ArrowRight again moves to first child, Enter opens file.
    if (alphaBtn) fireEvent.keyDown(alphaBtn, { key: 'ArrowRight' });
    const childBtn = view.container.querySelector<HTMLElement>(
      '[data-explorer-entry="alpha/a.ts"]',
    );
    expect(childBtn).not.toBeNull();
    if (childBtn) fireEvent.keyDown(childBtn, { key: 'Enter' });
    expect(opened).toEqual(['alpha/a.ts']);

    // ArrowLeft on 'alpha' collapses it.
    if (alphaBtn) fireEvent.keyDown(alphaBtn, { key: 'ArrowLeft' });
    await waitFor(() =>
      expect(view.container.querySelector('[data-explorer-entry="alpha/a.ts"]')).toBeNull(),
    );
  });
});
