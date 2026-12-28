import { type FSWatcher, watch } from 'node:fs';
import { open, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { classifyPath, toWslUnc } from '../wsl/paths';

export type GitEvent =
  | 'git.push'
  | 'git.pull'
  | 'git.merge'
  | 'git.fetch'
  | 'git.commit'
  | 'git.branch_switch';

const MAX_READ_BYTES = 64 * 1024;
const MAX_REMOTE_LOGS = 2_000;
/** Git writes several files per command. */
const QUIET_MS = 300;

/** What Git wrote into the log of `HEAD`, or null for a command no trigger is about. */
export function gitEventOf(message: string): GitEvent | null {
  if (message.startsWith('commit (merge)')) return 'git.merge';
  if (message.startsWith('commit')) return 'git.commit';
  if (/^pull\b/.test(message)) return 'git.pull';
  if (message.startsWith('merge ')) return 'git.merge';
  const moved = /^checkout: moving from (.+) to (.+)$/.exec(message);
  return moved && moved[1] !== moved[2] ? 'git.branch_switch' : null;
}

interface GitFolders {
  /** This checkout's own folder: `HEAD` and `FETCH_HEAD`. */
  readonly own: string;
  /** Shared by all worktrees of the repository: branches and remotes. */
  readonly common: string;
}

const canonical = (path: string): Promise<string> => realpath(path).catch(() => resolve(path));
const mapKey = (path: string): string => (process.platform === 'win32' ? path.toLowerCase() : path);

async function foldersOf(root: string): Promise<GitFolders | null> {
  for (let folder = root; ; folder = dirname(folder)) {
    const path = join(folder, '.git');
    const info = await stat(path).catch(() => null);
    if (info?.isDirectory()) {
      const resolved = await canonical(path);
      return { own: resolved, common: resolved };
    }
    if (info?.isFile()) {
      const link = /^gitdir:\s*(.+?)\s*$/m.exec(await readFile(path, 'utf8'))?.[1];
      if (!link) return null;
      const place = classifyPath(root);
      const rawOwn =
        place.kind === 'wsl' && link.startsWith('/')
          ? toWslUnc(place.distro, link)
          : isAbsolute(link)
            ? link
            : join(folder, link);
      const own = await canonical(rawOwn);
      const common = await readFile(join(own, 'commondir'), 'utf8').catch(() => '');
      return {
        own,
        common: common.trim() ? await canonical(join(own, common.trim())) : own,
      };
    }
    if (dirname(folder) === folder) return null;
  }
}

const sizeOf = async (path: string): Promise<number> =>
  (await stat(path).catch(() => null))?.size ?? 0;

/** The messages added to a log since it was `from` bytes long. */
async function newMessages(path: string, from: number, to: number): Promise<string[]> {
  if (to <= from) return [];
  const start = Math.max(from, to - MAX_READ_BYTES);
  const file = await open(path, 'r').catch(() => null);
  if (!file) return [];
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(to - start), 0, to - start, start);
    return buffer
      .toString('utf8', 0, bytesRead)
      .split('\n')
      .flatMap((line) => line.split('\t')[1] ?? []);
  } finally {
    await file.close();
  }
}

async function remoteLogs(common: string): Promise<Map<string, number>> {
  const base = join(common, 'logs', 'refs', 'remotes');
  const entries = await readdir(base, { recursive: true, withFileTypes: true }).catch(() => []);
  const files = entries.filter((entry) => entry.isFile()).slice(0, MAX_REMOTE_LOGS);
  return new Map(
    await Promise.all(
      files.map(async (entry): Promise<[string, number]> => {
        const path = join(entry.parentPath, entry.name);
        return [path, await sizeOf(path)];
      }),
    ),
  );
}

interface Checkout {
  readonly head: number;
  readonly fetchedAt: number;
}

