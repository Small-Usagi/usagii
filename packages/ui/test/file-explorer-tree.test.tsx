import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import type { ExplorerEntry } from '@usagii/shared';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import { ExplorerHeaderActions } from '../src/features/explorer/ExplorerHeaderActions';
import { FileExplorerPane } from '../src/features/explorer/FileExplorerPane';
import { createI18n } from '../src/i18n/catalog';
import { createSyncedSignal } from '../src/lib/sync-signal';
import type { WorkspaceSession } from '../src/lib/workspace-session';

afterEach(() => cleanup());

const file = (relPath: string): ExplorerEntry => ({
  name: relPath.slice(relPath.lastIndexOf('/') + 1),
  relPath,
  isDir: false,
  sizeBytes: 1,
});
const dir = (relPath: string): ExplorerEntry => ({ ...file(relPath), isDir: true });

type Lister = (relPath: string) => Promise<readonly ExplorerEntry[] | null>;

function makeSession(list: Lister, root: () => string | null = () => '/repo'): WorkspaceSession {
  return {
    activeWorktreePath: root,
    explorerRelPath: () => '',
    explorerEntries: () => [],
    previewFile: () => null,
    openExplorerDir: async () => {},
    openExplorerFile: async () => true,
    listExplorerDir: list,
  } as unknown as WorkspaceSession;
}

function renderPane(session: WorkspaceSession) {
  const i18n = createI18n('en');
  return render(() => (
    <PrimitiveI18nProvider i18n={i18n}>
      <ExplorerHeaderActions session={session} />
      <FileExplorerPane mode="sidebar" session={session} />
    </PrimitiveI18nProvider>
  ));
}

const row = (view: ReturnType<typeof renderPane>, relPath: string) =>
  view.container.querySelector<HTMLElement>(`[data-explorer-entry="${relPath}"]`);

describe('FileExplorerPane folder tree', () => {
  test("a listing that finishes for the old worktree doesn't replace the new one", async () => {
    const [root, setRoot] = createSyncedSignal<string | null>('/old');
    let releaseOld: ((entries: readonly ExplorerEntry[] | null) => void) | undefined;
    const view = renderPane(
      makeSession((relPath) => {
        if (root() === '/old') {
          return new Promise((resolve) => {
            releaseOld = resolve;
          });
        }
        return Promise.resolve(relPath === '' ? [file('new.ts')] : []);
      }, root),
    );
    setRoot('/new');
    await waitFor(() => expect(row(view, 'new.ts')).not.toBeNull());
    releaseOld?.(null);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(row(view, 'new.ts')).not.toBeNull();
    expect(view.container.textContent).not.toContain("Couldn't read this folder.");
  });

  test("a folder's icon and its arrow share one spot, and files have no arrow", async () => {
    const view = renderPane(
      makeSession((relPath) =>
        Promise.resolve(relPath === '' ? [dir('src'), file('index.ts')] : []),
      ),
    );
    await waitFor(() => expect(row(view, 'src')).not.toBeNull());
    const folderSwap = row(view, 'src')?.querySelector('.ura-explorer-swap');
    expect(folderSwap?.getAttribute('data-nest')).toBe('true');
    expect(folderSwap?.querySelector('.ura-explorer-swap-rest')).not.toBeNull();
    expect(folderSwap?.querySelector('.ura-explorer-swap-hover')).not.toBeNull();
    // No separate arrow column before the icon.
    expect(row(view, 'src')?.querySelectorAll('.ura-explorer-chevron').length).toBe(1);
    const fileSwap = row(view, 'index.ts')?.querySelector('.ura-explorer-swap');
    expect(fileSwap?.hasAttribute('data-nest')).toBe(false);
    expect(fileSwap?.querySelector('.ura-explorer-swap-hover')).toBeNull();
    expect(row(view, 'index.ts')?.querySelector('.ura-explorer-chevron')).toBeNull();
  });

  test('a folder that failed to load tries again when reopened, and the root has a retry row', async () => {
    let fail = true;
    const view = renderPane(
      makeSession(async (relPath) => {
        if (relPath === '') return fail ? null : [dir('src')];
        return fail ? null : [file('src/a.ts')];
      }),
    );
    await waitFor(() => expect(view.getByText("Couldn't read this folder.")).toBeTruthy());
    fail = false;
    fireEvent.click(view.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(row(view, 'src')).not.toBeNull());

    fail = true;
    fireEvent.click(row(view, 'src') as HTMLElement);
    await waitFor(() => expect(view.getAllByText("Couldn't read this folder.").length).toBe(1));
    fail = false;
    fireEvent.click(row(view, 'src') as HTMLElement);
    fireEvent.click(row(view, 'src') as HTMLElement);
    await waitFor(() => expect(row(view, 'src/a.ts')).not.toBeNull());
  });

  test('search results page past the first 50, and picking a folder opens the folders above it', async () => {
    const many = Array.from({ length: 72 }, (_, i) => file(`lib/item-${i}.ts`));
    const view = renderPane(
      makeSession(async (relPath) => {
        if (relPath === '') return [dir('lib'), dir('src')];
        if (relPath === 'lib') return many;
        if (relPath === 'src') return [dir('src/components')];
        return [file('src/components/button.tsx')];
      }),
    );
    await waitFor(() => expect(row(view, 'lib')).not.toBeNull());
    fireEvent.click(row(view, 'src') as HTMLElement);
    await waitFor(() => expect(row(view, 'src/components')).not.toBeNull());
    fireEvent.click(row(view, 'lib') as HTMLElement);
    await waitFor(() => expect(row(view, 'lib/item-0.ts')).not.toBeNull());

    const search = view.getByRole('searchbox');
    fireEvent.input(search, { target: { value: 'item' } });
    await waitFor(() =>
      expect(view.container.querySelectorAll('[data-explorer-entry^="lib/item-"]').length).toBe(50),
    );
    fireEvent.click(view.getByRole('button', { name: /Load 22 more/ }));
    await waitFor(() =>
      expect(view.container.querySelectorAll('[data-explorer-entry^="lib/item-"]').length).toBe(72),
    );

    // Collapse everything, then pick src/components from a search: src opens too.
    fireEvent.input(search, { target: { value: '' } });
    fireEvent.click(view.getByRole('button', { name: 'Collapse folders' }));
    fireEvent.input(search, { target: { value: 'components' } });
    await waitFor(() => expect(row(view, 'src/components')).not.toBeNull());
    fireEvent.click(row(view, 'src/components') as HTMLElement);
    await waitFor(() => expect(row(view, 'src')?.getAttribute('aria-expanded')).toBe('true'));
    expect(row(view, 'src/components')?.getAttribute('aria-expanded')).toBe('true');
  });
});
