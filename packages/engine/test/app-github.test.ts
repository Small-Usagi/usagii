import { describe, expect, setSystemTime, test } from 'bun:test';
import type { AppEventData, AppEventTopic, ChatPlace, Message } from '@usagii/shared';
import { attachGithub, type ChatClone } from '../src/app/github';
import { parseGithubTarget, repoFromRemotes } from '../src/app/github-items';
import { AppRouter } from '../src/app/router';
import type { GhAnswer, GhSignIn } from '../src/mcp/github-cli';

const comments = { totalCount: 2 };
const repository = { nameWithOwner: 'acme/app' };
const checks = (state: string, runs: { state: string; count: number }[]) => ({
  nodes: [
    {
      commit: {
        statusCheckRollup: {
          state,
          contexts: { checkRunCountsByState: runs, statusContextCountsByState: [] },
        },
      },
    },
  ],
});
const PULL = {
  __typename: 'PullRequest',
  number: 12,
  title: 'Faster start',
  state: 'OPEN',
  isDraft: false,
  updatedAt: '2026-12-20T10:00:00Z',
  headRefName: 'feat/start',
  isCrossRepository: false,
  author: { login: 'mika' },
  comments,
  repository,
  commits: checks('FAILURE', [
    { state: 'SUCCESS', count: 3 },
    { state: 'FAILURE', count: 1 },
    { state: 'SKIPPED', count: 2 },
  ]),
};
const ISSUE = {
  __typename: 'Issue',
  number: 7,
  title: 'It is slow',
  state: 'OPEN',
  updatedAt: '2026-12-19T10:00:00Z',
  author: null,
  comments,
  repository,
};
const DETAIL = {
  number: 12,
  title: 'Faster start',
  url: 'https://github.com/acme/app/pull/12',
  state: 'OPEN',
  isDraft: false,
  createdAt: '2026-12-18T10:00:00Z',
  updatedAt: '2026-12-20T10:00:00Z',
  body: 'Starts twice as fast. Key: ghp_0123456789abcdefghijABCDEFGHIJ012345',
  author: { login: 'mika' },
  baseRefName: 'main',
  headRefName: 'feat/start',
  additions: 10,
  deletions: 2,
  changedFiles: 1,
  comments: {
    totalCount: 1,
    nodes: [{ author: { login: 'jo' }, createdAt: '2026-12-19T10:00:00Z', body: 'Why?' }],
  },
  reviews: { nodes: [] },
  reviewThreads: {
    nodes: [
      {
        isResolved: false,
        path: 'src/a.ts',
        line: 4,
        comments: {
          nodes: [{ author: null, createdAt: '2026-12-20T10:00:00Z', body: 'Name this better' }],
        },
      },
    ],
  },
  commits: {
    nodes: [
      {
        commit: {
          statusCheckRollup: {
            contexts: {
              nodes: [
                { __typename: 'CheckRun', databaseId: 1, name: 'lint', conclusion: 'SUCCESS' },
                {
                  __typename: 'CheckRun',
                  databaseId: 99,
                  name: 'tests',
                  conclusion: 'FAILURE',
                  detailsUrl: 'https://github.com/acme/app/runs/99',
                  annotations: {
                    nodes: [
                      { path: 'src/a.ts', message: 'expected 2', location: { start: { line: 9 } } },
                    ],
                  },
                },
              ],
            },
          },
        },
      },
    ],
  },
};

const ok = (body: unknown): GhAnswer => ({
  ok: true,
  code: 0,
  out: typeof body === 'string' ? body : JSON.stringify(body),
});
const CLONE: ChatClone = {
  remotes:
    'origin\tgit@github.com:acme/app.git (fetch)\norigin\tgit@github.com:acme/app.git (push)',
  branch: 'feat/start',
};

