import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, readdirSync, rmSync, statSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, normalize } from 'node:path';
import { safeRealpath } from '../git/contained-path';
import { type GitContext, gitArgv, joinGitPath, normalizeGitPath } from '../git/git-context';
import type { GitExecFn, GitExecResult } from '../git/service';
import type { GitRoute } from '../git/which-git';
import { buildDistroArgv } from '../wsl/cli';
import { toWslUnc } from '../wsl/paths';

/** Name prefix of every temporary index directory, native and in a distro's `/tmp`. */
export const SNAPSHOT_TEMP_PREFIX = 'usagii-idx-';
/** Temporary index directories older than this were left by a stopped engine. */
export const SNAPSHOT_TEMP_MAX_AGE_MS = 60 * 60 * 1000;
/** Budget for one snapshot command: a turn waits for its snapshot, so it must end. */
const SNAPSHOT_GIT_TIMEOUT_MS = 60_000;
/** Listings of very large repositories (about a million paths). */
const SNAPSHOT_MAX_OUTPUT_BYTES = 128 * 1024 * 1024;

const SNAPSHOT_TEMP_DIR = /^usagii-idx-[0-9a-f-]{36}$/;
const FILTER_KEY = /^filter\.([\s\S]*)\.(?:clean|smudge|process|required)$/;

/**
 * Settings of the user's own (global or system) config a snapshot must keep to see the same
 * files Git shows them. None of them can start a program.
 */
const PASSED_SETTINGS = [
  'core.autocrlf',
  'core.checkstat',
  'core.eol',
  'core.filemode',
  'core.ignorecase',
  'core.longpaths',
  'core.precomposeunicode',
  'core.symlinks',
  'core.trustctime',
] as const;

export interface HardenedGitRunOptions {
  readonly stdin?: string;
  /** Extra variables of this one call. */
  readonly env?: Readonly<Record<string, string>>;
  /** Keep the first this many bytes of output (`truncated`) where more would fail the command. */
  readonly truncateAtBytes?: number;
}

/** Thrown when a snapshot command fails; carries the Git subcommand only, never output. */
export class SnapshotGitError extends Error {
  constructor(readonly command: string) {
    super(`git ${command} failed`);
    this.name = 'SnapshotGitError';
  }
}

export interface HardenedGit {
  readonly ctx: GitContext;
  /** Names of every configured filter driver (`filter.<name>.*`), all neutralized. */
  readonly filterDrivers: readonly string[];
  /** Runs one Git command on the isolated index. */
  run(args: readonly string[], options?: HardenedGitRunOptions): Promise<GitExecResult>;
  /** Like {@link run}, throwing {@link SnapshotGitError} on a non-zero exit. */
  must(args: readonly string[], options?: HardenedGitRunOptions): Promise<GitExecResult>;
  /** Path of a file in the private temporary directory: as Git sees it and as this process does. */
  tempPath(name: string): { readonly git: string; readonly fs: string };
  /**
   * Copies the repository's real index (read only) over the isolated one; `false` when absent. The
   * copy keeps the original's time: Git re-reads files changed in the second their index was written,
   * and a newer copy would make it trust their old state.
   */
  seedFromRealIndex(): Promise<boolean>;
}

/** `git config --null --list` output as last-value-wins pairs (a key without a value is `true`). */
export function parseConfigList(stdout: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const entry of stdout.split('\0')) {
    if (!entry) continue;
    const nl = entry.indexOf('\n');
    if (nl < 0) out.set(entry, 'true');
    else out.set(entry.slice(0, nl), entry.slice(nl + 1));
  }
  return out;
}

/** `GIT_CONFIG_COUNT` variables for `pairs`; unlike `-c`, a `=` in a key stays part of the key. */
export function configEnv(pairs: readonly (readonly [string, string])[]): Record<string, string> {
  const env: Record<string, string> = { GIT_CONFIG_COUNT: String(pairs.length) };
  pairs.forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = key;
    env[`GIT_CONFIG_VALUE_${i}`] = value;
  });
  return env;
}

/**
 * Overrides that keep any Git command on a repository from starting its hooks or its file system
 * monitor. {@link withHardenedGit} adds the rest (filters, isolated config, isolated index).
 */
export const NO_HOOKS_CONFIG: readonly (readonly [string, string])[] = [
  ['core.fsmonitor', 'false'],
  ['core.hooksPath', '/dev/null'],
];

