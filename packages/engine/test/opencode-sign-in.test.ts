import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { probeInstalledHarnesses } from '../src/acp/probe';
import { HarnessRegistry } from '../src/acp/registry';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A stand-in `opencode` that notes how it was called. */
async function probeWith(answer: string) {
  const dir = mkdtempSync(join(tmpdir(), 'usagii-opencode-'));
  dirs.push(dir);
  const log = join(dir, 'calls.txt');
  const binary = join(dir, 'opencode.cmd');
  writeFileSync(
    binary,
    `@echo off\r\nif "%1"=="--version" (echo opencode v2.6.4& exit /b 0)\r\necho %*>>"${log}"\r\n${answer}\r\n`,
  );
  const registry = new HarnessRegistry();
  await probeInstalledHarnesses(registry, {
    resolveBinary: (_candidates, id) => (id === 'opencode' ? binary : null),
    checkAcp: async () => true,
  });
  return {
    blocker: registry.getManifest('opencode')?.certification.blocker ?? null,
    calls: readFileSync(log, 'utf8')
      .trim()
      .split(/\s*\r?\n/),
  };
}

const onWindows = test.if(process.platform === 'win32');

onWindows("the sign-in check never starts OpenCode's background service", async () => {
  const { blocker, calls } = await probeWith('echo openrouter api key');
  expect(calls).toEqual(['auth list --standalone']);
  expect(blocker).toBeNull();
});

onWindows('OpenCode without any sign-in is shown as signed out', async () => {
  const { blocker } = await probeWith('echo No authenticated integrations');
  expect(blocker).toBe('auth_required');
});

onWindows("OpenCode 1, which doesn't know the flag, is asked again without it", async () => {
  const { blocker, calls } = await probeWith(
    'if "%3"=="--standalone" (echo Unknown argument: standalone 1>&2 & exit /b 1)\r\necho 1 credentials',
  );
  expect(calls).toEqual(['auth list --standalone', 'auth list']);
  expect(blocker).toBeNull();
});