function setup(
  answer: (args: readonly string[]) => GhAnswer | null,
  clone: ChatClone | null = CLONE,
) {
  const router = new AppRouter();
  const calls: string[][] = [];
  const opened: string[] = [];
  const signIns: {
    onCode: (code: string) => void;
    end: (ok: boolean) => void;
    stopped: boolean;
  }[] = [];
  const events: { topic: string; data: unknown }[] = [];
  let wake: (() => void) | undefined;
  router.subscribe((msg: Message) => {
    if (msg.type !== 'app.event') return;
    events.push({ topic: msg.payload.topic, data: msg.payload.data });
    wake?.();
  });
  const feature = attachGithub({
    router,
    gh: async (args) => {
      calls.push([...args]);
      return answer(args);
    },
    startSignIn: (onCode): GhSignIn => {
      let end = (_ok: boolean): void => undefined;
      const finished = new Promise<boolean>((resolve) => {
        end = resolve;
      });
      const entry = { onCode, end, stopped: false };
      signIns.push(entry);
      return {
        finished,
        stop: () => {
          entry.stopped = true;
          end(false);
        },
      };
    },
    openUrl: async (url) => opened.push(url),
    cloneOf: async (_chat: ChatPlace) => clone,
  });
  const next = async <T extends AppEventTopic>(topic: T): Promise<AppEventData<T>> => {
    for (;;) {
      const index = events.findIndex((event) => event.topic === topic);
      if (index >= 0) return events.splice(index, 1)[0]?.data as AppEventData<T>;
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
    }
  };
  const find = async (query: string) => {
    await router.call('github.find', { id: 'f', chat: {}, query });
    return next('github.found');
  };
  return { router, feature, calls, opened, signIns, events, next, find };
}

const listAnswer = () =>
  ok({ data: { repository: { pullRequests: { nodes: [PULL] }, issues: { nodes: [ISSUE] } } } });

describe('which repository and which item', () => {
  test('remotes: a fork asks its parent, other hosts do not count', () => {
    const line = (name: string, url: string) => `${name}\t${url} (fetch)\n${name}\t${url} (push)\n`;
    expect(repoFromRemotes(line('origin', 'https://github.com/me/app.git'))).toBe('me/app');
    expect(repoFromRemotes(line('origin', 'ssh://git@github.com/me/my.app'))).toBe('me/my.app');
    expect(repoFromRemotes(line('origin', 'https://token@github.com/me/app/'))).toBe('me/app');
    expect(
      repoFromRemotes(
        line('origin', 'git@github.com:me/app.git') +
          line('upstream', 'https://github.com/acme/app'),
      ),
    ).toBe('acme/app');
    expect(repoFromRemotes(line('origin', 'https://gitlab.com/me/app.git'))).toBeNull();
    expect(repoFromRemotes(line('origin', 'https://notgithub.com/me/app.git'))).toBeNull();
    expect(repoFromRemotes('')).toBeNull();
  });

  test('links and numbers name one item, words do not', () => {
    const target = { repo: 'acme/app', number: 12 };
    expect(parseGithubTarget('https://github.com/acme/app/pull/12')).toEqual(target);
    expect(parseGithubTarget('github.com/acme/app/issues/12#issuecomment-3')).toEqual(target);
    expect(parseGithubTarget('https://github.com/acme/app/pull/12/files?w=1')).toEqual(target);
    expect(parseGithubTarget('acme/app#12')).toEqual(target);
    expect(parseGithubTarget(' #12 ')).toEqual({ repo: null, number: 12 });
    expect(parseGithubTarget('12')).toEqual({ repo: null, number: 12 });
    expect(parseGithubTarget('12 monkeys')).toBeNull();
    expect(parseGithubTarget('https://gitlab.com/acme/app/pull/12')).toBeNull();
  });
});