/**
 * @primitive GitWatch
 * @invariants
 * - Reads what Git itself logged (`logs/HEAD`, `logs/refs/remotes`, `FETCH_HEAD`), so it sees commands from any
 *   program and knows a push from a fetch. Never runs `git`, never polls.
 * - The first look at a folder only remembers; later ones say what happened since, each kind once.
 * - Usagii's own background fetch leaves no `FETCH_HEAD` and says nothing. A push counts once, although all
 *   worktrees of a repository share its log.
 * - A folder on this computer is watched and calls `onChange`; one inside WSL is only looked at when asked, because
 *   opening it would start the distro.
 * @consumers `AutomationTriggers`
 */
export class GitWatch {
  private readonly checkouts = new Map<string, Checkout>();
  private readonly remotes = new Map<string, Map<string, number>>();
  private readonly watchers = new Map<string, () => void>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly onChange: (root: string) => void) {}

  /** What happened since the last look. One look at a time, so nothing is reported twice. */
  look(root: string): Promise<GitEvent[]> {
    const looked = this.queue.then(() => this.lookNow(root)).catch(() => []);
    this.queue = looked;
    return looked;
  }

  /** Watches exactly these folders from now on. */
  async watch(roots: ReadonlySet<string>): Promise<void> {
    for (const [root, stop] of this.watchers) {
      if (roots.has(root)) continue;
      stop();
      this.watchers.delete(root);
      this.checkouts.delete(root);
    }
    for (const root of roots) {
      if (this.watchers.has(root)) continue;
      let isWindows = false;
      try {
        isWindows = classifyPath(root).kind === 'windows';
      } catch {
        continue;
      }
      if (!isWindows) continue;
      // Unique claim sentinel before the first await so concurrent watch/close never leak a watcher.
      const claim = (): void => undefined;
      this.watchers.set(root, claim);
      await this.look(root);
      const folders = await foldersOf(root).catch(() => null);
      if (this.watchers.get(root) !== claim) continue;
      if (!folders) {
        this.watchers.delete(root);
        continue;
      }
      this.watchers.set(root, this.open(root, folders));
    }
  }

  close(): void {
    for (const stop of this.watchers.values()) stop();
    this.watchers.clear();
    this.checkouts.clear();
    this.remotes.clear();
  }

  private open(root: string, { own, common }: GitFolders): () => void {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const changed = (): void => {
      clearTimeout(timer);
      timer = setTimeout(() => this.onChange(root), QUIET_MS);
      timer.unref?.();
    };
    const open: FSWatcher[] = [];
    for (const folder of new Set([join(own, 'logs'), join(common, 'logs')])) {
      try {
        const watcher = watch(folder, { recursive: true, persistent: false }, changed);
        watcher.on('error', () => watcher.close());
        open.push(watcher);
      } catch {
        // A repository without a commit has no logs yet; the window's focus is looked at too.
      }
    }
    return () => {
      clearTimeout(timer);
      for (const watcher of open) watcher.close();
    };
  }

  private async lookNow(root: string): Promise<GitEvent[]> {
    const folders = await foldersOf(root);
    if (!folders) return [];
    const events = new Set<GitEvent>();

    const headLog = join(folders.own, 'logs', 'HEAD');
    const fetchHead = await stat(join(folders.own, 'FETCH_HEAD')).catch(() => null);
    const checkout = { head: await sizeOf(headLog), fetchedAt: fetchHead?.mtimeMs ?? 0 };
    const before = this.checkouts.get(root);
    this.checkouts.set(root, checkout);
    if (before) {
      for (const message of await newMessages(headLog, before.head, checkout.head)) {
        const event = gitEventOf(message);
        if (event) events.add(event);
      }
      if (checkout.fetchedAt > before.fetchedAt && !events.has('git.pull')) events.add('git.fetch');
    }

    const commonKey = mapKey(folders.common);
    const logs = await remoteLogs(folders.common);
    const known = this.remotes.get(commonKey);
    this.remotes.set(commonKey, logs);
    if (known) {
      for (const [path, size] of logs) {
        const messages = await newMessages(path, known.get(path) ?? 0, size);
        if (messages.some((message) => message === 'update by push')) events.add('git.push');
      }
    }
    return [...events];
  }
}
