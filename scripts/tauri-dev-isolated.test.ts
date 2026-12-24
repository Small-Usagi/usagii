import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { instanceConfig, parseArgs, sanitizeInstanceName, writeConfig } from './tauri-dev-isolated';

describe('tauri-dev-isolated', () => {
  test('sanitizeInstanceName normalizes and bounds slugs', () => {
    expect(sanitizeInstanceName('  Feat/My Branch! ')).toBe('feat-my-branch');
    expect(sanitizeInstanceName('///')).toBe('worktree');
    expect(sanitizeInstanceName('a'.repeat(50)).length).toBe(32);
  });

  test('parseArgs extracts flags and passthrough arguments', () => {
    expect(
      parseArgs(['--name', 'wt-1', '--port', '1430', '--profile-db', 'C:\\tmp\\p.db', '--', '-v']),
    ).toEqual({
      name: 'wt-1',
      port: 1430,
      profileDb: 'C:\\tmp\\p.db',
      passthrough: ['-v'],
    });
  });

  test('the config is handed to Tauri as a file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-dev-'));
    try {
      const config = instanceConfig('wt_1', 1430);
      expect(config.identifier).toBe('app.usagii.desktop.dev.wt-1');
      expect(JSON.parse(readFileSync(writeConfig(dir, config), 'utf8'))).toEqual(config);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('parseArgs rejects invalid ports and missing values', () => {
    expect(() => parseArgs(['--port', '80'])).toThrow('--port');
    expect(() => parseArgs(['--name'])).toThrow('--name');
  });
});
