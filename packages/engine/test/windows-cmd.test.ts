import { describe, expect, test } from 'bun:test';
import { windowsCmdExe, windowsPowerShellExe } from '../src/process/windows-cmd';

describe('windowsCmdExe', () => {
  test('builds cmd.exe from the queried system directory', () => {
    expect(windowsCmdExe(() => 'D:\\Win\\System32')).toBe('D:\\Win\\System32\\cmd.exe');
    expect(windowsCmdExe(() => 'D:\\Win\\System32\\')).toBe('D:\\Win\\System32\\cmd.exe');
  });

  test('falls back to the default system directory, never to the environment', () => {
    const saved = process.env.ComSpec;
    process.env.ComSpec = 'C:\\evil\\cmd.exe';
    try {
      expect(windowsCmdExe(() => null)).toBe('C:\\Windows\\System32\\cmd.exe');
      expect(windowsCmdExe()).not.toBe('C:\\evil\\cmd.exe');
      expect(windowsCmdExe()).toMatch(/^[A-Za-z]:\\.+\\cmd\.exe$/);
    } finally {
      if (saved === undefined) delete process.env.ComSpec;
      else process.env.ComSpec = saved;
    }
  });
});

describe('windowsPowerShellExe', () => {
  test('builds powershell.exe from the queried system directory with fallback', () => {
    expect(windowsPowerShellExe(() => 'D:\\Win\\System32')).toBe(
      'D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    );
    expect(windowsPowerShellExe(() => null)).toBe(
      'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    );
    expect(windowsPowerShellExe()).toMatch(
      /^[A-Za-z]:\\.+\\WindowsPowerShell\\v1\.0\\powershell\.exe$/,
    );
  });
});
