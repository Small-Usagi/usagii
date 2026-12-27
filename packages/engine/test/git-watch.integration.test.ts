import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GitWatch } from '../src/automations/git-watch';

let folder = '';
let repo = '';
let changes: string[] = [];
let watch: GitWatch;

async function git(cwd: string, ...args: string[]): Promise<void> {
  const proc = Bun.spawn(
    ['git', '-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args],
    { cwd, stdout: 'ignore', stderr: 'pipe' },
  );
  if ((await proc.exited) !== 0) throw new Error(await new Response(proc.stderr).text());
}
const commit = async (cwd: string, name: string) => {
  await writeFile(join(cwd, name), name);
  await git(cwd, 'add', '-A');
  await git(cwd, 'commit', '-m', name);
};

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'usagii-git-watch-'));
  repo = join(folder, 'repo');
  await mkdir(repo);
  await git(folder, 'init', '--bare', '-b', 'main', 'remote.git');
  await git(repo, 'init', '-b', 'main');
  await commit(repo, 'one');
  await git(repo, 'remote', 'add', 'origin', join(folder, 'remote.git'));
  changes = [];
  watch = new GitWatch((root) => changes.push(root));
});
afterEach(async () => {
  watch.close();
  await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('says what Git did since the last look, once', async () => {
  // What was there before isn't news.
  expect(await watch.look(repo)).toEqual([]);
  await commit(repo, 'two');
  expect(await watch.look(repo)).toEqual(['git.commit']);
  expect(await watch.look(repo)).toEqual([]);

  await git(repo, 'push', '-u', 'origin', 'main');
  expect(await watch.look(repo)).toEqual(['git.push']);

  await git(repo, 'switch', '-c', 'feat/x');
  await commit(repo, 'three');
  await git(repo, 'switch', 'main');
  expect(await watch.look(repo)).toEqual(['git.branch_switch', 'git.commit']);
  await git(repo, 'merge', '--no-ff', '-m', 'join', 'feat/x');
  expect(await watch.look(repo)).toEqual(['git.merge']);
}, 30_000);

test('tells a fetch from a pull, and ignores Usagii’s background fetch', async () => {
  await git(repo, 'push', '-u', 'origin', 'main');
  const other = join(folder, 'other');
  await git(folder, 'clone', join(folder, 'remote.git'), other);
  await watch.look(repo);

  await commit(other, 'theirs');
  await git(other, 'push');
  await git(repo, 'fetch', '--no-write-fetch-head', '--no-tags', '--quiet');
  expect(await watch.look(repo)).toEqual([]);
  await git(repo, 'fetch');
  expect(await watch.look(repo)).toEqual(['git.fetch']);
  await git(repo, 'pull');
  expect(await watch.look(repo)).toEqual(['git.pull']);
}, 30_000);

test('a worktree has its own commits, and a push counts once for all', async () => {
  const tree = join(folder, 'tree');
  await git(repo, 'worktree', 'add', '-b', 'side', tree);
  await watch.look(repo);
  await watch.look(tree);
  await commit(tree, 'side');
  await git(tree, 'push', '-u', 'origin', 'side');
  expect(await watch.look(repo)).toEqual(['git.push']);
  expect(await watch.look(tree)).toEqual(['git.commit']);
}, 30_000);

test.skipIf(process.platform !== 'win32')(
  'notices a commit from another program by itself, until it stops watching',
  async () => {
    await watch.watch(new Set([repo]));
    await commit(repo, 'two');
    for (let i = 0; i < 50 && changes.length === 0; i += 1) await Bun.sleep(100);
    expect(changes).toContain(repo);
    expect(await watch.look(repo)).toEqual(['git.commit']);

    await Bun.sleep(500);
    await watch.watch(new Set());
    changes = [];
    await commit(repo, 'three');
    await Bun.sleep(600);
    expect(changes).toEqual([]);
  },
  30_000,
);

test('a folder without a repository says nothing', async () => {
  expect(await watch.look(folder)).toEqual([]);
});
