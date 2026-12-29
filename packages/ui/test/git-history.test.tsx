import './setup-dom';
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import type { GitCommitEntry, ProjectRecord } from '@usagii/shared';
import { GitHistoryPane } from '../src/features/git-history';
import { createI18n } from '../src/i18n/catalog';
import { createAsyncLru } from '../src/lib/async-lru';
import type { PayloadOf, WorkspaceSessionIpc } from '../src/lib/engine-ipc';
import { createNoopWorkspaceIpc } from '../src/lib/noop-ipc';
import { createWorkspaceSession } from '../src/lib/workspace-session';
import { projectThrow, rubberBand } from '../src/primitives/controls/StepScrubber';
import { layoutCommitLanes } from '../src/primitives/display/commit-lanes';
import { toast } from '../src/primitives/overlay/GlassToastHost';
import { PrimitiveI18nProvider } from '../src/primitives/shared';

afterEach(() => cleanup());

const oidOf = (n: number): string => n.toString(16).padStart(40, 'a');
const TOTAL = 450;
const LOG: readonly GitCommitEntry[] = Array.from({ length: TOTAL }, (_, i) => ({
  oid: oidOf(i),
  shortOid: oidOf(i).slice(-8),
  author: i % 2 ? 'Li' : 'Claude',
  dateIso: '2026-01-01T00:00:00Z',
  subject: `change number ${i}`,
  parents: i + 1 < TOTAL ? [oidOf(i + 1)] : [],
}));
const FILE_LOG = LOG.slice(0, 3);

const project: ProjectRecord = {
  projectId: 'p',
  name: 'Repo',
  rootPath: 'C:\\repo',
  defaultBranch: 'main',
  distro: null,
} as unknown as ProjectRecord;

function makeIpc(over: Partial<WorkspaceSessionIpc> = {}) {
  const calls = {
    log: [] as PayloadOf<'git.log'>[],
    blame: [] as PayloadOf<'git.blame'>[],
    show: [] as PayloadOf<'git.show'>[],
  };
  const ipc: WorkspaceSessionIpc = {
    ...createNoopWorkspaceIpc(),
    async listProjects() {
      return { projects: [project], activeProjectId: 'p' };
    },
    async getGitLog(input) {
      calls.log.push(input);
      const all = input.filePath ? FILE_LOG : LOG;
      const from = input.skip ?? 0;
      const commits = all.slice(from, from + (input.limit ?? 50));
      return { repoPath: input.repoPath, commits, hasMore: from + commits.length < all.length };
    },
    async getGitBlame(input) {
      calls.blame.push(input);
      return {
        repoPath: input.repoPath,
        filePath: input.filePath,
        commits: [
          { oid: oidOf(0), author: 'Claude', dateIso: '2026-01-02T00:00:00Z', summary: 'newest' },
          { oid: oidOf(2), author: 'Li', dateIso: '2025-01-01T00:00:00Z', summary: 'oldest' },
        ],
        spans: [
          { commit: 1, lines: 2 },
          { commit: 0, lines: 998 },
        ],
        lines: Array.from({ length: 1000 }, (_, i) => `${input.rev ? 'old' : 'now'} line ${i}`),
        truncated: false,
      };
    },
    async getGitCommit(input) {
      calls.show.push(input);
      return {
        repoPath: input.repoPath,
        oid: input.oid,
        body: input.filePath ? '' : 'Because reasons.',
        files: [
          {
            oldPath: 'src/a.ts',
            newPath: 'src/a.ts',
            status: 'modified',
            isBinary: false,
            addedCount: 1,
            removedCount: 0,
            hunks: input.filePath
              ? [
                  {
                    hunkId: 'h',
                    header: '@@ -1 +1 @@',
                    oldStart: 1,
                    oldLines: 0,
                    newStart: 1,
                    newLines: 1,
                    patch: '',
                    lines: [{ kind: 'add', text: 'brand new line', newLine: 1 }],
                  },
                ]
              : [],
          },
        ],
        fileCount: 1,
        addedCount: 1,
        removedCount: 0,
        truncated: false,
      } as unknown as PayloadOf<'git.show.result'>;
    },
    ...over,
  };
  return { ipc, calls };
}

