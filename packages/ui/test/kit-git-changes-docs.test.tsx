import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor, within } from '@solidjs/testing-library';
import { gitChangesDocs } from '../src/dev/kit/docs/gitChanges';

afterEach(() => {
  cleanup();
});

const byId = (id: string) => {
  const entry = gitChangesDocs.find((doc) => doc.id === id);
  if (!entry) throw new Error(`missing kit page ${id}`);
  return entry;
};

const DOCS = 'docs/PRIMITIVES.md';
const CARD = 'packages/ui/src/features/inspector/ProjectDetailsCard.tsx';
const LOGO = 'packages/ui/src/assets/logo.png';

describe('kit git changes pages', () => {
  test('documents the Changes pane only', () => {
    expect(gitChangesDocs.map((doc) => doc.id)).toEqual(['git-changes-pane']);
    for (const doc of gitChangesDocs) {
      expect(doc.guidelines?.doUse.length ?? 0).toBeGreaterThan(0);
      expect(doc.props?.length ?? 0).toBeGreaterThan(0);
    }
  });

  test('the Changes pane lists the sample files and stages one', async () => {
    const view = render(() => byId('git-changes-pane').playground());
    const card = await waitFor(() => {
      const el = view.container.querySelector<HTMLElement>(`[data-diff-file="${DOCS}"]`);
      if (!el) throw new Error('docs file not listed yet');
      return el;
    });
    expect(view.container.querySelector(`[data-diff-file="${CARD}"]`)).toBeTruthy();
    expect(view.getByRole('button', { name: /Staged\s*1/ })).toBeTruthy();
    fireEvent.click(within(card).getByRole('button', { name: 'Stage file' }));
    await waitFor(() => expect(view.getByRole('button', { name: /Staged\s*2/ })).toBeTruthy());
    await waitFor(() =>
      expect(view.container.querySelector(`[data-diff-file="${DOCS}"]`)).toBeNull(),
    );
  });

  test('a binary file opens onto a note instead of an empty card', async () => {
    const view = render(() => byId('git-changes-pane').playground());
    const card = await waitFor(() => {
      const el = view.container.querySelector<HTMLElement>(`[data-diff-file="${LOGO}"]`);
      if (!el) throw new Error('picture not listed yet');
      return el;
    });
    // Each file card shows the same file-type icon as the explorer, not a letter badge.
    expect(card.querySelector('.ura-file-icon, .ura-file-ext-icon, svg')).toBeTruthy();
    fireEvent.click(within(card).getByRole('button', { name: /Toggle diff for/ }));
    await waitFor(() =>
      expect(card.textContent).toContain("Binary file, so there's no text diff to show."),
    );
    expect(card.getAttribute('data-open')).toBe('true');
    expect(card.querySelector('.ura-git-skeleton')).toBeNull();
  });

  test('the clean example shows the review empty state', async () => {
    const example = byId('git-changes-pane').examples?.[0];
    if (!example) throw new Error('missing example');
    const view = render(() => example.render());
    await waitFor(() => expect(view.getByText('No changes to review')).toBeTruthy());
    expect(view.getByText('No unstaged changes in the active worktree.')).toBeTruthy();
  });
});
