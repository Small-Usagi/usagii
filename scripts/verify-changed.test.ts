import { describe, expect, test } from 'bun:test';
import { selectDirectTests, testCommands } from './verify-changed';

const select = (changed: string[], tests: Record<string, string>, limit?: number) =>
  selectDirectTests(changed, new Map(Object.entries(tests)), limit);

describe('selectDirectTests', () => {
  test('orders edited, same-named, then importing tests and ignores the rest', () => {
    const selection = select(
      ['packages/engine/src/git/diff.ts', 'packages/engine/test/z.test.ts'],
      {
        'packages/engine/test/a.test.ts': "import { d } from '../src/git/diff';",
        'packages/engine/test/diff.test.ts': '',
        'packages/engine/test/other.test.ts': "import { d } from '../src/other/diff-view';",
        'packages/engine/test/z.test.ts': '',
      },
    );
    expect(selection).toEqual({
      run: [
        'packages/engine/test/z.test.ts',
        'packages/engine/test/diff.test.ts',
        'packages/engine/test/a.test.ts',
      ],
      skipped: [],
    });
  });

  test('follows path constants and barrel imports', () => {
    const tests = {
      'packages/engine/test/a.test.ts': "const modulePath = '../src/search/search-index';",
      'packages/engine/test/b.test.ts': "import { x } from '../src/tools';",
    };
    expect(select(['packages/engine/src/search/search-index.ts'], tests).run).toEqual([
      'packages/engine/test/a.test.ts',
    ]);
    expect(select(['packages/engine/src/tools/index.ts'], tests).run).toEqual([
      'packages/engine/test/b.test.ts',
    ]);
  });

  test('a stylesheet selects the tests that read it', () => {
    const tests = {
      'packages/ui/test/a.test.ts': "import { readStyles } from './helpers/read-styles';",
      'packages/ui/test/b.test.ts': "read('src/styles/shell.css')",
      'packages/ui/test/c.test.ts': "read('src/styles/motion.css')",
    };
    expect(select(['packages/ui/src/styles/shell.css'], tests).run).toEqual([
      'packages/ui/test/a.test.ts',
      'packages/ui/test/b.test.ts',
    ]);
  });

  test('caps related tests but never drops an edited one, and lists what it left out', () => {
    const importsIt = "import { d } from '../src/x';";
    const selection = select(
      ['packages/engine/src/x.ts', 'packages/engine/test/edited.test.ts'],
      {
        'packages/engine/test/a.test.ts': importsIt,
        'packages/engine/test/b.test.ts': importsIt,
        'packages/engine/test/edited.test.ts': '',
        'packages/engine/test/slow.integration.test.ts': importsIt,
      },
      1,
    );
    expect(selection).toEqual({
      run: ['packages/engine/test/edited.test.ts', 'packages/engine/test/a.test.ts'],
      skipped: ['packages/engine/test/b.test.ts', 'packages/engine/test/slow.integration.test.ts'],
    });
  });
});

test('testCommands keeps UI isolated and integration tests on their own config', () => {
  expect(testCommands([])).toEqual([]);
  expect(
    testCommands([
      'scripts/a.test.ts',
      'packages/ui/test/b.test.tsx',
      'tests/c.integration.test.ts',
    ]),
  ).toEqual([
    ['bun', 'test', '--parallel=6', '--no-isolate', '--timeout=15000', './scripts/a.test.ts'],
    [
      'bun',
      'test',
      '--parallel=6',
      '--isolate',
      '--timeout=15000',
      './packages/ui/test/b.test.tsx',
    ],
    [
      'bun',
      'test',
      '--config=./bunfig.integration.toml',
      '--isolate',
      '--timeout=30000',
      './tests/c.integration.test.ts',
    ],
  ]);
});