async function openPane(over: Partial<WorkspaceSessionIpc> = {}) {
  const { ipc, calls } = makeIpc(over);
  const session = createWorkspaceSession(ipc);
  await session.load();
  const mount = () =>
    render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <GitHistoryPane session={session} />
      </PrimitiveI18nProvider>
    ));
  return { session, calls, mount, view: mount() };
}

describe('commit lanes', () => {
  test('a merge opens a lane that closes at the shared parent', () => {
    const { rows, laneCount } = layoutCommitLanes([
      { id: 'm', parents: ['a', 'b'] },
      { id: 'b', parents: ['base'] },
      { id: 'a', parents: ['base'] },
      { id: 'base' },
    ]);
    expect(laneCount).toBe(2);
    expect(rows[0]).toEqual({ at: 0, into: [], out: [0, 1], pass: [], after: [0, 1] });
    expect(rows[1]).toEqual({ at: 1, into: [1], out: [1], pass: [0], after: [0, 1] });
    expect(rows[3]).toEqual({ at: 0, into: [0, 1], out: [], pass: [], after: [] });
  });
});

describe('step scrubber physics', () => {
  test('a throw carries on in its direction and a pull past the end resists', () => {
    expect(projectThrow(10)).toBeCloseTo(0.99, 2);
    expect(rubberBand(2, 4, 50)).toBe(2);
    const pulled = rubberBand(6, 4, 50);
    expect(pulled).toBeGreaterThan(4);
    expect(pulled).toBeLessThan(5);
  });
});

test('failed loads count towards the cache limit', async () => {
  const cache = createAsyncLru<string>(2);
  for (const key of ['a', 'b', 'c', 'd']) {
    await cache.load(key, async () => {
      throw new Error('no');
    });
  }
  expect(['a', 'b', 'c', 'd'].filter((key) => cache.read(key))).toEqual(['c', 'd']);
});

