import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installEngineLog, readEngineLog } from '../src/app/engine-log';

let dir = '';
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test('warnings and errors reach the log without keys, and only while installed', () => {
  dir = mkdtempSync(join(tmpdir(), 'usagii-log-'));
  const { warn, error } = console;
  console.warn = () => undefined;
  console.error = () => undefined;
  const stop = installEngineLog(dir);
  try {
    console.warn('disk slow', { ms: 12 });
    console.error('call failed: Authorization: Bearer sk-ant-REDACTED');
  } finally {
    stop();
    console.warn('after');
    console.warn = warn;
    console.error = error;
  }
  const lines = readEngineLog(dir, 10);
  expect(lines).toHaveLength(2);
  expect(lines[0]).toContain('warn disk slow { ms: 12 }');
  expect(lines[1]).not.toContain('abcdefghijklmnop');
  expect(readEngineLog(dir, 1)).toEqual([lines[1] as string]);
  expect(readEngineLog(join(dir, 'none'), 5)).toEqual([]);
});