/**
 * The checkout `route` points into; `null` when Git finds none. The user's own config decides
 * whether the folder is trusted, and the repository's hooks and monitor are not started.
 */
export async function resolveGitContext(
  execGit: GitExecFn,
  route: GitRoute,
): Promise<GitContext | null> {
  const env = { ...configEnv(NO_HOOKS_CONFIG), GIT_OPTIONAL_LOCKS: '0' };
  const res = await execGit(
    gitArgv(route, ['rev-parse', '--show-toplevel', '--absolute-git-dir'], env),
    { timeoutMs: SNAPSHOT_GIT_TIMEOUT_MS, ...(route.env === 'windows' ? { env } : {}) },
  ).catch(() => null);
  if (res?.exitCode !== 0) return null;
  const [gitTop, gitDir] = res.stdout.split(/\r?\n/).map((l) => l.trim());
  if (!gitTop || !gitDir) return null;
  const bin = route.command[0] ?? 'git';
  const topRoute: GitRoute = { ...route, command: [bin, '-C', gitTop] };
  const fsTop =
    route.env === 'wsl' ? toWslUnc(route.distro, gitTop) : safeRealpath(normalize(gitTop));
  return { route, topRoute, gitTop, fsTop, gitDir };
}

/**
 * The effective config of the checkout `route` points into. Listing it starts nothing; it runs with
 * the user's own config so their settings are seen.
 */
export function listGitConfig(execGit: GitExecFn, route: GitRoute): Promise<GitExecResult> {
  return readGitConfig(execGit, route, ['--null', '--list']);
}

function readGitConfig(
  execGit: GitExecFn,
  route: GitRoute,
  args: readonly string[],
): Promise<GitExecResult> {
  const env = { GIT_OPTIONAL_LOCKS: '0' };
  return execGit(gitArgv(route, ['config', ...args], env), {
    timeoutMs: SNAPSHOT_GIT_TIMEOUT_MS,
    ...(route.env === 'windows' ? { env } : {}),
  });
}

/**
 * `Promise.all` for commands that run side by side on one private index: it fails only once all of
 * them have ended, so none still reads the index while it is being removed. Commands that write the
 * index must not be run this way.
 */
export async function allSettledOrThrow<const T extends readonly Promise<unknown>[]>(
  commands: T,
): Promise<{ -readonly [K in keyof T]: Awaited<T[K]> }> {
  await Promise.allSettled(commands);
  return Promise.all(commands);
}

async function allocateTempDir(
  execGit: GitExecFn,
  ctx: GitContext,
  tempRoot: string,
): Promise<{ readonly git: string; readonly fs: string; readonly dispose: () => Promise<void> }> {
  const name = `${SNAPSHOT_TEMP_PREFIX}${randomUUID()}`;
  if (ctx.route.env === 'wsl') {
    const { distro } = ctx.route;
    const dir = `/tmp/${name}`;
    const inDistro = (command: readonly string[]) =>
      execGit(['wsl.exe', ...buildDistroArgv(distro, command)], {
        timeoutMs: SNAPSHOT_GIT_TIMEOUT_MS,
      });
    const made = await inDistro(['mkdir', '-m', '700', dir]);
    if (made.exitCode !== 0) throw new SnapshotGitError('mkdir');
    return {
      git: dir,
      fs: toWslUnc(distro, dir),
      dispose: async () => {
        await inDistro(['rm', '-rf', dir]).catch(() => undefined);
      },
    };
  }
  mkdirSync(tempRoot, { recursive: true });
  const dir = join(tempRoot, name);
  // The directory is private, so files Git creates in it with its own mode are too.
  mkdirSync(dir, { mode: 0o700 });
  return {
    git: dir,
    fs: dir,
    dispose: async () => {
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
      } catch {
        // Held open (e.g. by a virus scanner): the next engine start sweeps it.
      }
    },
  };
}

