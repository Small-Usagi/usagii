import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import { explorerDocs } from '../src/dev/kit/docs/explorer';

afterEach(() => cleanup());

const entry = explorerDocs[0];
if (!entry) throw new Error('missing kit page file-explorer-pane');

describe('kit explorer page', () => {
  test('documents FileExplorerPane under layout', () => {
    expect(explorerDocs.map((doc) => doc.id)).toEqual(['file-explorer-pane']);
    expect(entry.section).toBe('layout');
  });

  test('the playground shows the tree beside the open file, and a click opens another file', async () => {
    const view = render(() => entry.playground());
    const preview = () => view.container.querySelector('[data-explorer-preview]');
    expect(preview()?.getAttribute('data-explorer-preview')).toBe('src/app.tsx');
    expect(view.container.querySelector('[data-explorer-mode="sidebar"]')).not.toBeNull();

    const index = view.container.querySelector('[data-explorer-entry="src/index.ts"]');
    if (!(index instanceof HTMLElement)) throw new Error('missing src/index.ts row');
    fireEvent.click(index);
    await waitFor(() =>
      expect(preview()?.getAttribute('data-explorer-preview')).toBe('src/index.ts'),
    );
  });

  test('a long folder batches its rows and the edited files carry git markers', async () => {
    const view = render(() => entry.playground());
    const up = view.getAllByRole('button', { name: 'Up folder' })[0];
    if (!up) throw new Error('missing Up folder button');
    fireEvent.click(up);
    await waitFor(() =>
      expect(view.container.querySelector('[data-explorer-entry="fixtures"]')).not.toBeNull(),
    );
    const readme = view.container.querySelector('[data-explorer-entry="README.md"]');
    expect(readme?.textContent).toContain('M');

    const fixtures = view.container.querySelector('[data-explorer-entry="fixtures"]');
    if (!(fixtures instanceof HTMLElement)) throw new Error('missing fixtures row');
    fireEvent.click(fixtures);
    await waitFor(() =>
      expect(
        view.container.querySelectorAll('[data-explorer-mode="sidebar"] [data-explorer-entry]')
          .length,
      ).toBe(50),
    );
  });
});
