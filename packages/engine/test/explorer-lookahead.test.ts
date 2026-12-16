import { describe, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Message } from '@usagii/shared';
import { WorktreeBrokerError } from '../src/acp/worktree-broker';
import {
  isIgnoredByRules,
  listWorktreeDirectoryWithLookahead,
  MAX_GITIGNORE_BYTES,
  parseGitignore,
  parseWslScanOutput,
  type WslScanRequest,
} from '../src/git/explorer';
import { createExplorerDirectoryWatcher } from '../src/git/explorer-watcher';
import { WorkspaceService } from '../src/workspace/service';

const WSL_ROOT = '\\\\wsl$\\Ubuntu\\home\\dev\\app';

/** Builds NUL-separated native scan records the way `WSL_SCAN_SCRIPT` prints them. */
function wslOutput(options: {
  readonly root?: string;
  readonly target?: string;
  readonly ignores?: Readonly<Record<string, string>>;
  readonly childIgnores?: Readonly<Record<string, string>>;
  readonly links?: Readonly<Record<string, string>>;
  readonly entries: readonly string[];
  readonly status?: number;
}): string {
  const root = options.root ?? '/home/dev/app';
  const records = [`R\t${root}`, `T\t${options.target ?? root}`];
  for (const [rel, content] of Object.entries(options.ignores ?? {})) {
    records.push(`G\t${rel}\t${Buffer.from(content).toString('base64')}`);
  }
  for (const [child, content] of Object.entries(options.childIgnores ?? {})) {
    records.push(`C\t${child}/.gitignore\t${Buffer.from(content).toString('base64')}`);
  }
  for (const [rel, real] of Object.entries(options.links ?? {})) {
    records.push(`L\t${rel}\t${real}`);
  }
  for (const entry of options.entries) records.push(`E\t${entry}`);
  records.push(`S\t${options.status ?? 0}`);
  return `${records.join('\0')}\0`;
}

