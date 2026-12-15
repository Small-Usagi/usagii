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

describe('kit git changes pages', () => {
  test('documents the Changes pane and the Diff Walkthrough', () => {
    expect(gitChangesDocs.map((doc) => doc.id)).toEqual([
      'git-changes-pane',
      'diff-walkthrough-pane',
    ]);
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

  test('the Diff Walkthrough shows the unstaged files and reverts a hunk', async () => {
    const view = render(() => byId('diff-walkthrough-pane').playground());
    await waitFor(() => expect(view.getByText('3 files')).toBeTruthy());
    const reverts = await waitFor(() => {
      const buttons = view.getAllByRole('button', { name: /Revert/ });
      if (buttons.length < 3) throw new Error('hunks not loaded yet');
      return buttons;
    });
    const last = reverts.at(-1);
    if (!last) throw new Error('missing revert button');
    fireEvent.click(last);
    await waitFor(() => expect(view.getByText(`Reverted a hunk in ${DOCS}`)).toBeTruthy());
    await waitFor(() => expect(view.getByText('2 files')).toBeTruthy());
  });

  test('the empty example shows the no-changes state', () => {
    const example = byId('diff-walkthrough-pane').examples?.[0];
    if (!example) throw new Error('missing example');
    const view = render(() => example.render());
    expect(view.getByText('No changes to review')).toBeTruthy();
  });
});
