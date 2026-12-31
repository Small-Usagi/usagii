import { afterEach, describe, expect, test } from 'bun:test';
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  captureSwitchBase,
  diffFromHead,
  diffSinceSwitch,
  type SwitchGitInput,
} from '../src/checkpoints/switch-git';
import { AstWorkingSetLedger } from '../src/context/ast-ledger';
import { HandoffCompiler } from '../src/context/handoff-compiler';
import { HarnessPool } from '../src/context/harness-pool';
import { TokenCounter } from '../src/context/tokenizer';
import { FILTERED, hostileRepo, posixPath } from './helpers/hostile-repo';
import { isolatedNativeGitExec } from './helpers/isolated-git';
import { git, indexBytes, repoWith, temps } from './helpers/snapshot-repo';

afterEach(() => temps.cleanup());

const at = (worktreeRoot: string): SwitchGitInput => ({
  worktreeRoot,
  gitExec: isolatedNativeGitExec,
});
const since = (repo: string, base: string | null, maxBytes = 48 * 1024) =>
  diffSinceSwitch({ ...at(repo), base: base ?? '', maxBytes });
const write = (repo: string, path: string, content: string) =>
  writeFileSync(join(repo, path), content);

describe('an agent switch in a hostile repository', () => {
  test('there and back runs none of its programs and leaves its Git state alone', async () => {
    const { repo, ran } = hostileRepo();
    for (const file of FILTERED) write(repo, file, `${file} before the switch\n`);
    const index = indexBytes(repo);
    const refs = git(repo, 'for-each-ref');
    const tokenCounter = new TokenCounter();
    const compiler = new HandoffCompiler({
      astLedger: new AstWorkingSetLedger({ tokenCounter }),
      tokenCounter,
      harnessPool: new HarnessPool(),
    });
    const claude = { route: 'acp', harnessId: 'claude-code' } as const;
    const codex = { route: 'acp', harnessId: 'codex' } as const;
    const rows = [
      {
        seq: '1',
        turnId: 'turn-1',
        presetId: 'builder',
        kind: 'turn.started',
        payloadJson: JSON.stringify({ prompt: 'Change the files.' }),
      },
    ];
    const shared = { threadId: 't', rows, ...at(repo) };

    const away = await compiler.compile({
      ...shared,
      packetId: 'away',
      source: claude,
      target: codex,
      sourceSessionId: 'session-claude',
    });
    expect(away.strategy).toBe('lean-snapshot-replay');
    expect(away.preSwitchSha).toMatch(/^[0-9a-f]{40}$/);

    write(repo, 'evil.bin', 'changed by codex\n');
    write(repo, 'plain.txt', 'plain, by codex\n');
    const back = await compiler.compile({
      ...shared,
      packetId: 'back',
      source: codex,
      target: claude,
    });
    expect(back.strategy).toBe('warm-session-delta');
    const replay = back.packet?.renderedReplay ?? '';
    expect(replay).toContain('-evil.bin before the switch\n+changed by codex');
    expect(replay).toContain('+plain, by codex');
    // Edited before the switch only, so Claude already knows about it.
    expect(replay).not.toContain('included.bin');

    expect(ran()).toEqual([]);
    expect(indexBytes(repo).equals(index)).toBe(true);
    // Plain Git from here on: the programs may run now.
    expect(git(repo, 'for-each-ref')).toBe(refs);
  });

  test("a submodule's own filter never runs either", async () => {
    const markers = posixPath(temps.make('usagii-markers-'));
    const inner = repoWith({ 'inner.bin': 'inner v0\n', '.gitattributes': '*.bin filter=sub\n' });
    const repo = repoWith({ 'a.txt': 'a0\n' });
    git(repo, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', inner, 'sub');
    git(repo, 'commit', '--no-gpg-sign', '-qm', 'submodule');
    git(join(repo, 'sub'), 'config', 'filter.sub.clean', `touch '${markers}/sub-clean'; cat`);
    write(repo, 'sub/inner.bin', 'inner v1\n');

    const base = await captureSwitchBase(at(repo));
    write(repo, 'a.txt', 'a1\n');
    expect((await since(repo, base))?.text).toContain('+a1');
    expect((await diffFromHead({ ...at(repo), maxBytes: 1024 }))?.text).toContain('+a1');
    expect(readdirSync(markers)).toEqual([]);
  });
});

describe('what the next agent is told', () => {
  test('the base that comes with a delta is the one a capture of its own would give', async () => {
    const repo = repoWith({ 'a.txt': 'a0\n' });
    const head = git(repo, 'rev-parse', 'HEAD').trim();
    const delta = () =>
      diffSinceSwitch({ ...at(repo), base: head, maxBytes: 1024, withNextBase: true });
    expect((await delta())?.nextBase).toBe(head);
    expect((await since(repo, head))?.nextBase).toBeNull();

    write(repo, 'a.txt', 'a1\n');
    const tree = (oid: string | null | undefined) => git(repo, 'rev-parse', `${oid}^{tree}`).trim();
    const own = await captureSwitchBase(at(repo));
    const shared = (await delta())?.nextBase;
    expect(tree(shared)).toBe(tree(own));
    expect(tree(shared)).not.toBe(tree(head));
  });

  test('a clean tree is measured from HEAD', async () => {
    const repo = repoWith({ 'a.txt': 'a0\n' });
    write(repo, 'new.txt', 'untracked\n');
    expect(await captureSwitchBase(at(repo))).toBe(git(repo, 'rev-parse', 'HEAD').trim());
  });

  test('only later changes count, also once committed; untracked files by name', async () => {
    const repo = repoWith({ 'early.txt': 'e0\n', 'late.txt': 'l0\n', 'staged.txt': 's0\n' });
    write(repo, 'early.txt', 'e1\n');
    write(repo, 'staged.txt', 's1\n');
    git(repo, 'add', 'staged.txt');
    const base = await captureSwitchBase(at(repo));
    expect((await since(repo, base))?.text).toBe('');

    write(repo, 'late.txt', 'l1\n');
    git(repo, 'commit', '--no-gpg-sign', '-qam', 'by the other agent');
    write(repo, 'notes.md', 'not tracked\n');
    const delta = await since(repo, base);
    expect(delta?.text).toContain('-l0\n+l1');
    expect(delta?.text).not.toContain('early.txt');
    expect(delta?.text).not.toContain('staged.txt');
    expect(delta?.untracked).toEqual(['notes.md']);
  });

  test('works before the first commit, and not outside a repository', async () => {
    const repo = repoWith({ 'a.txt': 'a0\n' }, { commit: false });
    git(repo, 'add', 'a.txt');
    const base = await captureSwitchBase(at(repo));
    write(repo, 'a.txt', 'a1\n');
    expect((await since(repo, base))?.text).toContain('-a0\n+a1');

    const folder = temps.make('usagii-plain-');
    expect(await captureSwitchBase(at(folder))).toBeNull();
    expect(await diffFromHead({ ...at(folder), maxBytes: 1024 })).toBeNull();
    expect(await since(repo, 'f'.repeat(40))).toBeNull();
  });
});