function withTempRoot(run: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'usagii-explorer-'));
  try {
    run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe('explorer depth-2 lookahead & WSL2 scanner/watcher', () => {
  test('returns natural-sorted entries with depth-2 lookahead children and respects .gitignore / skipped dirs', () => {
    withTempRoot((root) => {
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
    });
  });

  test('direct and lookahead listings apply intermediate ancestor .gitignore rules identically', () => {
    withTempRoot((root) => {
      mkdirSync(join(root, 'a', 'b'), { recursive: true });
      writeFileSync(join(root, 'a', '.gitignore'), '*.log\n');
      writeFileSync(join(root, 'a', 'b', 'debug.log'), 'x');
      writeFileSync(join(root, 'a', 'b', 'ok.ts'), 'x');

      const viaLookahead = listWorktreeDirectoryWithLookahead(root, 'a', { depth: 2 });
      const direct = listWorktreeDirectoryWithLookahead(root, 'a/b', { depth: 1 });
      expect(viaLookahead.childrenByDir?.['a/b']?.map((e) => e.relPath)).toEqual(['a/b/ok.ts']);
      expect(direct.entries.map((e) => e.relPath)).toEqual(['a/b/ok.ts']);
    });
  });

  test('negated .gitignore rules re-include files in order', () => {
    withTempRoot((root) => {
      writeFileSync(join(root, '.gitignore'), '*.log\n!keep.log\n');
      writeFileSync(join(root, 'debug.log'), 'x');
      writeFileSync(join(root, 'keep.log'), 'x');
      const res = listWorktreeDirectoryWithLookahead(root, '');
      expect(res.entries.map((e) => e.relPath)).toEqual(['.gitignore', 'keep.log']);
    });
    const rules = parseGitignore('*.log\n!keep.log\nkeep.log\n', '');
    // Last match wins: the final line ignores keep.log again.
    expect(isIgnoredByRules('keep.log', false, rules)).toBe(true);
    const scoped = parseGitignore('/build\nsrc/**/gen/\n', 'pkg');
    expect(isIgnoredByRules('pkg/build', true, scoped)).toBe(true);
    expect(isIgnoredByRules('pkg/sub/build', true, scoped)).toBe(false);
    expect(isIgnoredByRules('pkg/src/a/b/gen', true, scoped)).toBe(true);
    expect(isIgnoredByRules('pkg/src/a/b/gen', false, scoped)).toBe(false);
    expect(isIgnoredByRules('other/build', true, scoped)).toBe(false);
  });

  test('reads only regular, bounded .gitignore files', () => {
    withTempRoot((root) => {
      // A directory named .gitignore is not a rules file: no error, nothing hidden.
      mkdirSync(join(root, 'dirignore', '.gitignore'), { recursive: true });
      writeFileSync(join(root, 'dirignore', 'a.log'), 'x');
      const dirCase = listWorktreeDirectoryWithLookahead(root, 'dirignore');
      expect(dirCase.entries.map((e) => e.relPath)).toEqual([
        'dirignore/.gitignore',
        'dirignore/a.log',
      ]);

      // Oversized ignore files are skipped entirely.
      mkdirSync(join(root, 'big'));
      writeFileSync(join(root, 'big', '.gitignore'), `*.log\n${'#'.repeat(MAX_GITIGNORE_BYTES)}`);
      writeFileSync(join(root, 'big', 'a.log'), 'x');
      const bigCase = listWorktreeDirectoryWithLookahead(root, 'big');
      expect(bigCase.entries.map((e) => e.relPath)).toContain('big/a.log');

      // A linked .gitignore (here pointing outside the worktree) is never followed.
      const outside = mkdtempSync(join(tmpdir(), 'usagii-explorer-out-'));
      try {
        writeFileSync(join(outside, 'rules'), '*.log\n');
        mkdirSync(join(root, 'linked'));
        writeFileSync(join(root, 'linked', 'a.log'), 'x');
        let linked = true;
        try {
          symlinkSync(join(outside, 'rules'), join(root, 'linked', '.gitignore'), 'file');
        } catch {
          linked = false; // File symlinks need privileges on some Windows hosts.
        }
        if (linked) {
          const res = listWorktreeDirectoryWithLookahead(root, 'linked');
          expect(res.entries.map((e) => e.relPath)).toContain('linked/a.log');
        }
      } finally {
        rmSync(outside, { recursive: true, force: true });
      }
    });
  });

  test('links to folders inside the worktree are folders; links leaving it are not', () => {
    withTempRoot((root) => {
      const outside = mkdtempSync(join(tmpdir(), 'usagii-explorer-out-'));
      try {
        mkdirSync(join(root, 'real'));
        writeFileSync(join(root, 'real', 'x.ts'), 'x');
        mkdirSync(join(outside, 'secret'));
        // Junctions need no privileges on Windows; other hosts make a directory symlink.
        symlinkSync(join(root, 'real'), join(root, 'inside-link'), 'junction');
        symlinkSync(join(outside, 'secret'), join(root, 'outside-link'), 'junction');

        const res = listWorktreeDirectoryWithLookahead(root, '', { depth: 2 });
        const byPath = new Map(res.entries.map((e) => [e.relPath, e]));
        expect(byPath.get('inside-link')?.isDir).toBe(true);
        expect(byPath.get('outside-link')?.isDir).toBe(false);
        expect(byPath.get('outside-link')?.sizeBytes).toBe(0);
        expect(res.childrenByDir?.['inside-link']?.map((e) => e.relPath)).toEqual([
          'inside-link/x.ts',
        ]);
        expect(
          listWorktreeDirectoryWithLookahead(root, 'inside-link').entries.map((e) => e.relPath),
        ).toEqual(['inside-link/x.ts']);
        expect(() => listWorktreeDirectoryWithLookahead(root, 'outside-link')).toThrow(
          WorktreeBrokerError,
        );
      } finally {
        rmSync(outside, { recursive: true, force: true });
      }
    });
  });

  test('runs one native WSL2 scan when rootPath is a WSL UNC path', () => {
    const calls: WslScanRequest[] = [];
    const res = listWorktreeDirectoryWithLookahead(WSL_ROOT, 'src', {
      depth: 2,
      wslExec: (request) => {
        calls.push(request);
        return wslOutput({
          target: '/home/dev/app/src',
          entries: [
            'd\td\t4096\tcomponents',
            'f\tf\t128\tindex.ts',
            'f\tf\t256\tcomponents/Tree.tsx',
            'd\td\t4096\tnode_modules',
            'f\tf\t64\tnode_modules/pkg.js',
          ],
        });
      },
    });
    expect(calls).toEqual([
      {
        distro: 'Ubuntu',
        linuxRoot: '/home/dev/app',
        linuxTarget: '/home/dev/app/src',
        depth: 2,
        ancestorRels: ['src'],
      },
    ]);
    expect(res.entries.map((e) => e.relPath)).toEqual(['src/components', 'src/index.ts']);
    expect(res.childrenByDir?.['src/components']?.map((e) => e.relPath)).toEqual([
      'src/components/Tree.tsx',
    ]);
  });

  test('native WSL2 listing refuses a target whose real path leaves the root', () => {
    expect(() =>
      listWorktreeDirectoryWithLookahead(WSL_ROOT, 'link/subdir', {
        wslExec: () =>
          wslOutput({ target: '/home/dev/elsewhere/subdir', entries: ['f\tf\t1\tsecret.txt'] }),
      }),
    ).toThrow(WorktreeBrokerError);
    // A root that merely shares a prefix is not containment.
    expect(() =>
      parseWslScanOutput(wslOutput({ target: '/home/dev/app2', entries: [] }), '', 1, false),
    ).toThrow(WorktreeBrokerError);
    // A contained target reached through a link is fine.
    const ok = listWorktreeDirectoryWithLookahead(WSL_ROOT, 'alias', {
      wslExec: () => wslOutput({ target: '/home/dev/app/real', entries: ['f\tf\t1\ta.ts'] }),
    });
    expect(ok.entries.map((e) => e.relPath)).toEqual(['alias/a.ts']);
  });

  test('native WSL2 listing classifies links by their real target and applies .gitignore rules', () => {
    const res = listWorktreeDirectoryWithLookahead(WSL_ROOT, '', {
      depth: 2,
      wslExec: () =>
        wslOutput({
          ignores: { '': '*.log\n!keep.log\ndist/\n' },
          childIgnores: { pkg: '*.tmp\n' },
          links: { 'in-link': '/home/dev/app/pkg', 'out-link': '/etc' },
          entries: [
            'd\td\t0\tpkg',
            'd\td\t0\tdist',
            'l\td\t3\tin-link',
            'l\td\t4\tout-link',
            'f\tf\t5\tdebug.log',
            'f\tf\t5\tkeep.log',
            'f\tf\t5\tpkg/a.tmp',
            'f\tf\t5\tpkg/b.ts',
            'f\tf\t5\tpkg/c.log',
            'f\tf\t5\tdist/out.js',
          ],
        }),
    });
    const byPath = new Map(res.entries.map((e) => [e.relPath, e]));
    expect(res.entries.map((e) => e.relPath)).toEqual(['in-link', 'pkg', 'keep.log', 'out-link']);
    expect(byPath.get('in-link')?.isDir).toBe(true);
    expect(byPath.get('out-link')?.isDir).toBe(false);
    expect(res.childrenByDir?.pkg?.map((e) => e.relPath)).toEqual(['pkg/b.ts']);
    // `find` does not descend linked folders, so they are listed on demand, not claimed empty.
    expect(res.childrenByDir?.['in-link']).toBeUndefined();
  });

  test('native WSL2 depth-2 failure falls back to a depth-1 parent listing', () => {
    const depths: number[] = [];
    const partial = listWorktreeDirectoryWithLookahead(WSL_ROOT, '', {
      depth: 2,
      wslExec: (request) => {
        depths.push(request.depth);
        // An unreadable child makes find exit 1 at depth 2; depth 1 succeeds.
        return request.depth === 2
          ? wslOutput({ entries: ['d\td\t0\tlocked', 'f\tf\t1\ta.ts'], status: 1 })
          : wslOutput({ entries: ['d\td\t0\tlocked', 'f\tf\t1\ta.ts'] });
      },
    });
    expect(depths).toEqual([2, 1]);
    expect(partial.entries.map((e) => e.relPath)).toEqual(['locked', 'a.ts']);
    expect(partial.childrenByDir).toBeUndefined();

    depths.length = 0;
    const overflow = listWorktreeDirectoryWithLookahead(WSL_ROOT, '', {
      depth: 2,
      wslExec: (request) => {
        depths.push(request.depth);
        if (request.depth === 2) throw new Error('stdout maxBuffer length exceeded');
        return wslOutput({ entries: ['f\tf\t1\ta.ts'] });
      },
    });
    expect(depths).toEqual([2, 1]);
    expect(overflow.entries.map((e) => e.relPath)).toEqual(['a.ts']);

    expect(() =>
      listWorktreeDirectoryWithLookahead(WSL_ROOT, '', {
        depth: 1,
        wslExec: () => wslOutput({ entries: [], status: 1 }),
      }),
    ).toThrow();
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

describe('WorkspaceService explorer.watch lifecycle', () => {
  test('watch creates one ref-counted watcher, pushes explorer.dir.changed, and unwatch closes it', async () => {
    const root = mkdtempSync(join(tmpdir(), 'usagii-explorer-watch-'));
    try {
      const created: string[] = [];
      const closed: string[] = [];
      const emitters = new Map<string, (relPath: string) => void>();
      const service = new WorkspaceService({
        worker: {} as never,
        isDir: () => true,
        createExplorerWatcher: (rootPath, options) => {
          created.push(rootPath);
          emitters.set(rootPath, options.onDirChanged);
          return { close: () => closed.push(rootPath) };
        },
      });
      const pushes: Message[] = [];
      const unsubscribe = service.subscribePush((msg) => pushes.push(msg));
      const watch = (watchFlag: boolean, id: string) =>
        service.handleCommand({
          v: 1,
          id,
          type: 'explorer.watch',
          payload: { rootPath: root, watch: watchFlag },
        });

      const first = await watch(true, 'w1');
      expect(first).toMatchObject({
        type: 'explorer.watch.result',
        payload: { rootPath: root, watching: true },
      });
      await watch(true, 'w2');
      expect(created).toEqual([root]);

      emitters.get(root)?.('src');
      expect(pushes).toHaveLength(1);
      expect(pushes[0]).toMatchObject({
        type: 'explorer.dir.changed',
        payload: { rootPath: root, relPath: 'src' },
      });

      // First release keeps the second reference alive; the last one closes the watcher.
      await watch(false, 'w3');
      expect(closed).toEqual([]);
      const last = await watch(false, 'w4');
      expect(last).toMatchObject({ payload: { watching: false } });
      expect(closed).toEqual([root]);

      // A closed watcher's late events are dropped.
      emitters.get(root)?.('late');
      expect(pushes).toHaveLength(1);

      await watch(true, 'w5');
      unsubscribe();
      await service.disposeAll();
      expect(closed).toEqual([root, root]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
