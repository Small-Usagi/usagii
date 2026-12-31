import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, within } from '@solidjs/testing-library';
import { GitBranchPicker } from '../src/pages/GitBranchPicker';
import { ErrorBoundaryCard } from '../src/primitives';

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

function mount() {
  const calls: string[] = [];
  const anchor = document.createElement('button');
  document.body.append(anchor);
  render(() => (
    <GitBranchPicker
      open
      onClose={() => calls.push('close')}
      anchorEl={() => anchor}
      current="main"
      recent={['main']}
      branches={['main', 'feat/a', 'feat/away']}
      worktrees={[
        { path: 'C:/repo', branch: 'main', headOid: '1', isMain: true },
        { path: 'C:/repo-away', branch: 'feat/away', headOid: '2', isMain: false },
      ]}
      activePath={'C:\\repo'}
      onCheckout={(branch) => calls.push(`checkout ${branch}`)}
      onOpenWorktree={(path) => calls.push(`open ${path}`)}
      onCreate={(branch) => calls.push(`create ${branch}`)}
    />
  ));
  return { view: within(document.body), calls };
}

describe('GitBranchPicker', () => {
  test('a branch open in another folder opens that folder instead of being checked out', async () => {
    const { view, calls } = mount();
    await settle();
    expect(view.getAllByRole('option', { hidden: true }).map((row) => row.textContent)).toEqual([
      'main',
      'feat/away',
      'feat/a',
    ]);
    fireEvent.pointerDown(view.getByRole('option', { hidden: true, name: 'feat/away' }));
    fireEvent.pointerDown(view.getByRole('option', { hidden: true, name: 'feat/a' }));
    expect(calls).toEqual(['open C:/repo-away', 'checkout feat/a']);
  });

  test('searches with the keyboard and keeps New branch outside the scrolling list', async () => {
    const { view, calls } = mount();
    await settle();
    const search = view.getByRole('combobox', { hidden: true });
    fireEvent.input(search, { target: { value: 'feat/a' } });
    await settle();
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(calls).toHaveLength(1);
    fireEvent.input(search, { target: { value: 'zzz' } });
    await settle();
    expect(view.queryAllByRole('option', { hidden: true })).toEqual([]);
    const add = view.getByRole('button', { hidden: true, name: 'New branch...' });
    expect(view.getByRole('listbox', { hidden: true }).contains(add)).toBe(false);
    fireEvent.click(add);
    await settle();
    fireEvent.input(view.getByLabelText('New branch name'), { target: { value: ' feat/new ' } });
    await settle();
    fireEvent.click(view.getByRole('button', { hidden: true, name: 'Create branch' }));
    expect(calls.at(-1)).toBe('create feat/new');
  });
});

test('a crashed surface says what failed, hides the technical text and tries again', async () => {
  let broken = true;
  const Page = () => {
    if (broken) throw new Error('no context above');
    return <p>Loaded</p>;
  };
  const view = render(() => (
    <ErrorBoundaryCard name="Settings" layout="surface">
      <Page />
    </ErrorBoundaryCard>
  ));
  await settle();
  expect(view.getByRole('heading').textContent).toBe("Settings couldn't open");
  const details = view.getByRole('button', { name: 'Show details' });
  expect(details.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(details);
  await settle();
  expect(view.getByRole('button', { name: 'Hide details' })).toBeTruthy();
  expect(view.getByText('no context above')).toBeTruthy();
  broken = false;
  fireEvent.click(view.getByRole('button', { name: 'Try again' }));
  await settle();
  expect(view.getByText('Loaded')).toBeTruthy();
});
