import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import {
  checkSizes,
  countLines,
  isCheckedFile,
  lowerBaseline,
  MAX_LINES,
  measureSizes,
} from './check-file-sizes';

const SCRIPT = resolve(import.meta.dir, 'check-file-sizes.ts');
const BIG = 'packages/engine/src/big.ts';
const roots: string[] = [];

const linesOf = (count: number) => 'x\n'.repeat(count);

function workspace(files: Record<string, string>, baseline: Record<string, number> = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'usagii-file-sizes-'));
  roots.push(root);
  const all = { ...files, 'scripts/file-size-baseline.json': JSON.stringify(baseline) };
  for (const [file, content] of Object.entries(all)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), content);
  }
  return root;
}

function runCli(root: string, ...flags: string[]) {
  const result = Bun.spawnSync(['bun', SCRIPT, '--root', root, ...flags]);
  const baseline = readFileSync(join(root, 'scripts/file-size-baseline.json'), 'utf8');
  return {
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
    baseline: JSON.parse(baseline) as Record<string, number>,
  };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('file-size ratchet', () => {
  test('a new file passes at the limit and fails one line over it', () => {
    expect(checkSizes({ [BIG]: MAX_LINES }, {}).violations).toEqual([]);
    const { violations } = checkSizes({ [BIG]: MAX_LINES + 1 }, {});
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain(`${BIG} [max-file-lines] 501 lines`);
  });

  test('a baselined file passes at its ceiling and fails when it grows', () => {
    expect(checkSizes({ [BIG]: 800 }, { [BIG]: 800 })).toEqual({ violations: [], shrunk: [] });
    expect(checkSizes({ [BIG]: 801 }, { [BIG]: 800 }).violations[0]).toContain(
      '[file-size-ratchet] 801 lines; its ceiling is 800',
    );
  });

  test('a baselined file that shrinks or disappears passes and is reported', () => {
    expect(checkSizes({ [BIG]: 700 }, { [BIG]: 800, 'gone.ts': 900 })).toEqual({
      violations: [],
      shrunk: [`${BIG} 800 -> 700`, 'gone.ts is gone'],
    });
  });

  test('updating the ratchet only lowers or drops ceilings', () => {
    const sizes = { grown: 900, shrunk: 600, small: 400, unlisted: 700 };
    const baseline = { grown: 800, shrunk: 800, small: 800, gone: 800 };
    expect(lowerBaseline(sizes, baseline)).toEqual({ grown: 800, shrunk: 600 });
  });

  test('the command fails on growth, passes on shrink, and locks the shrink in', () => {
    const grown = runCli(workspace({ [BIG]: linesOf(801) }, { [BIG]: 800 }), '--update-ratchet');
    expect(grown.exitCode).toBe(1);
    expect(grown.stderr).toContain('[file-size-ratchet]');
    expect(grown.baseline).toEqual({ [BIG]: 800 });

    const root = workspace({ [BIG]: linesOf(700) }, { [BIG]: 800 });
    const shrunk = runCli(root);
    expect(shrunk.exitCode).toBe(0);
    expect(shrunk.stdout).toContain(`${BIG} 800 -> 700`);
    expect(shrunk.baseline).toEqual({ [BIG]: 800 });
    expect(runCli(root, '--update-ratchet').baseline).toEqual({ [BIG]: 700 });
  });
});

describe('what counts', () => {
  test.each([
    'packages/ui/src/i18n/locales/en.ts',
    'packages/ui/src/i18n/locales/settings/updates.ts',
    'packages/ui/src/primitives/icon/material/icons.generated.ts',
    'packages/engine/src/genui/baml_client/types.ts',
    'packages/engine/src/fixtures/sample.ts',
    'packages/engine/src/turns/wire.test.ts',
    'packages/engine/test/wire.ts',
    'packages/ui/scripts/check-css-build.ts',
    'src-tauri/tests/supervisor_lifecycle.rs',
    'packages/ui/src/assets/logo.svg',
  ])('%s is ignored', (file) => {
    expect(isCheckedFile(file)).toBe(false);
  });

  test.each([
    'packages/engine/src/turns/durable-chat.ts',
    'packages/ui/src/AppShell.tsx',
    'packages/ui/src/styles/shell.css',
    'packages/ui/src/i18n/catalog.ts',
    'src-tauri/src/lib.rs',
  ])('%s is checked', (file) => {
    expect(isCheckedFile(file)).toBe(true);
  });

  test('an oversized excluded file never reaches the check', () => {
    const locale = 'packages/ui/src/i18n/locales/en.ts';
    expect(measureSizes(workspace({ [locale]: linesOf(900), [BIG]: linesOf(3) }))).toEqual({
      [BIG]: 3,
    });
  });

  test('a trailing newline does not count as a line', () => {
    expect(countLines('a.ts', '')).toBe(0);
    expect(countLines('a.ts', 'a\nb')).toBe(2);
    expect(countLines('a.ts', 'a\r\nb\r\n')).toBe(2);
  });

  test('Rust inline test modules are not counted, code around them is', () => {
    const rust = [
      'fn a() {}',
      '#[cfg(test)]',
      'const ONLY_IN_TESTS: u8 = 1;',
      '#[cfg(test)]',
      'mod tests {',
      '    fn b() {',
      '    }',
      '}',
      'fn c() {}',
    ].join('\n');
    expect(countLines('a.rs', rust)).toBe(4);
    expect(countLines('a.ts', rust)).toBe(9);
  });
});
