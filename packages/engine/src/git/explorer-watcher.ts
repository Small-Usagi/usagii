import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { type FSWatcher, watch } from 'node:fs';
import { relative, resolve } from 'node:path';
import { classifyPath } from '../wsl/paths';

export interface ExplorerWatcherHandle {
  close(): void;
}

export interface ExplorerWatcherOptions {
  readonly debounceMs?: number;
  readonly onDirChanged: (relDirPath: string) => void;
  /** Injectable local watcher factory for deterministic tests. */
  readonly watchLocal?: (
    absPath: string,
    listener: (eventType: string, filename: string | Buffer | null) => void,
  ) => ExplorerWatcherHandle;
  /** Injectable WSL2 `inotifywait` process factory for deterministic tests. */
  readonly spawnWslInotify?: (
    distro: string,
    linuxRoot: string,
  ) => Pick<ChildProcessWithoutNullStreams, 'stdout' | 'kill'>;
}

function normalizeRelDir(relPath: string): string {
  const cleaned = relPath.replaceAll('\\', '/').replace(/^\/+|\/+$/g, '');
  if (!cleaned || cleaned === '.') return '';
  return cleaned;
}

/** Spawns `inotifywait` and swallows spawn errors (missing `wsl.exe`), which would otherwise throw. */
function spawnInotify(
  command: string,
  args: readonly string[],
  opts: { readonly windowsHide: boolean },
): ChildProcessWithoutNullStreams {
  const child = spawn(command, [...args], opts);
  child.on('error', () => undefined);
  return child;
}

function parentDirOf(relPath: string): string {
  const normalized = normalizeRelDir(relPath);
  const idx = normalized.lastIndexOf('/');
  return idx > 0 ? normalized.slice(0, idx) : '';
}

/**
 * Watches a workspace root for directory changes and emits debounced, affected `relDirPath`
 * invalidations. Local workspaces use native `fs.watch`; WSL2 workspaces run `inotifywait`
 * natively inside the WSL2 distro (`wsl.exe -d <distro> --exec inotifywait ...`).
 *
 * @primitive createExplorerDirectoryWatcher
 * @invariants
 * - Emits only the affected relative directory path (`''` for root, `'src/components'` for nested)
 *   so consumers invalidate strictly the changed directory rather than clearing the entire tree cache.
 * - Debounces burst filesystem events per directory (`debounceMs`, default 75ms).
 * - Cleans up all timers, `FSWatcher`, and child `inotifywait` processes on `close()`; watcher and
 *   spawn `error` events are swallowed so a vanished root or missing `wsl.exe` never crashes the engine.
 * @consumers `WorkspaceService` (`explorer.watch`, which pushes `explorer.dir.changed` that
 * `FileExplorerPane` forwards to `DirectoryCacheStore.invalidateDir`)
 */
export function createExplorerDirectoryWatcher(
  rootPath: string,
  options: ExplorerWatcherOptions,
): ExplorerWatcherHandle {
  const debounceMs = options.debounceMs ?? 75;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  let closed = false;

  const scheduleEmit = (relDir: string): void => {
    if (closed) return;
    const normalized = normalizeRelDir(relDir);
    if (
      normalized === '.git' ||
      normalized.startsWith('.git/') ||
      normalized === 'node_modules' ||
      normalized.startsWith('node_modules/')
    ) {
      return;
    }
    const existing = timers.get(normalized);
    if (existing !== undefined) clearTimeout(existing);
    const timer = setTimeout(() => {
      timers.delete(normalized);
      if (!closed) options.onDirChanged(normalized);
    }, debounceMs);
    timers.set(normalized, timer);
  };

  let classified: ReturnType<typeof classifyPath> | null = null;
  try {
    classified = classifyPath(rootPath);
  } catch {
    classified = null;
  }

  let localHandle: ExplorerWatcherHandle | null = null;
  let wslProc: Pick<ChildProcessWithoutNullStreams, 'stdout' | 'kill'> | null = null;

  if (classified?.kind === 'wsl' && (process.platform === 'win32' || options.spawnWslInotify)) {
    const linuxRoot = classified.linuxPath.replace(/\/+$/, '') || '/';
    try {
      wslProc = options.spawnWslInotify
        ? options.spawnWslInotify(classified.distro, linuxRoot)
        : spawnInotify(
            'wsl.exe',
            [
              '-d',
              classified.distro,
              '--exec',
              'inotifywait',
              '-m',
              '-r',
              '--exclude',
              '(^|/)(\\.git|node_modules)(/|$)',
              '-e',
              'create,delete,moved_from,moved_to',
              '--format',
              '%w',
              linuxRoot,
            ],
            { windowsHide: true },
          );
      let buffer = '';
      wslProc.stdout.on('data', (chunk: Buffer | string) => {
        if (closed) return;
        buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';
        for (const rawLine of lines) {
          const watchedDir = rawLine.trim().replace(/\/+$/, '');
          if (!watchedDir) continue;
          if (watchedDir === linuxRoot) {
            scheduleEmit('');
          } else if (watchedDir.startsWith(`${linuxRoot}/`)) {
            scheduleEmit(watchedDir.slice(linuxRoot.length + 1));
          }
        }
      });
    } catch {
      wslProc = null;
    }
  } else {
    const absRoot = resolve(rootPath);
    const onLocalEvent = (_eventType: string, filename: string | Buffer | null): void => {
      if (closed) return;
      if (!filename) {
        scheduleEmit('');
        return;
      }
      const rawName = typeof filename === 'string' ? filename : filename.toString('utf8');
      const normalized = normalizeRelDir(
        rawName.includes(absRoot) ? relative(absRoot, rawName) : rawName,
      );
      scheduleEmit(parentDirOf(normalized));
    };
    try {
      if (options.watchLocal) {
        localHandle = options.watchLocal(absRoot, onLocalEvent);
      } else {
        const watcher: FSWatcher = watch(absRoot, { recursive: true }, onLocalEvent);
        // A removed or unreadable root emits `error`; without a listener it would crash the engine.
        watcher.on('error', () => undefined);
        localHandle = { close: () => watcher.close() };
      }
    } catch {
      localHandle = null;
    }
  }

  return {
    close() {
      closed = true;
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      localHandle?.close();
      localHandle = null;
      if (wslProc) {
        try {
          wslProc.kill();
        } catch {
          // Ignore already-exited watcher process.
        }
        wslProc = null;
      }
    },
  };
}
