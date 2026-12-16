import { afterEach, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
import { CommitGraph, inlineRefLabel } from '../src/primitives/display/CommitGraph';

afterEach(cleanup);

test('renders multi-lane bezier commit graph with branch ref pills and click callback', () => {
  let clicked = '';
  const view = render(() => (
    <CommitGraph
      title="feat/fluid-reasoning"
      items={[
        {
          id: 'aaaa1111',
          shortId: 'aaaa111',
          title: 'Merge branch',
          author: 'Alice',
          timeLabel: 'now',
          parents: ['bbbb2222', 'cccc3333'],
          refs: ['feat/fluid-reasoning'],
        },
        {
          id: 'bbbb2222',
          shortId: 'bbbb222',
          title: 'Mainline fix',
          author: 'Main',
          timeLabel: '5m',
          parents: ['dddd4444'],
          refs: ['main'],
        },
        {
          id: 'cccc3333',
          shortId: 'cccc333',
          title: 'Feature commit',
          author: 'Alice',
          timeLabel: '10m',
          parents: ['dddd4444'],
        },
        {
          id: 'dddd4444',
          shortId: 'dddd444',
          title: 'Base commit',
          author: 'Main',
          timeLabel: '1h',
        },
      ]}
      onSelectCommit={(id) => {
        clicked = id;
      }}
    />
  ));

  expect(view.container.querySelectorAll('.ura-cg-node').length).toBe(4);
  expect(view.container.querySelectorAll('.ura-cg-edge').length).toBe(4);
  expect(view.container.querySelectorAll('.ura-cg-ref').length).toBe(2);

  fireEvent.click(view.getByText('Feature commit'));
  expect(clicked).toBe('cccc3333');
});

test('compact mode hides author column for narrow inspector surfaces', () => {
  const view = render(() => (
    <CommitGraph
      compact
      items={[
        {
          id: '1111aaaa',
          shortId: '1111aaa',
          title: 'Compact row',
          author: 'Alice',
          timeLabel: '2m',
        },
      ]}
    />
  ));

  expect(view.container.querySelector('.ura-cg-card')?.getAttribute('data-compact')).toBe('true');
  expect(view.container.querySelector('.ura-cg-author')).toBeNull();
  expect(view.getByText('Compact row')).toBeTruthy();
  expect(view.queryByRole('button')).toBeNull();
});

test('deduplicates redundant remote-tracking refs and caps compact refs to one pill', () => {
  const view = render(() => (
    <CommitGraph
      compact
      items={[
        {
          id: '1111aaaa',
          shortId: '1111aaa',
          title: 'Merge branch fix',
          author: 'Alice',
          timeLabel: '3m',
          refs: ['main', 'origin/main'],
        },
        {
          id: '2222bbbb',
          shortId: '2222bbb',
          title: 'Remote only commit',
          author: 'Alice',
          timeLabel: '10m',
          refs: ['origin/release'],
        },
        {
          id: '3333cccc',
          shortId: '3333ccc',
          title: 'Multi-branch commit',
          author: 'Alice',
          timeLabel: '15m',
          refs: ['feat/one', 'feat/two'],
        },
      ]}
    />
  ));

  const rows = view.container.querySelectorAll('.ura-cg-row');
  expect(rows[0]?.querySelectorAll('.ura-cg-ref').length).toBe(1);
  expect(rows[0]?.querySelector('.ura-cg-ref')?.textContent).toBe('main');
  expect(rows[0]?.getAttribute('title')).toBeNull();

  expect(rows[1]?.querySelectorAll('.ura-cg-ref').length).toBe(1);
  expect(rows[1]?.querySelector('.ura-cg-ref')?.textContent).toBe('origin/release');

  expect(rows[2]?.querySelectorAll('.ura-cg-ref').length).toBe(1);
  expect(rows[2]?.querySelector('.ura-cg-ref')?.textContent).toBe('feat/one');
});

test('inline branch tags keep the last part of the name, up to 8 characters', () => {
  expect(inlineRefLabel('feat/composer-redesign')).toBe('composer…');
  expect(inlineRefLabel('dev')).toBe('dev');
  expect(inlineRefLabel('fix/menus')).toBe('menus');
  expect(inlineRefLabel('origin/release')).toBe('release');
  expect(inlineRefLabel('abcdefgh')).toBe('abcdefgh');
});

test('hovering a row opens a commit card with the subject, every ref and the stats', async () => {
  const view = render(() => (
    <CommitGraph
      variant="inline"
      compact
      items={[
        {
          id: 'c1',
          shortId: 'abc1234',
          title: 'feat(ui): plan dock above the composer',
          author: 'Sam',
          timeLabel: '2h',
          refs: ['feat/composer-redesign', 'origin/feat/composer-redesign'],
          additions: 12,
          deletions: 3,
          filesChanged: 2,
        },
      ]}
    />
  ));
  const row = view.container.querySelector('.ura-cg-row') as HTMLElement;
  expect(row.getAttribute('title')).toBeNull();
  fireEvent.pointerEnter(row);
  await new Promise((resolve) => setTimeout(resolve, 400));
  const card = document.querySelector('.ura-cg-hover') as HTMLElement;
  expect(card).toBeTruthy();
  expect(card.textContent).toContain('feat(ui): plan dock above the composer');
  expect(card.textContent).toContain('feat/composer-redesign');
  expect(card.textContent).toContain('+12');
  expect(card.textContent).toContain('2 files');
  expect(row.getAttribute('aria-describedby')).toBe(card.closest('[role="tooltip"]')?.id ?? null);
  // One shared card glides from row to row instead of jumping.
  expect(card.closest('[role="tooltip"]')?.getAttribute('data-glide')).toBe('true');
  fireEvent.pointerLeave(row);
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(row.getAttribute('aria-describedby')).toBeNull();
});

test('a row with no commit (uncommitted changes) is one line and opens no hover card', async () => {
  const view = render(() => (
    <CommitGraph
      variant="inline"
      compact
      shaAtEnd
      items={[
        {
          id: 'uncommitted',
          shortId: '',
          title: '2 uncommitted files',
          author: '',
          timeLabel: '',
          parents: ['aaaa1111'],
          tone: 'accent',
        },
        {
          id: 'aaaa1111',
          shortId: 'aaaa111',
          title: 'feat: a commit',
          author: 'Alice',
          timeLabel: '5m',
          parents: [],
        },
      ]}
      onSelectCommit={() => undefined}
    />
  ));
  const rows = view.container.querySelectorAll('.ura-cg-row');
  expect(rows[0]?.querySelector('.ura-cg-inline-bottom')).toBeNull();
  expect(rows[1]?.querySelector('.ura-cg-inline-bottom')).not.toBeNull();
  fireEvent.pointerEnter(rows[0] as HTMLElement);
  await new Promise((resolve) => setTimeout(resolve, 600));
  expect(document.querySelector('.ura-cg-hover')).toBeNull();
});

test('rows with a commit take keyboard focus even without a select handler', async () => {
  const view = render(() => (
    <CommitGraph
      variant="inline"
      compact
      items={[
        { id: 'c1', shortId: 'abc1234', title: 'one', author: 'Sam', timeLabel: '2h' },
        { id: 'u', shortId: '', title: '1 uncommitted file', author: '', timeLabel: '' },
      ]}
    />
  ));
  const rows = view.container.querySelectorAll<HTMLElement>('.ura-cg-row');
  expect(rows[0]?.tagName).toBe('DIV');
  expect(rows[0]?.getAttribute('tabindex')).toBe('0');
  expect(rows[1]?.getAttribute('tabindex')).toBeNull();
  fireEvent.focus(rows[0] as HTMLElement);
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(document.querySelector('.ura-cg-hover')?.textContent).toContain('one');
});

test('the hover card follows new commit data and closes when the commit is gone', async () => {
  const [items, setItems] = createSignal([
    { id: 'c1', shortId: 'abc1234', title: 'old subject', author: 'Sam', timeLabel: '2h' },
  ]);
  const view = render(() => <CommitGraph variant="inline" compact items={items()} />);
  const row = view.container.querySelector('.ura-cg-row') as HTMLElement;
  fireEvent.pointerEnter(row);
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(document.querySelector('.ura-cg-hover')?.textContent).toContain('old subject');
  setItems([
    { id: 'c1', shortId: 'abc1234', title: 'new subject', author: 'Sam', timeLabel: '3h' },
  ]);
  flush();
  expect(document.querySelector('.ura-cg-hover')?.textContent).toContain('new subject');
  setItems([{ id: 'c2', shortId: 'def5678', title: 'other', author: 'Sam', timeLabel: 'now' }]);
  flush();
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(document.querySelector('.ura-cg-hover')).toBeNull();
});
