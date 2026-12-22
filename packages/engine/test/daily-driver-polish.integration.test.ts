import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ClipboardErrorDetector } from '../src/context/clipboard-error-detector';
import { WorktreeStatusReader } from '../src/context/session-recap';
import { TokenCounter } from '../src/context/tokenizer';
import { readTouchedFiles } from '../src/git/checklist-diff-sync';
import { defaultGitExec } from '../src/git/service';
import { gitArgvFor } from '../src/git/which-git';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('real git and ripgrep back the recap, the sync proposal and the error chip', async () => {
  const root = mkdtempSync(join(tmpdir(), 'usagii-polish-git-'));
  dirs.push(root);
  const git = async (...args: string[]): Promise<void> => {
    const res = await defaultGitExec([...gitArgvFor(root), ...args]);
    if (res.exitCode !== 0) throw new Error(res.stderr);
  };
  mkdirSync(join(root, 'pkg/src'), { recursive: true });
  const file = join(root, 'pkg/src/auth.ts');
  writeFileSync(
    file,
    'export function login() {\n  return 1;\n}\n\nexport function logout() {\n  return 2;\n}\n',
  );
  await git('init', '-q', '-b', 'main');
  await git('add', '.');
  await git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'init');
  writeFileSync(
    file,
    'export function login() {\n  return 1;\n}\n\nexport function logout() {\n  return 3;\n}\n',
  );
  writeFileSync(join(root, 'new.ts'), 'export const fresh = () => 1;\nconst hidden = () => 2;\n');

  // Generous for a loaded CI host; production uses the 300 ms default.
  const slowGit: typeof defaultGitExec = (argv, options) =>
    defaultGitExec(argv, { ...options, timeoutMs: 10_000 });
  const status = await new WorktreeStatusReader(slowGit).read(root);
  expect(status).toMatchObject({ branch: 'main', changedPaths: ['pkg/src/auth.ts', 'new.ts'] });

  expect(await readTouchedFiles(root)).toEqual([
    { path: 'pkg/src/auth.ts', isNew: false, symbols: ['logout'] },
    { path: 'new.ts', isNew: true, symbols: ['fresh'] },
  ]);

  const candidate = await new ClipboardErrorDetector({ tokenCounter: new TokenCounter() }).inspect({
    text: 'TypeError: nope, that failed\n    at logout (/build/src/auth.ts:6:3)',
    rootPath: root,
  });
  if (Bun.which('rg')) {
    expect(candidate?.files).toEqual([{ path: 'pkg/src/auth.ts', line: 6 }]);
    expect(candidate?.content).toContain('(logout)');
  }
});