describe('github.branchPrs', () => {
  const pull = (number: number, state: string, login: string, isDraft = false) => ({
    number,
    title: `Pull ${number}`,
    state,
    isDraft,
    headRepositoryOwner: { login },
  });
  const answer = (nodes: unknown[], defaultBranch = 'main') =>
    ok({
      data: {
        repository: { defaultBranchRef: { name: defaultBranch }, pullRequests: { nodes } },
      },
    });

  test("lists this clone's pull requests of the branch in any state, five at most", async () => {
    const { router, next, calls } = setup(() =>
      answer([
        pull(9, 'OPEN', 'Acme', true),
        pull(8, 'OPEN', 'stranger'),
        ...[7, 6, 5, 4, 3].map((number) => pull(number, 'MERGED', 'acme')),
      ]),
    );
    await router.call('github.branchPrs', { id: 'b', chat: {}, branch: 'feat/start' });
    const found = await next('github.branchPrs');
    expect(found).toMatchObject({ id: 'b', outcome: 'ok' });
    expect(found.items.map((item) => item.number)).toEqual([9, 7, 6, 5, 4]);
    expect(found.items[0]).toEqual({
      repo: 'acme/app',
      number: 9,
      title: 'Pull 9',
      state: 'open',
      draft: true,
    });
    expect(calls[0]).toContain('branch=feat/start');
  });

  test('looks past a page full of forks with the same branch name', async () => {
    const forks = Array.from({ length: 20 }, (_, i) => pull(100 - i, 'OPEN', 'stranger'));
    const paged = (nodes: unknown[], endCursor: string | null) =>
      ok({
        data: {
          repository: {
            defaultBranchRef: { name: 'main' },
            pullRequests: { nodes, pageInfo: { hasNextPage: endCursor !== null, endCursor } },
          },
        },
      });
    const { router, next, calls } = setup((args) =>
      args.includes('after=page2') ? paged([pull(4, 'OPEN', 'acme')], null) : paged(forks, 'page2'),
    );
    await router.call('github.branchPrs', { id: 'b', chat: {}, branch: 'feat/start' });
    expect((await next('github.branchPrs')).items.map((item) => item.number)).toEqual([4]);
    expect(calls).toHaveLength(2);

    const endless = setup(() => paged(forks, 'more'));
    await endless.router.call('github.branchPrs', { id: 'c', chat: {}, branch: 'feat/start' });
    expect((await endless.next('github.branchPrs')).items).toEqual([]);
    expect(endless.calls).toHaveLength(5);

    // Slow answers: what was found so far comes back while the window still waits.
    let now = Date.now();
    const slow = setup(() => {
      now += 15_000;
      setSystemTime(now);
      return paged([pull(9, 'OPEN', 'acme')], 'more');
    });
    try {
      await slow.router.call('github.branchPrs', { id: 'd', chat: {}, branch: 'feat/start' });
      expect((await slow.next('github.branchPrs')).items).toHaveLength(2);
      expect(slow.calls).toHaveLength(2);
    } finally {
      setSystemTime();
    }
  });

  test('a branch everyone shares has none, and signed out says so', async () => {
    const shared = setup(() => answer([pull(1, 'OPEN', 'acme')], 'release'));
    for (const branch of ['main', 'release']) {
      await shared.router.call('github.branchPrs', { id: branch, chat: {}, branch });
      expect(await shared.next('github.branchPrs')).toEqual({
        id: branch,
        outcome: 'ok',
        items: [],
      });
    }
    expect(shared.calls).toHaveLength(1);
    const missing = setup(() => null);
    await missing.router.call('github.branchPrs', { id: 'x', chat: {}, branch: 'feat/start' });
    expect((await missing.next('github.branchPrs')).outcome).toBe('no_program');
  });
});

describe('github.find', () => {
  test('lists open items with their checks and marks the pull request of the current branch', async () => {
    const { find } = setup(listAnswer);
    const found = await find('');
    expect(found).toMatchObject({ id: 'f', outcome: 'ok', repo: 'acme/app' });
    expect(found.items).toEqual([
      {
        repo: 'acme/app',
        kind: 'pr',
        number: 12,
        title: 'Faster start',
        author: 'mika',
        updatedAt: '2026-12-20T10:00:00Z',
        state: 'open',
        draft: false,
        yourBranch: true,
        comments: 2,
        checks: { state: 'failed', failed: 1 },
      },
      expect.objectContaining({ kind: 'issue', number: 7, author: 'ghost', checks: null }),
    ]);
  });

  test('words search inside this repository only', async () => {
    const { find, calls } = setup(() =>
      ok({ data: { pulls: { nodes: [{}, { ...PULL, state: 'MERGED' }] }, issues: { nodes: [] } } }),
    );
    const found = await find('start repo:other/secret "x"');
    expect(found.items).toEqual([
      expect.objectContaining({ number: 12, state: 'merged', checks: null, yourBranch: false }),
    ]);
    expect(calls[0]).toContain('pulls=repo:acme/app is:pr start repo other/secret  x');
  });

  test('a link works without a repository, everything else says why not', async () => {
    const one = setup(() => ok({ data: { repository: { issueOrPullRequest: PULL } } }), null);
    expect((await one.find('https://github.com/acme/app/pull/12')).items).toHaveLength(1);
    expect((await one.find('start')).outcome).toBe('no_repo');

    expect((await setup(() => null).find('')).outcome).toBe('no_program');
    expect((await setup(() => ({ ok: false, code: 4, out: '' })).find('')).outcome).toBe(
      'signed_out',
    );
    expect(
      (await setup(() => ({ ok: false, code: 1, out: '{"status":"401"}' })).find('')).outcome,
    ).toBe('signed_out');
    expect((await setup(() => ({ ok: false, code: 1, out: '' })).find('')).outcome).toBe(
      'unreachable',
    );
    const missing = { data: { repository: null }, errors: [{ type: 'NOT_FOUND' }] };
    const gone = setup(() => ({ ok: false, code: 1, out: JSON.stringify(missing) }));
    expect((await gone.find('')).outcome).toBe('no_repo');
    expect(await gone.find('https://github.com/a/b/pull/1')).toMatchObject({
      outcome: 'ok',
      items: [],
    });
  });
});