describe('GitHistoryPane', () => {
  test('mounts only the visible rows and pages from a fixed commit', async () => {
    const { view, calls, session } = await openPane();
    expect(await view.findByText('change number 0')).toBeTruthy();
    await waitFor(() => expect(session.history.feed(null)?.hasMore).toBe(true));
    expect(document.querySelectorAll('.ura-commit-row').length).toBeLessThan(60);
    await session.history.loadMore(null);
    await session.history.loadMore(null);
    expect(session.history.feed(null)?.commits).toHaveLength(TOTAL);
    expect(session.history.feed(null)?.hasMore).toBe(false);
    expect(calls.log.at(-1)).toMatchObject({ skip: 400, rev: oidOf(0) });
  });

  test('a commit opens in place, its file diff loads on demand, and both load once', async () => {
    const { view, calls } = await openPane();
    const row = await view.findByRole('button', { name: /change number 0/ });
    expect(row.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(row);
    expect(await view.findByText('Because reasons.')).toBeTruthy();
    expect(calls.show).toHaveLength(1);
    fireEvent.click(view.getByRole('button', { name: /a\.ts/ }));
    expect(await view.findByText('brand new line')).toBeTruthy();
    expect(calls.show).toHaveLength(2);
    fireEvent.click(row);
    fireEvent.click(row);
    expect(calls.show).toHaveLength(2);
  });

  test('search reads on through older pages and can be cleared', async () => {
    const { view, session } = await openPane();
    await view.findByText('change number 0');
    fireEvent.input(view.getByPlaceholderText('Search message, author or SHA'), {
      target: { value: 'number 449' },
    });
    await waitFor(() => expect(document.querySelectorAll('.ura-commit-row')).toHaveLength(1));
    expect(session.history.feed(null)?.commits).toHaveLength(TOTAL);
    fireEvent.input(view.getByPlaceholderText('Search message, author or SHA'), {
      target: { value: 'nothing like this' },
    });
    fireEvent.click(await view.findByRole('button', { name: 'Clear search' }));
    expect(await view.findByText('change number 0')).toBeTruthy();
  });

  test('blame mounts a slice, steps through versions and prefetches the neighbour', async () => {
    const { view, calls, session } = await openPane();
    void session.history.openBlame('src/a.ts');
    expect(await view.findByRole('button', { name: /^Li, oldest/ })).toBeTruthy();
    expect(document.querySelectorAll('.ura-blame-row').length).toBeLessThan(120);
    const slider = view.getByRole('slider', { name: 'File version' });
    expect(slider.getAttribute('aria-valuenow')).toBe('3');
    await waitFor(() => expect(calls.blame.map((c) => c.rev)).toEqual([undefined, oidOf(1)]));
    fireEvent.keyDown(slider, { key: 'ArrowLeft' });
    // The version was already here: it shows without a second request for it.
    expect(await view.findByText('old line 0')).toBeTruthy();
    expect(calls.blame.filter((c) => c.rev === oidOf(1))).toHaveLength(1);
    expect(slider.getAttribute('aria-valuenow')).toBe('2');
  });

  test('a blamed line leads to its commit in History', async () => {
    const { view, session } = await openPane();
    void session.history.openBlame('src/a.ts');
    fireEvent.click(await view.findByRole('button', { name: /^Li, oldest/ }));
    fireEvent.click(await view.findByRole('button', { name: 'Show in history' }));
    const row = await view.findByRole('button', { name: /change number 2/ });
    await waitFor(() => expect(row.getAttribute('aria-expanded')).toBe('true'));
  });

  test('reopening the pane shows the last list at once', async () => {
    const { view, mount, session } = await openPane();
    await view.findByText('change number 0');
    await waitFor(() => expect(session.history.feed(null)?.rev).toBe(oidOf(0)));
    view.unmount();
    expect(mount().getByText('change number 0')).toBeTruthy();
  });

  test('a log that cannot be read offers another try', async () => {
    let fail = true;
    const { view } = await openPane({
      async getGitLog(input) {
        if (fail) throw new Error('no');
        return { repoPath: input.repoPath, commits: [...FILE_LOG], hasMore: false };
      },
    });
    const retry = await view.findByRole('button', { name: 'Try again' });
    fail = false;
    fireEvent.click(retry);
    expect(await view.findByText('change number 1')).toBeTruthy();
  });

  test('an older page that failed can be asked for again', async () => {
    let fail = true;
    const { view, session } = await openPane({
      async getGitLog(input) {
        const from = input.skip ?? 0;
        if (from > 0 && fail) throw new Error('no');
        return {
          repoPath: input.repoPath,
          commits: LOG.slice(from, from + (input.limit ?? 50)),
          hasMore: from + (input.limit ?? 50) < TOTAL,
        };
      },
    });
    await view.findByText('change number 0');
    await session.history.loadMore(null);
    expect(session.history.feed(null)).toMatchObject({ hasMore: true, moreFailed: true });
    fail = false;
    await session.history.ensureFeed(null);
    expect(session.history.feed(null)?.moreFailed).toBe(false);
    await session.history.loadMore(null);
    expect(session.history.feed(null)?.commits).toHaveLength(400);
  });

  test('a search without a match can still go further back', async () => {
    const endless = Array.from({ length: 2400 }, (_, i) => ({
      ...(LOG[0] as GitCommitEntry),
      oid: oidOf(i),
      subject: `change number ${i}`,
    }));
    const { view, session } = await openPane({
      async getGitLog(input) {
        const from = input.skip ?? 0;
        const commits = endless.slice(from, from + (input.limit ?? 50));
        return { repoPath: input.repoPath, commits, hasMore: from + commits.length < 2400 };
      },
    });
    await view.findByText('change number 0');
    fireEvent.input(view.getByPlaceholderText('Search message, author or SHA'), {
      target: { value: 'number 2350' },
    });
    const older = await view.findByRole('button', { name: 'Search older commits' });
    expect(session.history.feed(null)?.commits).toHaveLength(2000);
    fireEvent.click(older);
    await waitFor(() => expect(session.history.feed(null)?.commits).toHaveLength(2200));
  });

  test('Blame on a commit the file list lacks shows that commit, not the newest file', async () => {
    const { view, calls, session } = await openPane();
    await view.findByText('change number 0');
    fireEvent.click(await view.findByRole('button', { name: /change number 9 / }));
    await view.findByRole('button', { name: /a\.ts/ });
    fireEvent.click(view.getAllByRole('button', { name: 'Blame' }).at(-1) as HTMLElement);
    expect(await view.findByText('old line 0')).toBeTruthy();
    expect(calls.blame.some((call) => call.rev === oidOf(9))).toBe(true);
    expect(session.history.version()?.commit.oid).toBe(oidOf(9));
    // Opening the file from elsewhere asks for the file as it is now, read again.
    void session.history.openBlame('src/a.ts');
    expect(await view.findByText('now line 0')).toBeTruthy();
  });

  test('a commit opened from elsewhere unfolds, past a search, and again after it was closed', async () => {
    const { view, session } = await openPane();
    await view.findByText('change number 0');
    fireEvent.input(view.getByPlaceholderText('Search message, author or SHA'), {
      target: { value: 'number 9' },
    });
    session.history.openCommit(oidOf(3));
    const row = () => view.getByRole('button', { name: /^change number 3 / });
    await waitFor(() => expect(row().getAttribute('aria-expanded')).toBe('true'));
    fireEvent.click(row());
    await waitFor(() => expect(row().getAttribute('aria-expanded')).toBe('false'));
    session.history.openCommit(oidOf(3));
    await waitFor(() => expect(row().getAttribute('aria-expanded')).toBe('true'));
  });

  test('a branch shows as an icon that names it, not as a long label', async () => {
    const { view } = await openPane({
      async getGitLog(input) {
        const tip = {
          ...(LOG[0] as GitCommitEntry),
          refs: ['origin/feat/long-name', 'feat/long-name'],
        };
        return { repoPath: input.repoPath, commits: [tip], hasMore: false };
      },
    });
    await view.findByText('change number 0');
    const icons = view.container.querySelectorAll('.ura-commit-branch');
    expect([...icons].map((icon) => icon.getAttribute('title'))).toEqual(['feat/long-name']);
  });

  test('choosing another file in Blame replaces the old one', async () => {
    const { view, session } = await openPane();
    void session.history.openBlame('src/a.ts');
    expect(await view.findByText('now line 0')).toBeTruthy();
    void session.history.openBlame('src/b.ts');
    await waitFor(() => expect(view.getByRole('region', { name: 'src/b.ts' })).toBeTruthy());
  });

  test('a blamed commit from before a rename is found in the whole history', async () => {
    const { view, session } = await openPane({
      async getGitBlame(input) {
        return {
          repoPath: input.repoPath,
          filePath: input.filePath,
          commits: [
            {
              oid: oidOf(300),
              author: 'Li',
              dateIso: '2025-01-01T00:00:00Z',
              summary: 'before rename',
              previous: { oid: oidOf(301), filePath: 'src/old.ts' },
            },
          ],
          spans: [{ commit: 0, lines: 1 }],
          lines: ['x'],
          truncated: false,
        };
      },
    });
    void session.history.openBlame('src/a.ts');
    fireEvent.click(await view.findByRole('button', { name: /^Li, before rename/ }));
    fireEvent.click(await view.findByRole('button', { name: 'View file before this' }));
    await waitFor(() => expect(session.history.file()).toBe('src/old.ts'));
    fireEvent.click(await view.findByRole('button', { name: /^Li, before rename/ }));
    fireEvent.click(await view.findByRole('button', { name: 'Show in history' }));
    await waitFor(() => expect(session.history.file()).toBeNull());
    await waitFor(() => expect(session.history.feed(null)?.commits.length).toBe(400));
  });

  test('a file history is read from HEAD as it is now, not as Git status last saw it', async () => {
    const { ipc, calls } = makeIpc();
    const status = await ipc.getGitStatus('C:\\repo');
    const session = createWorkspaceSession({
      ...ipc,
      getGitStatus: async () => ({ ...status, headOid: oidOf(5) }),
    });
    await session.load();
    await session.history.ensureFeed('src/a.ts');
    expect(calls.log.filter((call) => call.filePath).map((call) => call.rev)).toEqual([
      oidOf(5),
      oidOf(0),
    ]);
    expect(session.history.feed('src/a.ts')?.rev).toBe(oidOf(0));
  });

  test('a late "file before this" does not replace a version picked meanwhile', async () => {
    let answer = (): void => {};
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const base = makeIpc().ipc;
    const { view, session } = await openPane({
      async getGitLog(input) {
        if (input.rev === oidOf(301)) await held;
        return base.getGitLog(input);
      },
      async getGitBlame(input) {
        const blame = await base.getGitBlame(input);
        const previous = { oid: oidOf(301), filePath: 'src/a.ts' };
        return { ...blame, commits: blame.commits.map((commit) => ({ ...commit, previous })) };
      },
    });
    void session.history.openBlame('src/a.ts');
    fireEvent.click(await view.findByRole('button', { name: /^Li, oldest/ }));
    fireEvent.click(await view.findByRole('button', { name: 'View file before this' }));
    fireEvent.keyDown(await view.findByRole('slider', { name: 'File version' }), {
      key: 'ArrowLeft',
    });
    expect(session.history.version()?.commit.oid).toBe(oidOf(1));
    answer();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(session.history.version()?.commit.oid).toBe(oidOf(1));
  });

  test('a file history still loads when the HEAD Git status saw is gone', async () => {
    const { ipc } = makeIpc();
    const status = await ipc.getGitStatus('C:\\repo');
    const session = createWorkspaceSession({
      ...ipc,
      getGitStatus: async () => ({ ...status, headOid: oidOf(999) }),
      async getGitLog(input) {
        if (input.rev === oidOf(999)) throw new Error('bad object');
        return ipc.getGitLog(input);
      },
    });
    await session.load();
    await session.history.ensureFeed('src/a.ts');
    expect(session.history.feed('src/a.ts')).toMatchObject({ status: 'ready', rev: oidOf(0) });
  });

  test('a failed "file before this" is quiet on the card and reported when asked for', async () => {
    const unhandled: unknown[] = [];
    const note = (error: unknown): void => {
      unhandled.push(error);
    };
    process.on('unhandledRejection', note);
    const base = makeIpc().ipc;
    const { view, session } = await openPane({
      async getGitLog(input) {
        if (input.rev === oidOf(301)) throw new Error('no');
        return base.getGitLog(input);
      },
      async getGitBlame(input) {
        const blame = await base.getGitBlame(input);
        const previous = { oid: oidOf(301), filePath: 'src/a.ts' };
        return { ...blame, commits: blame.commits.map((commit) => ({ ...commit, previous })) };
      },
    });
    const errors = spyOn(toast, 'error').mockImplementation(() => 0);
    try {
      void session.history.openBlame('src/a.ts');
      fireEvent.click(await view.findByRole('button', { name: /^Li, oldest/ }));
      const before = await view.findByRole('button', { name: 'View file before this' });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(unhandled).toEqual([]);
      expect(errors).not.toHaveBeenCalled();
      fireEvent.click(before);
      await waitFor(() => expect(errors).toHaveBeenCalledTimes(1));
    } finally {
      errors.mockRestore();
      process.off('unhandledRejection', note);
    }
  });

  test('coming back to the window it is shown in checks for new commits', async () => {
    const { view, calls, session } = await openPane();
    await view.findByText('change number 0');
    // The first page has landed, so the check below is not folded into it.
    await waitFor(() => expect(session.history.feed(null)?.commits).toHaveLength(200));
    const before = calls.log.length;
    const now = Date.now();
    const clock = spyOn(Date, 'now').mockImplementation(() => now + 60_000);
    try {
      const shownIn = view.container.ownerDocument.defaultView;
      shownIn?.dispatchEvent(new shownIn.Event('focus'));
      await waitFor(() => expect(calls.log.length).toBeGreaterThan(before));
    } finally {
      clock.mockRestore();
    }
  });
});