/**
 * @primitive withHardenedGit (`packages/engine/src/checkpoints/hardened-git.ts`)
 * @invariants
 * - Every command runs on a private temporary index (`GIT_INDEX_FILE`), checked before the first
 *   write (`rev-parse --git-path index`); the repository's real index is only ever copied from.
 * - The overrides below are checked in the same call (`--git-path hooks`). Git before 2.31 ignores
 *   `GIT_CONFIG_COUNT`, so filters would run and LFS files would be stored as pointers: such a Git
 *   is refused with {@link SnapshotGitError} and the caller copies files instead.
 * - Nothing the repository configures can start a program: hooks, `core.fsmonitor`, transports and
 *   lazy fetches are off, and every filter driver of the *effective* config (includes and
 *   per-worktree config too) has a blank `clean`, `smudge` and `process` and `required=false`.
 *   Overrides travel as `GIT_CONFIG_COUNT`, so a `=` in a driver name cannot defeat them.
 * - System and global config are off. The user's own ignore file, attributes file, line-ending and
 *   file system settings are passed on, and only this checkout is marked `safe.directory`, which
 *   the caller established by resolving `ctx` with the user's config.
 * - Commands go through the caller's `GitExecFn` (`defaultGitExec`: no shell, hidden window,
 *   filtered environment, time and output limits). In WSL the index lives in the distro's `/tmp`
 *   and no Windows path is passed.
 * - The temporary directory (mode `0700`) is removed when `fn` settles.
 * @consumers `CheckpointManager` (capture, restore, refs), `withSwitchGit`,
 *   `packages/engine/test/snapshot-security.integration.test.ts`
 */
export async function withHardenedGit<T>(
  input: {
    readonly execGit: GitExecFn;
    readonly ctx: GitContext;
    readonly tempRoot?: string;
    /** {@link listGitConfig} of the same checkout, when the caller already has it. */
    readonly listedConfig?: GitExecResult;
  },
  fn: (git: HardenedGit) => Promise<T>,
): Promise<T> {
  const { execGit, ctx } = input;
  const listed = input.listedConfig ?? (await listGitConfig(execGit, ctx.topRoute));
  if (listed.exitCode !== 0) throw new SnapshotGitError('config');
  const config = parseConfigList(listed.stdout);
  const filterDrivers = [
    ...new Set([...config.keys()].flatMap((key) => FILTER_KEY.exec(key)?.[1] ?? [])),
  ];
  const userFile = async (key: string): Promise<(readonly [string, string])[]> => {
    if (!config.has(key)) return [];
    // `--type=path` expands `~/` the way Git does.
    const res = await readGitConfig(execGit, ctx.topRoute, ['--null', '--type=path', '--get', key]);
    const value = res.stdout.split('\0', 1)[0] ?? '';
    return res.exitCode === 0 && value ? [[key, value]] : [];
  };
  const [excludes, attributes] = await Promise.all([
    userFile('core.excludesfile'),
    userFile('core.attributesfile'),
  ]);

  const temp = await allocateTempDir(execGit, ctx, input.tempRoot ?? tmpdir());
  try {
    const inTemp = (base: string, name: string) =>
      ctx.route.env === 'wsl' ? `${base}/${name}` : join(base, name);
    const index = inTemp(temp.git, 'index');
    // Never created, and only this user can write to its parent.
    const noHooks = inTemp(temp.git, 'no-hooks');
    const pairs: (readonly [string, string])[] = [
      ['safe.directory', ctx.gitTop],
      ['core.fsmonitor', 'false'],
      ['core.untrackedCache', 'false'],
      ['core.splitIndex', 'false'],
      ['core.hooksPath', noHooks],
      ['core.safecrlf', 'false'],
      ['core.quotePath', 'false'],
      ['commit.gpgSign', 'false'],
      ['gc.auto', '0'],
      ['maintenance.auto', 'false'],
      ['protocol.allow', 'never'],
      ...excludes,
      ...attributes,
    ];
    for (const key of PASSED_SETTINGS) {
      const value = config.get(key);
      if (value !== undefined) pairs.push([key, value]);
    }
    for (const name of filterDrivers) {
      pairs.push(
        [`filter.${name}.clean`, ''],
        [`filter.${name}.smudge`, ''],
        [`filter.${name}.process`, ''],
        [`filter.${name}.required`, 'false'],
      );
    }
    const baseEnv: Record<string, string> = {
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL:
        ctx.route.env === 'windows' && process.platform === 'win32' ? 'NUL' : '/dev/null',
      GIT_TERMINAL_PROMPT: '0',
      GIT_LFS_SKIP_SMUDGE: '1',
      GIT_NO_LAZY_FETCH: '1',
      GIT_ALLOW_PROTOCOL: 'none',
      GIT_OPTIONAL_LOCKS: '0',
      GIT_LITERAL_PATHSPECS: '0',
      LC_ALL: 'C',
      ...configEnv(pairs),
      GIT_INDEX_FILE: index,
    };
    const run: HardenedGit['run'] = (args, options = {}) => {
      const env = { ...baseEnv, ...options.env };
      return execGit(gitArgv(ctx.topRoute, args, env), {
        timeoutMs: SNAPSHOT_GIT_TIMEOUT_MS,
        maxOutputBytes: options.truncateAtBytes ?? SNAPSHOT_MAX_OUTPUT_BYTES,
        ...(options.truncateAtBytes !== undefined ? { truncateOverflow: true } : {}),
        ...(ctx.route.env === 'windows' ? { env } : {}),
        ...(options.stdin !== undefined ? { stdin: options.stdin } : {}),
      });
    };
    const must: HardenedGit['must'] = async (args, options) => {
      const res = await run(args, options);
      if (res.exitCode !== 0) throw new SnapshotGitError(args[0] ?? '');
      return res;
    };
    // A runner that drops `env` would work on the real index, and an old Git would run the
    // repository's filters: refuse both before the first write.
    const probe = await must(['rev-parse', '--git-path', 'index', '--git-path', 'hooks']);
    const [usedIndex = '', usedHooks = ''] = probe.stdout.split(/\r?\n/).map((l) => l.trim());
    if (
      normalizeGitPath(usedIndex) !== normalizeGitPath(index) ||
      normalizeGitPath(usedHooks) !== normalizeGitPath(noHooks)
    ) {
      throw new SnapshotGitError('rev-parse');
    }
    return await fn({
      ctx,
      filterDrivers,
      run,
      must,
      tempPath: (name) => ({
        git: inTemp(temp.git, name),
        fs: ctx.route.env === 'wsl' ? `${temp.fs}\\${name}` : join(temp.fs, name),
      }),
      seedFromRealIndex: async () => {
        const real = joinGitPath(ctx, 'index');
        if (ctx.route.env === 'wsl') {
          const res = await execGit(
            ['wsl.exe', ...buildDistroArgv(ctx.route.distro, ['cp', '-p', real, index])],
            { timeoutMs: SNAPSHOT_GIT_TIMEOUT_MS },
          );
          return res.exitCode === 0;
        }
        try {
          const { atime, mtimeMs } = statSync(real);
          copyFileSync(real, index);
          utimesSync(index, atime, Math.floor(mtimeMs / 1000));
          return true;
        } catch {
          return false;
        }
      },
    });
  } finally {
    await temp.dispose();
  }
}