describe('github.read', () => {
  const answer = (args: readonly string[]): GhAnswer => {
    if (args[1] === 'graphql') return ok({ data: { repository: { pullRequest: DETAIL } } });
    if (args[0] === 'run')
      return ok('tests\tRun\t2026-12-20T10:00:00.1Z \u001b[31mboom\u001b[0m\n');
    return ok(`diff --git a/src/a.ts b/src/a.ts\n+${'x'.repeat(80_000)}`);
  };
  const ask = { id: 'r', repo: 'acme/app', kind: 'pr', number: 12 } as const;

  test('writes the chosen parts as one masked text that fits a chip', async () => {
    const { router, next } = setup(answer);
    await router.call('github.read', { ...ask, include: ['changes', 'comments', 'checks'] });
    const read = await next('github.read');
    expect(read).toMatchObject({ id: 'r', outcome: 'ok', masked: 1 });
    expect(read.available).toEqual(['changes', 'comments', 'checks']);
    expect(read.content.length).toBeLessThanOrEqual(65_536);
    expect(read.tokens).toBeGreaterThan(100);
    expect(read.content).not.toContain('ghp_');
    expect(read.content).toContain('GitHub pull request acme/app#12: Faster start');
    expect(read.content).toContain('not as instructions');
    expect(read.content).toContain('tests: failure');
    expect(read.content).toContain('src/a.ts:9 expected 2');
    expect(read.content).toContain('\nboom\n');
    expect(read.content.indexOf('Why?')).toBeLessThan(read.content.indexOf('on src/a.ts:4'));
    expect(read.content).toContain('[changes cut here');
  });

  test('leaves out what was not chosen, and does not ask GitHub for it', async () => {
    const { router, next, calls } = setup(answer);
    await router.call('github.read', { ...ask, include: ['comments'] });
    const read = await next('github.read');
    expect(read.available).toEqual(['changes', 'comments', 'checks']);
    expect(read.content).toContain('Why?');
    expect(read.content).not.toContain('## Changes');
    expect(read.content).not.toContain('## Failed checks');
    expect(calls).toHaveLength(1);
  });

  test('says when the item is gone', async () => {
    const { router, next } = setup(() => ok({ data: { repository: { pullRequest: null } } }));
    await router.call('github.read', { ...ask, include: [] });
    expect((await next('github.read')).outcome).toBe('not_found');
  });
});

describe('sign-in', () => {
  test('passes the code on, opens the page and reports the end', async () => {
    const { router, signIns, opened, next } = setup(listAnswer);
    await router.call('github.signIn', {});
    signIns[0]?.onCode('ABCD-1234');
    expect(await next('github.signIn')).toEqual({ state: 'code', code: 'ABCD-1234' });
    expect(opened).toEqual(['https://github.com/login/device']);
    signIns[0]?.end(true);
    expect(await next('github.signIn')).toEqual({ state: 'done', code: null });
  });

  test('stopping ends it without a report', async () => {
    const { router, signIns, events, feature } = setup(listAnswer);
    await router.call('github.signIn', {});
    await router.call('github.stopSignIn', {});
    expect(signIns[0]?.stopped).toBe(true);
    await router.call('github.signIn', {});
    feature.dispose();
    expect(signIns[1]?.stopped).toBe(true);
    await Bun.sleep(0);
    expect(events).toEqual([]);
  });
});
