import { describe, expect, test } from 'bun:test';
import { createCheckAuth } from '../src/acp/probe';
import { resolveWindowsCliShim } from '../src/process/env-sanitizer';

describe('Kiro, installed by its own installer', () => {
  const find = (harnessId: string, files: readonly string[]) =>
    resolveWindowsCliShim('kiro-cli.exe', {
      harnessId,
      platform: 'win32',
      userHome: 'C:\\Users\\me',
      baseEnv: { LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local', ProgramFiles: 'C:\\Program Files' },
      whichFn: () => null,
      existsFn: (path) => files.includes(path),
    })?.binaryPath;

  test('is found in either install folder before a restart brings the new PATH', () => {
    for (const path of [
      'C:\\Users\\me\\AppData\\Local\\Kiro-Cli\\kiro-cli.exe',
      'C:\\Program Files\\Kiro-Cli\\kiro-cli.exe',
    ]) {
      expect(find('kiro-cli', [path])).toBe(path);
      expect(find('codex', [path])).toBeUndefined();
    }
    expect(find('kiro-cli', [])).toBeUndefined();
  });

  test('says whether it is signed in', async () => {
    const asked: (readonly string[])[] = [];
    const state = (result: { exitCode: number; stdout: string; stderr: string } | null) =>
      createCheckAuth({
        run: async (_id, _path, args) => {
          asked.push(args);
          return result;
        },
        findCli: () => null,
      })('kiro-cli', 'kiro-cli.exe');
    expect(await state({ exitCode: 0, stdout: '{"accountType":"BuilderId"}', stderr: '' })).toBe(
      'authenticated',
    );
    expect(await state({ exitCode: 1, stdout: '{"account":null}', stderr: '' })).toBe(
      'auth_required',
    );
    expect(await state({ exitCode: 1, stdout: '', stderr: 'database is locked' })).toBe('unknown');
    expect(await state(null)).toBe('unknown');
    expect(asked[0]).toEqual(['whoami', '--format', 'json']);
  });
});

test('Step Code is found where its installer puts it, and no other harness is looked for there', () => {
  const path = 'C:\\Users\\me\\.stepcode\\bin\\step.exe';
  const find = (harnessId: string) =>
    resolveWindowsCliShim('step.exe', {
      harnessId,
      platform: 'win32',
      userHome: 'C:\\Users\\me',
      baseEnv: {},
      whichFn: () => null,
      existsFn: (file) => file === path,
    })?.binaryPath;
  expect(find('step-code')).toBe(path);
  expect(find('codex')).toBeUndefined();
});

test('Hermes is found where its installer puts it, also when that folder was moved', () => {
  const find = (file: string, more: Record<string, string> = {}, harnessId = 'hermes') =>
    resolveWindowsCliShim('hermes.exe', {
      harnessId,
      platform: 'win32',
      userHome: 'C:\\Users\\me',
      baseEnv: { LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local', ...more },
      whichFn: () => null,
      existsFn: (path) => path === file,
    })?.binaryPath;
  const usual = 'C:\\Users\\me\\AppData\\Local\\hermes\\bin\\hermes.exe';
  expect(find(usual)).toBe(usual);
  expect(find(usual, {}, 'codex')).toBeUndefined();
  const moved = 'D:\\hermes\\bin\\hermes.exe';
  expect(find(moved, { HERMES_HOME: 'D:\\hermes' })).toBe(moved);
});
