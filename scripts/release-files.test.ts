import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { notesFor, updateManifest } from './release-files';
import { stampChangelog } from './version';

const CHANGELOG = `# Changelog

## Unreleased

- Later

## 0.2.0-beta.1 - 2026-12-24

### New

- **Updates.** Inside the app.

## 0.1.0 - 2026-12-04

Nothing listed.
`;
const dirs: string[] = [];
const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'usagii-release-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('a release takes its text and date from its section, and needs one', () => {
  expect(notesFor(CHANGELOG, 'v0.2.0-beta.1')).toEqual({
    date: '2026-12-24',
    body: '### New\n\n- **Updates.** Inside the app.',
  });
  expect(() => notesFor(CHANGELOG, 'v0.1.0')).toThrow('no notes');
  expect(() => notesFor(CHANGELOG, 'v9.0.0')).toThrow('no notes');
});

test('latest.json points at the one installer of this tag with its signature', () => {
  const dir = temp();
  expect(() => updateManifest(CHANGELOG, 'v0.2.0-beta.1', dir)).toThrow('found 0');
  writeFileSync(join(dir, 'Usagii_0.2.0-beta.1_x64-setup.exe'), 'installer');
  writeFileSync(join(dir, 'Usagii_0.2.0-beta.1_x64-setup.exe.sig'), 'signature\n');
  expect(updateManifest(CHANGELOG, 'v0.2.0-beta.1', dir)).toMatchObject({
    version: '0.2.0-beta.1',
    pub_date: '2026-12-24T00:00:00Z',
    platforms: {
      'windows-x86_64': {
        signature: 'signature',
        url: 'https://github.com/Small-Usagi/usagii/releases/download/v0.2.0-beta.1/Usagii_0.2.0-beta.1_x64-setup.exe',
      },
    },
  });
});

test('a version bump dates the unreleased notes once', () => {
  const dir = temp();
  expect(stampChangelog(dir, '0.3.0', '2027-01-02')).toBe(false);
  writeFileSync(join(dir, 'CHANGELOG.md'), CHANGELOG);
  expect(stampChangelog(dir, '0.3.0', '2027-01-02')).toBe(true);
  expect(readFileSync(join(dir, 'CHANGELOG.md'), 'utf8')).toContain('## 0.3.0 - 2027-01-02');
  expect(stampChangelog(dir, '0.4.0', '2027-01-03')).toBe(false);
});
