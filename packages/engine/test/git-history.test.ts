import { describe, expect, test } from 'bun:test';
import {
  parseCommitSummary,
  parsePorcelainBlame,
  readGitBlame,
  readGitCommit,
  readGitLog,
} from '../src/git/history';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);

describe('git history readers', () => {
  test('blame names each commit once and run-length encodes the lines', () => {
    const raw = [
      `${A} 1 1 2`,
      'author Li',
      'author-time 1700000000',
      'summary first',
      'filename a.ts',
      '\tone',
      `${A} 2 2`,
      '\t',
      `${B} 3 3 1`,
      'author Claude',
      'author-time 1700000100',
      'summary second',
      '\tthree',
      `${A} 3 4 1`,
      '\tfour\r',
      '',
    ].join('\n');
    const blame = parsePorcelainBlame(raw);
    expect(blame.lines).toEqual(['one', '', 'three', 'four']);
    expect(blame.commits.map((c) => [c.author, c.summary])).toEqual([
      ['Li', 'first'],
      ['Claude', 'second'],
    ]);
    expect(blame.commits[0]?.dateIso).toBe('2023-11-14T22:13:20.000Z');
    expect(blame.spans).toEqual([
      { commit: 0, lines: 2 },
      { commit: 1, lines: 1 },
      { commit: 0, lines: 1 },
    ]);
    expect(blame.truncated).toBe(false);
  });

  test('a file past the line cap is cut, not refused', () => {
    const blame = parsePorcelainBlame(`${A} 1 1 1\n${'\tx\n'.repeat(20_005)}`);
    expect(blame.lines).toHaveLength(20_000);
    expect(blame.truncated).toBe(true);
  });

  test('an owner past the line cap is not added, so the reply stays within its limits', () => {
    const raw = Array.from(
      { length: 20_001 },
      (_, i) => `${i.toString(16).padStart(40, '0')} 1 ${i + 1} 1\n\tx\n`,
    ).join('');
    const blame = parsePorcelainBlame(raw);
    expect(blame.commits).toHaveLength(20_000);
    expect(blame.truncated).toBe(true);
  });

  test('blame tells which file a commit replaced, unquoting its name', () => {
    const blame = parsePorcelainBlame(
      `${A} 1 1 1\nsummary s\nprevious ${B} "\\346\\227\\245.ts"\nfilename b.ts\n\tx\n`,
    );
    expect(blame.commits[0]?.previous).toEqual({ oid: B, filePath: '日.ts' });
  });

  test('a quoted name keeps its emoji, and a path too long for the reply is left out', () => {
    const previous = (name: string) =>
      parsePorcelainBlame(`${A} 1 1 1\nprevious ${B} ${name}\n\tx\n`).commits[0]?.previous;
    expect(previous('"\u{1F600}\\tx.ts"')?.filePath).toBe('\u{1F600}\tx.ts');
    expect(previous('é'.repeat(513))).toBeUndefined();
  });

  test('a log that fails is an error, but a repository without commits is just empty', async () => {
    const read = (headExit: number) =>
      readGitLog(async (args, options) => {
        if (args[0] === 'rev-parse') return { exitCode: headExit, stdout: '' };
        if (!options?.allowNonZero) throw new Error('git failed');
        return { exitCode: 128, stdout: '' };
      }, {});
    expect(await read(1)).toEqual({ commits: [], hasMore: false });
    await expect(read(0)).rejects.toThrow('git failed');
  });

  test('a patch keeps to the wire limits and to the path that was asked for', async () => {
    const patch = async (body: string) =>
      readGitCommit(
        async () => ({
          exitCode: 0,
          stdout: `diff --git "a/\\346\\227\\245.ts" "b/\\346\\227\\245.ts"\n--- "a/\\346\\227\\245.ts"\n+++ "b/\\346\\227\\245.ts"\n${body}`,
        }),
        { oid: A, filePath: '日.ts' },
      );
    const many = await patch(
      Array.from({ length: 550 }, (_, i) => `@@ -${i + 1} +${i + 1} @@\n-a\n+b\n`).join(''),
    );
    expect(many.files[0]?.newPath).toBe('日.ts');
    expect(many.files[0]?.hunks).toHaveLength(512);
    expect(many.truncated).toBe(true);
    const long = await patch(`@@ -0,0 +1 @@\n+${'x'.repeat(65_537)}\n`);
    expect(long.files[0]?.hunks[0]?.lines[0]?.text).toHaveLength(65_536);
    expect(long.truncated).toBe(true);
  });

  test('a commit summary reads statuses, renames, binaries and totals from one output', () => {
    const raw = [
      '\n:1 1 a b M',
      'x.ts',
      ':1 1 a b R090',
      'old.ts',
      'new.ts',
      ':0 1 0 b A',
      'p.png',
      '3\t1\tx.ts',
      '2\t0\t',
      'old.ts',
      'new.ts',
      '-\t-\tp.png',
      '',
    ].join('\0');
    const summary = parseCommitSummary(raw);
    expect(summary.files.map((f) => [f.oldPath, f.newPath, f.status, f.isBinary])).toEqual([
      ['x.ts', 'x.ts', 'modified', false],
      ['old.ts', 'new.ts', 'renamed', false],
      ['p.png', 'p.png', 'added', true],
    ]);
    expect([summary.fileCount, summary.addedCount, summary.removedCount]).toEqual([3, 5, 1]);
  });

  test('a log page asks for one extra commit to learn whether more follow', async () => {
    let argv: readonly string[] = [];
    const page = await readGitLog(
      async (args) => {
        argv = args;
        return {
          exitCode: 0,
          stdout: [A, B]
            .map((o) => `${o}\x1f${o.slice(0, 7)}\x1fLi\x1f2026\x1fs\x1f\x1f\x1e`)
            .join('\n'),
        };
      },
      { limit: 1, skip: 200, rev: A, filePath: 'a[1].ts' },
    );
    expect(page.commits).toHaveLength(1);
    expect(page.hasMore).toBe(true);
    expect(argv).toContain('--skip=200');
    expect(argv).toContain(':(literal)a[1].ts');
  });

  test('blame passes the revision before the path separator; a commit read splits its body', async () => {
    let argv: readonly string[] = [];
    await readGitBlame(
      async (args) => {
        argv = args;
        return { exitCode: 0, stdout: '' };
      },
      { filePath: 'a.ts', rev: B },
    );
    expect(argv).toEqual(['blame', '--porcelain', B, '--', 'a.ts']);
    const detail = await readGitCommit(
      async () => ({ exitCode: 0, stdout: 'why\n\n\x1e\0\n:1 1 a b M\0a.ts\x001\t1\ta.ts\0' }),
      { oid: A },
    );
    expect(detail.body).toBe('why');
    expect(detail.files).toHaveLength(1);
  });
});
