import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { BUILTIN_HARNESS_MANIFESTS } from '@usagii/shared';
import {
  addHarnessAccount,
  addHarnessCommands,
  harnessAccountsDir,
  harnessEnv,
  rememberWslAccounts,
  removeWslAccounts,
  requireSeparateAccount,
  useHarnessAccounts,
  wslAccounts,
  wslCommandsFirst,
} from '../src/profiles/harness-accounts';

const HARNESSES = BUILTIN_HARNESS_MANIFESTS.map(({ harnessId }) => harnessId);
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

describe('harness accounts', () => {
  test('Default changes nothing', () => {
    const { base, open, root } = setup();
    open('default');
    for (const id of HARNESSES) {
      const env: Record<string, string> = { ...base };
      addHarnessAccount(env, id);
      addHarnessCommands(env);
      expect(env).toEqual(base);
    }
    expect(existsSync(join(root, 'profiles'))).toBe(false);
  });

  test('every harness gets its own place in the profile, and none shares one with another', () => {
    const { base, open, work } = setup();
    open('work');
    const seen = new Set<string>();
    for (const id of [...HARNESSES, 'custom:mine']) {
      const env = harnessEnv(base, id);
      const own = Object.values(env).filter((value) => value.startsWith(harnessAccountsDir(work)));
      expect(own.length).toBeGreaterThan(0);
      for (const place of own) {
        expect(existsSync(place)).toBe(true);
        expect(seen.has(place)).toBe(false);
      }
      for (const place of own) seen.add(place);
    }
  });

  test('two profiles never use the same place', () => {
    const { base, open, root } = setup();
    const places = (id: string) => {
      open(id);
      return HARNESSES.flatMap((harness) =>
        Object.values(harnessEnv(base, harness)).filter((value) =>
          value.startsWith(join(root, 'profiles')),
        ),
      );
    };
    const work = places('work');
    expect(places('private').filter((place) => work.includes(place))).toEqual([]);
  });

  test("a project's own variables can't point a harness at another account", () => {
    const { open, work } = setup();
    open('work');
    const env: Record<string, string> = { claude_config_dir: 'C:\\default\\.claude' };
    addHarnessAccount(env, 'claude-code');
    expect(env.claude_config_dir).toBeUndefined();
    expect(env.CLAUDE_CONFIG_DIR).toBe(join(work, 'accounts', 'claude-code'));
  });

  test('keys and tokens of the Windows user are not passed on', () => {
    const { base, open } = setup();
    open('work');
    const env = harnessEnv(
      { ...base, GH_TOKEN: 'a', GITHUB_TOKEN: 'b', ANTHROPIC_API_KEY: 'c', KIRO_API_KEY: 'd' },
      'copilot-cli',
    );
    expect(Object.keys(env).filter((key) => /TOKEN$|KEY$/.test(key))).toEqual([]);
  });

  test("Copilot can't fall back to the GitHub CLI's login, the others keep it", () => {
    const { base, home, open, work } = setup();
    open('work');
    expect(harnessEnv(base, 'copilot-cli').GH_CONFIG_DIR?.startsWith(work)).toBe(true);
    expect(harnessEnv(base, 'cursor-agent').GH_CONFIG_DIR).toBe(
      join(home, 'AppData', 'Roaming', 'GitHub CLI'),
    );
  });

  test('OpenCode gets its own port once, and its other settings stay', () => {
    const { base, open, work } = setup();
    const file = join(work, 'accounts', 'opencode', 'config', 'opencode', 'service.json');
    open('work');
    const { port } = JSON.parse(readFileSync(file, 'utf8'));
    expect(port).toBeGreaterThanOrEqual(29_000);
    writeFileSync(file, JSON.stringify({ port: 31_000, password: 'x' }));
    harnessEnv(base, 'opencode');
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ port: 31_000, password: 'x' });
    writeFileSync(file, 'broken');
    harnessEnv(base, 'opencode');
    expect(readFileSync(file, 'utf8')).toBe('broken');
  });

  test('inside WSL every harness has its own place too, in the home folder of the distro', async () => {
    const { open, work } = setup();
    open('default');
    expect(wslAccounts('/home/me')).toBeNull();
    expect(wslCommandsFirst()).toBe('');
    open('work');
    const accounts = wslAccounts('/home/me', ['custom:mine']);
    if (!accounts) throw new Error('no accounts');
    const place = '/home/me/.usagii/accounts/work/';
    const seen = new Set<string>();
    for (const id of [...HARNESSES, 'custom:mine']) {
      const env = accounts.env(id);
      expect(Object.values(env).some((value) => value.includes('\\'))).toBe(false);
      const own = Object.values(env).filter((value) => value.startsWith(place));
      expect(own.length).toBeGreaterThan(0);
      for (const path of own) expect(seen.has(path)).toBe(false);
      for (const path of own) seen.add(path);
      // Only `HOME` separates these on Linux.
      if (['antigravity', 'codebuddy-code', 'fx'].includes(id)) {
        expect(env.HOME?.startsWith(place)).toBe(true);
      }
    }
    for (const script of accounts.setup) expect(script.length).toBeLessThan(16_000);
    expect(accounts.setup.join('')).toContain("/.bin/claude'");
    expect(wslCommandsFirst()).toBe('PATH="$HOME/.usagii/accounts/work/.bin:$PATH"; ');

    // Deleting the profile removes the sign-ins from every distro it was used in.
    rememberWslAccounts('Ubuntu');
    rememberWslAccounts('ubuntu');
    rememberWslAccounts('gone');
    const ran: string[] = [];
    await removeWslAccounts('work', work, async (distro, command) => {
      if (distro === 'gone') throw new Error('no such distro');
      ran.push([distro, ...command.slice(2)].join(' '));
    });
    expect(ran).toEqual(['ubuntu rm -rf -- "$HOME/.usagii/accounts/$1" usagii work']);
    await removeWslAccounts('../..', work, async (distro) => ran.push(distro));
    await removeWslAccounts('default', work, async (distro) => ran.push(distro));
    expect(ran).toHaveLength(1);
  });

  test('a harness inside WSL is refused instead of using the wrong account', () => {
    const { open } = setup();
    open('default');
    expect(() => requireSeparateAccount(true, false)).not.toThrow();
    open('work');
    expect(() => requireSeparateAccount(false, false)).not.toThrow();
    expect(() => requireSeparateAccount(true, true)).not.toThrow();
    expect(() => requireSeparateAccount(true, false)).toThrow('WSL');
  });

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
