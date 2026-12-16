import { describe, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listWorktreeDirectoryWithLookahead } from '../src/git/explorer';
import { createExplorerDirectoryWatcher } from '../src/git/explorer-watcher';

describe('explorer depth-2 lookahead & WSL2 scanner/watcher', () => {
  test('returns natural-sorted entries with depth-2 lookahead children and respects .gitignore / skipped dirs', () => {
    const root = mkdtempSync(join(tmpdir(), 'usagii-explorer-'));
    try {
      mkdirSync(join(root, '.git'));
      mkdirSync(join(root, 'node_modules'));
      mkdirSync(join(root, 'dist'));
      mkdirSync(join(root, 'src', 'components'), { recursive: true });
      writeFileSync(join(root, '.gitignore'), 'dist/\n*.log\n');
      writeFileSync(join(root, 'debug.log'), 'ignored');
      writeFileSync(join(root, 'file10.ts'), '10');
      writeFileSync(join(root, 'file2.ts'), '2');
      writeFileSync(join(root, 'src', 'index.ts'), 'export {};');
      writeFileSync(join(root, 'src', 'components', 'Button.tsx'), 'export const B = 1;');

      const res = listWorktreeDirectoryWithLookahead(root, '', { depth: 2 });
      // Directories first, then natural numeric sort for files; .git, node_modules, dist, *.log skipped.
      expect(res.entries.map((e) => e.relPath)).toEqual([
        'src',
        '.gitignore',
        'file2.ts',
        'file10.ts',
      ]);
      expect(res.childrenByDir?.src?.map((e) => e.relPath)).toEqual([
        'src/components',
        'src/index.ts',
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('runs native WSL2 scan when rootPath is a WSL UNC path', () => {
    const calls: Array<[string, string, number]> = [];
    const res = listWorktreeDirectoryWithLookahead('\\\\wsl$\\Ubuntu\\home\\dev\\app', 'src', {
      depth: 2,
      wslExec: (distro, linuxTarget, depth) => {
        calls.push([distro, linuxTarget, depth]);
        return [
          'd\t4096\tcomponents',
          'f\t128\tindex.ts',
          'f\t256\tcomponents/Tree.tsx',
          'd\t4096\tnode_modules',
          'f\t64\tnode_modules/pkg.js',
        ].join('\n');
      },
    });
    expect(calls).toEqual([['Ubuntu', '/home/dev/app/src', 2]]);
    expect(res.entries.map((e) => e.relPath)).toEqual(['src/components', 'src/index.ts']);
    expect(res.childrenByDir?.['src/components']?.map((e) => e.relPath)).toEqual([
      'src/components/Tree.tsx',
    ]);
  });

  test('watcher emits debounced targeted dir invalidation for local and WSL2 inotifywait', async () => {
    const localChanged: string[] = [];
    let emitLocal: ((eventType: string, filename: string | Buffer | null) => void) | undefined;
    const localWatcher = createExplorerDirectoryWatcher('/tmp/repo', {
      debounceMs: 10,
      onDirChanged: (dir) => localChanged.push(dir),
      watchLocal: (_abs, listener) => {
        emitLocal = listener;
        return { close: () => {} };
      },
    });
    emitLocal?.('rename', 'src/a.ts');
    emitLocal?.('rename', 'src/b.ts');
    emitLocal?.('rename', '.git/index');
    await new Promise((r) => setTimeout(r, 30));
    localWatcher.close();
    expect(localChanged).toEqual(['src']);

    const wslChanged: string[] = [];
    const stdout = new EventEmitter();
    let killed = false;
    const wslWatcher = createExplorerDirectoryWatcher(
      '\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo',
      {
        debounceMs: 10,
        onDirChanged: (dir) => wslChanged.push(dir),
        spawnWslInotify: () =>
          ({
            stdout: stdout as unknown as NodeJS.ReadableStream & EventEmitter,
            kill: () => {
              killed = true;
              return true;
            },
          }) as never,
      },
    );
    stdout.emit('data', '/home/dev/repo/packages/ui/\n/home/dev/repo/node_modules/x/\n');
    await new Promise((r) => setTimeout(r, 30));
    wslWatcher.close();
    expect(wslChanged).toEqual(['packages/ui']);
    expect(killed).toBe(true);
  });
});
