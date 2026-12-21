import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import { explorerDocs } from '../src/dev/kit/docs/explorer';

afterEach(() => cleanup());

const entry = explorerDocs[0];
if (!entry) throw new Error('missing kit page file-explorer-pane');

describe('kit explorer page', () => {
  test('documents FileExplorerPane under Workspace Panes', () => {
    expect(explorerDocs.map((doc) => doc.id)).toEqual(['file-explorer-pane']);
    expect(entry.section).toBe('workspace');
  });

  test('the playground shows the tree beside the open file, and a click opens another file', async () => {
    const view = render(() => entry.playground());
    const preview = () => view.container.querySelector('[data-explorer-preview]');
    expect(preview()?.getAttribute('data-explorer-preview')).toBe('src/app.tsx');
    expect(view.container.querySelector('[data-explorer-mode="sidebar"]')).not.toBeNull();

    await waitFor(() =>
      expect(view.container.querySelector('[data-explorer-entry="src/index.ts"]')).not.toBeNull(),
    );
    const index = view.container.querySelector('[data-explorer-entry="src/index.ts"]');
    if (!(index instanceof HTMLElement)) throw new Error('missing src/index.ts row');
    fireEvent.click(index);
    await waitFor(() =>
      expect(preview()?.getAttribute('data-explorer-preview')).toBe('src/index.ts'),
    );
  });

  test('the tree opens the folders above the open file and folders open in place', async () => {
    const view = render(() => entry.playground());
    const sidebar = () => view.container.querySelector('[data-explorer-mode="sidebar"]');
    // The open file is src/app.tsx, so src is open and its files show under it.
    await waitFor(() =>
      expect(sidebar()?.querySelector('[data-explorer-entry="src/index.ts"]')).not.toBeNull(),
    );
    const src = sidebar()?.querySelector('[data-explorer-entry="src"]');
    expect(src?.getAttribute('aria-expanded')).toBe('true');

    // README.md at the root is edited: it carries the M marker and its git colour.
    const readme = sidebar()?.querySelector('[data-explorer-entry="README.md"]');
    expect(readme?.getAttribute('data-git')).toBe('M');
    expect(readme?.textContent).toContain('M');

    // Opening a second folder keeps src open: several folders show at once.
    const fixtures = sidebar()?.querySelector('[data-explorer-entry="fixtures"]');
    if (!(fixtures instanceof HTMLElement)) throw new Error('missing fixtures row');
    fireEvent.click(fixtures);
    await waitFor(() => {
      const mountedFixtures =
        sidebar()?.querySelectorAll('[data-explorer-entry^="fixtures/"]').length ?? 0;
      expect(mountedFixtures).toBeGreaterThan(0);
      expect(mountedFixtures).toBeLessThan(72);
    });
    expect(src?.getAttribute('aria-expanded')).toBe('true');
    expect(sidebar()?.querySelector('[role="tree"]')).not.toBeNull();

    // Virtualised, not truncated: scrolling to the end mounts the last fixture row.
    expect(sidebar()?.querySelector('[data-explorer-entry="fixtures/case-72.json"]')).toBeNull();
    const viewport = sidebar()?.querySelector<HTMLElement>(
      '.ura-explorer-tree .ura-scrollbar-viewport',
    );
    if (!viewport) throw new Error('missing explorer viewport');
    viewport.scrollTop = 100_000;
    fireEvent.scroll(viewport);
    await waitFor(() =>
      expect(
        sidebar()?.querySelector('[data-explorer-entry="fixtures/case-72.json"]'),
      ).not.toBeNull(),
    );
  });

  test('searching lists matches from the open folders and collapse closes them all', async () => {
    const view = render(() => entry.playground());
    const sidebar = () => view.container.querySelector('[data-explorer-mode="sidebar"]');
    await waitFor(() =>
      expect(sidebar()?.querySelector('[data-explorer-entry="src/index.ts"]')).not.toBeNull(),
    );
    const search = sidebar()?.querySelector('input[type="search"]');
    if (!search) throw new Error('missing search');
    fireEvent.input(search, { target: { value: 'index' } });
    await waitFor(() =>
      expect(sidebar()?.querySelector('.ura-explorer-parent')?.textContent).toBe('src'),
    );

    fireEvent.input(search, { target: { value: '' } });
    const collapse = view.getAllByRole('button', { name: 'Collapse folders' })[0];
    if (!collapse) throw new Error('missing Collapse folders');
    fireEvent.click(collapse);
    await waitFor(() =>
      expect(
        sidebar()?.querySelector('[data-explorer-entry="src"]')?.getAttribute('aria-expanded'),
      ).toBe('false'),
    );
  });
});