/**
 * Deletes native temporary index directories a stopped engine left in `tempRoot` more than an hour
 * ago. Only names this module creates are touched. Returns how many were removed; never throws.
 */
export function sweepSnapshotTempDirs(
  tempRoot: string = tmpdir(),
  now: number = Date.now(),
): number {
  let removed = 0;
  let names: string[];
  try {
    names = readdirSync(tempRoot);
  } catch {
    return 0;
  }
  for (const name of names) {
    if (!SNAPSHOT_TEMP_DIR.test(name)) continue;
    const dir = join(tempRoot, name);
    try {
      if (now - statSync(dir).mtimeMs < SNAPSHOT_TEMP_MAX_AGE_MS) continue;
      rmSync(dir, { recursive: true, force: true });
      removed += 1;
    } catch {
      // In use or not ours: left for the next start.
    }
  }
  return removed;
}

/**
 * The same sweep inside a WSL distro's `/tmp`. Called on the first snapshot in a distro, never at
 * engine start, because starting it would boot a stopped distro.
 */
export async function sweepWslSnapshotTempDirs(execGit: GitExecFn, distro: string): Promise<void> {
  const args = [
    'find',
    '/tmp',
    '-maxdepth',
    '1',
    '-type',
    'd',
    '-name',
    `${SNAPSHOT_TEMP_PREFIX}*`,
  ];
  await execGit(
    [
      'wsl.exe',
      ...buildDistroArgv(distro, [...args, '-mmin', '+60', '-exec', 'rm', '-rf', '{}', '+']),
    ],
    { timeoutMs: SNAPSHOT_GIT_TIMEOUT_MS },
  ).catch(() => undefined);
}
