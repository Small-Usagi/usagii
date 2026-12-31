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

test('readEngineLog redacts secrets even if an unredacted line is already on disk', async () => {
  const { writeFileSync } = await import('node:fs');
  dir = mkdtempSync(join(tmpdir(), 'usagii-log-read-'));
  const skToken = ['sk-ant-api03', 'SECRETKEY1234567890abcdef'].join('-');
  const bearerToken = ['eyJhbGciOiJIUzI1NiJ9', 'payloadsecretvalue'].join('.');
  writeFileSync(
    join(dir, 'engine.log'),
    `2026-12-31 error ${skToken}\nAuthorization: Bearer ${bearerToken}\n`,
    'utf8',
  );
  const lines = readEngineLog(dir, 10);
  expect(lines).toHaveLength(2);
  expect(lines.join('\n')).not.toContain(skToken);
  expect(lines.join('\n')).not.toContain(bearerToken);
});

test('installEngineLog and readEngineLog redact quoted and split-line credentials', async () => {
  const { readFileSync, writeFileSync } = await import('node:fs');
  dir = mkdtempSync(join(tmpdir(), 'usagii-log-quoted-'));
  const secretA = ['my', 'quoted', 'secret', 'value', '123'].join('_');
  const secretB = ['json', 'secret', 'value', '456'].join('_');
  const secretC = ['split', 'line', 'secret', '789'].join('_');
  const { warn, error } = console;
  console.warn = () => undefined;
  console.error = () => undefined;
  const stop = installEngineLog(dir);
  try {
    console.warn(`{ apiKey: '${secretA}' }`);
    console.error(`{"api_key":"${secretB}"}`);
  } finally {
    stop();
    console.warn = warn;
    console.error = error;
  }
  const written = readFileSync(join(dir, 'engine.log'), 'utf8');
  expect(written).not.toContain(secretA);
  expect(written).not.toContain(secretB);

  writeFileSync(
    join(dir, 'engine.log'),
    `2026-12-31 error {"api_key":"${secretB}"}\npassword=\n${secretC}\n`,
    'utf8',
  );
  const readLines = readEngineLog(dir, 10);
  expect(readLines.join('\n')).not.toContain(secretB);
  expect(readLines.join('\n')).not.toContain(secretC);
});
