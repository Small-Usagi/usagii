import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { addHarnessCommands, useHarnessAccounts } from '../src/profiles/harness-accounts';

const dirs: string[] = [];

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'usagii-accounts-'));
  dirs.push(root);
  const home = join(root, 'home');
  mkdirSync(home);
  const base = {
    USERPROFILE: home,
    APPDATA: join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(home, 'AppData', 'Local'),
    PATH: process.env.PATH ?? '',
    SystemRoot: process.env.SystemRoot ?? '',
    ComSpec: process.env.ComSpec ?? '',
    PATHEXT: process.env.PATHEXT ?? '',
  };
  const work = join(root, 'profiles', 'work');
  const open = (id: string) => useHarnessAccounts(id, join(root, 'profiles', id), base);
  return { root, home, base, work, open };
}

afterEach(() => {
  useHarnessAccounts('default', '');
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// Starts the real cmd.exe and PowerShell.
describe('harness accounts', () => {
  test.if(process.platform === 'win32')(
    'a sign-in typed in a terminal belongs to the open profile',
    () => {
      const { base, root, work, open } = setup();
      open('work');
      const real = join(root, 'real programs');
      const project = join(root, 'project');
      mkdirSync(real);
      mkdirSync(project);
      // The real program, and one with the same name lying in the project folder.
      writeFileSync(join(real, 'claude.cmd'), '@echo real %CLAUDE_CONFIG_DIR% [%~2] [%~3]\r\n');
      writeFileSync(join(project, 'claude.cmd'), '@echo planted\r\n');
      // The engine's own environment has the variable in both spellings.
      const path = `${real}${delimiter}${base.PATH}`;
      const env: Record<string, string> = { ...base, PATH: path, Path: path };
      addHarnessCommands(env);
      const run = (cwd: string, ...command: string[]) =>
        Bun.spawnSync(command, { env, cwd }).stdout.toString().trim();
      const expected = `real ${join(work, 'accounts', 'claude-code')} [login] [a b]`;
      expect(run(root, 'cmd', '/d', '/c', 'claude', 'auth', 'login', 'a b')).toBe(expected);
      expect(run(project, 'powershell', '-NoProfile', '-Command', 'claude auth login "a b"')).toBe(
        expected,
      );
    },
    20_000,
  );
});
