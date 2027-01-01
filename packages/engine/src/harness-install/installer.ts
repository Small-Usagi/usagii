import { createHash, randomUUID } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { readdir, rm, stat } from 'node:fs/promises';
import { delimiter, dirname, join, relative, resolve, sep } from 'node:path';
import {
  ACP_CERTIFIABLE_HARNESS_IDS,
  type HarnessInstall,
  type HarnessInstallError,
} from '@usagii/shared';
import { z } from 'zod';
import { acpHandshake } from '../acp/handshake';
import { compareSemver, type HarnessRegistry } from '../acp/registry';
import { buildSafeChildEnv, terminateProcessTree } from '../acp/transport/process-tree';
import { windowsCmdExe } from '../process/windows-cmd';
import {
  checkedRelease,
  createAcpRegistry,
  type Fetch,
  type HarnessDownload,
  latestRelease,
} from './acp-registry';
import { HARNESS_SOURCES, type HarnessSource } from './catalog';

type Phase = NonNullable<HarnessInstall['job']>['phase'];

const PROGRESS_EVERY_MS = 700;
const HANDSHAKE_TIMEOUT_MS = 30_000;
const UPDATE_CHECK_EVERY_MS = 6 * 60 * 60_000;
const NETWORK_ENV = ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'NODE_EXTRA_CA_CERTS'];

const recordSchema = z.object({
  version: z.string().min(1).max(64),
  /** Folder under `agents`. */
  folder: z.string().min(1).max(200),
  /** Commands in `bin` that belong to it. */
  commands: z.array(z.string().min(1).max(64)).min(1),
  /** What starts ACP mode, when that differs from the built-in manifest. */
  args: z.array(z.string()).optional(),
  /** Folder of the private Bun it runs on; missing for the vendor's own programs. */
  runtime: z.string().optional(),
  bytes: z.int().nonnegative(),
});
type InstallRecord = z.infer<typeof recordSchema>;

class InstallError extends Error {
  constructor(
    readonly code: HarnessInstallError,
    detail: string,
  ) {
    super(detail);
  }
}

interface Job {
  readonly controller: AbortController;
  phase: Phase;
  received: number;
  total: number | null;
}

/** A program inside an install that gets a command file. */
interface Program {
  readonly name: string;
  readonly path: string;
  /** A script needs Bun or Node.js; a program starts by itself. */
  readonly script: boolean;
}

interface Contents {
  readonly version: string;
  readonly programs: readonly Program[];
}

export interface HarnessInstallerOptions {
  readonly root: string;
  readonly registry: HarnessRegistry;
  /** Test seams. */
  readonly fetchFn?: Fetch;
  readonly handshake?: typeof acpHandshake;
  readonly sources?: Readonly<Record<string, HarnessSource>>;
}

/**
 * @primitive HarnessInstaller
 * @invariants
 * - Everything lives under one folder: `bin` (one command file per program, first on the engine's `PATH`),
 *   `agents/<harness>/<random>`, `runtime/<bun version>` and `installed.json`. Nothing global changes and no
 *   terminal opens.
 * - The vendor's own Windows program comes first, if the ACP registry or its GitHub release has a checksum for it;
 *   then npm packages, run
 *   by a private copy of Bun that the engine (itself a Bun program) downloads once; then the same packages run by
 *   the user's Node.js, if they don't start under Bun.
 * - An install counts only once it has answered an ACP `initialize`. Until then the working copy stays in use, and
 *   a failed or cancelled install leaves nothing behind.
 * - An old version's folder is deleted at the next engine start, because a chat may still be running from it.
 * - Command files hold relative paths only, so a user folder with any characters works.
 * @consumers `registerProvidersFeature`, `main.ts`
 */
export class HarnessInstaller {
  /** Called with every change; set by the app channel. */
  onChange: (install: HarnessInstall) => void = () => undefined;

  /** Runs before a harness that wasn't installed here yet becomes usable; not for updates. */
  onFirstInstall: (harnessId: string) => Promise<void> = async () => undefined;

  private readonly root: string;
  private readonly registry: HarnessRegistry;
  private readonly fetchFn: Fetch;
  private readonly handshake: typeof acpHandshake;
  private readonly sources: Readonly<Record<string, HarnessSource>>;
  private readonly acpRegistry: ReturnType<typeof createAcpRegistry>;
  private readonly installed: Map<string, InstallRecord>;
  private readonly jobs = new Map<string, Job>();
  private readonly errors = new Map<string, HarnessInstallError>();
  private readonly latest = new Map<string, string>();
  private readonly running = new Set<Promise<void>>();
  private runtime: Promise<string> | undefined;
  private updatesCheckedAt = 0;

  constructor(options: HarnessInstallerOptions) {
    this.root = options.root;
    this.registry = options.registry;
    this.fetchFn = options.fetchFn ?? fetch;
    this.handshake = options.handshake ?? acpHandshake;
    this.sources = options.sources ?? usableSources();
    this.acpRegistry = createAcpRegistry(this.fetchFn);
    this.installed = this.read();
    this.clean();
    for (const id of this.installed.keys()) this.announce(id);
  }

  /** Where the commands are; belongs first on `PATH`. */
  get binDir(): string {
    return join(this.root, 'bin');
  }

  list(): HarnessInstall[] {
    this.checkForUpdates();
    return Object.keys(this.sources).map((id) => this.describe(id));
  }

  /** Starts an install or update; `onChange` reports the rest. */
  install(harnessId: string): void {
    const source = Object.hasOwn(this.sources, harnessId) ? this.sources[harnessId] : undefined;
    if (!source || this.jobs.has(harnessId)) return;
    const job: Job = {
      controller: new AbortController(),
      phase: 'preparing',
      received: 0,
      total: null,
    };
    this.jobs.set(harnessId, job);
    this.errors.delete(harnessId);
    this.emit(harnessId);
    const run = this.run(harnessId, source, job)
      .catch((error: unknown) => {
        if (job.controller.signal.aborted) return;
        console.error(
          `usagii-engine: installing ${harnessId} failed: ${error instanceof Error ? error.message : String(error)}`,
        );
        this.errors.set(harnessId, error instanceof InstallError ? error.code : 'download_failed');
      })
      .finally(() => {
        this.jobs.delete(harnessId);
        this.running.delete(run);
        this.emit(harnessId);
      });
    this.running.add(run);
  }

  cancel(harnessId: string): void {
    this.jobs.get(harnessId)?.controller.abort();
  }

  async uninstall(harnessId: string): Promise<void> {
    if (this.jobs.has(harnessId)) throw new Error(`${harnessId} is being installed`);
    const record = this.installed.get(harnessId);
    if (!record) return;
    this.installed.delete(harnessId);
    this.save();
    this.removeCommands(record.commands);
    this.announce(harnessId);
    for (const known of [this.errors, this.latest]) known.delete(harnessId);
    // A chat may still run from here; what is locked now goes at the next start.
    await remove(join(this.root, 'agents', record.folder));
    this.emit(harnessId);
  }

  /** Resolves when no install is running. */
  async settled(): Promise<void> {
    await Promise.allSettled([...this.running]);
  }

  async dispose(): Promise<void> {
    for (const job of this.jobs.values()) job.controller.abort();
    await this.settled();
  }

  private describe(harnessId: string): HarnessInstall {
    const record = this.installed.get(harnessId);
    const latest = this.latest.get(harnessId);
    const job = this.jobs.get(harnessId);
    return {
      harnessId,
      approxBytes: (this.sources[harnessId]?.approxMb ?? 1) * 1_000_000,
      installed: record ? { version: record.version, bytes: record.bytes } : null,
      update: record && latest && compareSemver(latest, record.version) > 0 ? latest : null,
      job: job ? { phase: job.phase, received: job.received, total: job.total } : null,
      error: this.errors.get(harnessId) ?? null,
    };
  }

  private emit(harnessId: string): void {
    this.onChange(this.describe(harnessId));
  }

  private update(
    harnessId: string,
    job: Job,
    next: Pick<Job, 'phase' | 'received' | 'total'>,
  ): void {
    Object.assign(job, next);
    this.emit(harnessId);
  }

  /** Tells the harness registry which copy to start, and how. */
  private announce(harnessId: string): void {
    const record = this.installed.get(harnessId);
    const bin = this.sources[harnessId]?.bin;
    this.registry.setInstalledCopy(
      harnessId,
      record && bin
        ? {
            binaryPath: join(this.binDir, `${bin}.cmd`),
            ...(record.args ? { args: record.args } : {}),
          }
        : null,
    );
  }

  private async run(harnessId: string, source: HarnessSource, job: Job): Promise<void> {
    const { signal } = job.controller;
    const agent = source.registryId ? (await this.acpRegistry()).get(source.registryId) : undefined;
    const release = source.github ? await latestRelease(this.fetchFn, source.github) : undefined;
    const download =
      release?.download ??
      agent?.download ??
      (agent?.release ? await checkedRelease(this.fetchFn, agent.release) : undefined);
    const version = release?.version ?? agent?.version;
    const packages = source.packages;
    // The manifest's own arguments first; the registry knows builds that start another way.
    const builtIn = this.registry.builtInArgs(harnessId);
    // Not when they only leave something out: the extra ones make the harness ask before it acts.
    const starts = [
      builtIn,
      ...(agent?.args.some((arg) => !builtIn.includes(arg)) ? [agent.args] : []),
    ];
    signal.throwIfAborted();

    if (version && download) {
      try {
        await this.attempt(harnessId, source, job, starts, async (folder) => ({
          version,
          programs: [
            {
              name: source.bin,
              path: await this.download(harnessId, download, folder, job),
              script: false,
            },
          ],
        }));
        return;
      } catch (error) {
        if (signal.aborted || !packages) throw error;
      }
    }
    if (!packages) throw new InstallError('offline', 'no download is available');
    await this.attempt(harnessId, source, job, starts, (folder) =>
      this.installPackages(harnessId, packages, folder, job),
    );
  }

  /** Fills a new folder, checks that the harness works from there, and only then switches over to it. */
  private async attempt(
    harnessId: string,
    source: HarnessSource,
    job: Job,
    starts: readonly (readonly string[])[],
    fill: (folder: string) => Promise<Contents>,
  ): Promise<void> {
    const { signal } = job.controller;
    const name = join(harnessId, randomUUID().slice(0, 8));
    const folder = join(this.root, 'agents', name);
    // Next to `bin`, so the relative paths in the command files are the same in both.
    const trial = join(this.root, `trial-${randomUUID().slice(0, 8)}`);
    mkdirSync(folder, { recursive: true });
    mkdirSync(trial, { recursive: true });
    try {
      const { version, programs } = await fill(folder);
      signal.throwIfAborted();
      const bytes = await folderSize(folder);
      this.update(harnessId, job, { phase: 'checking', received: 0, total: null });

      const runtime = programs.some((program) => program.script)
        ? await this.ensureRuntime()
        : undefined;
      const args = await this.findStart(
        harnessId,
        trial,
        source.bin,
        programs,
        runtime,
        starts,
        signal,
      );
      if (!args) throw new InstallError('not_working', 'no answer over ACP');

      this.removeCommands(this.installed.get(harnessId)?.commands ?? []);
      mkdirSync(this.binDir, { recursive: true });
      for (const program of programs) {
        const file = `${program.name}.cmd`;
        copyFileSync(join(trial, file), join(this.binDir, file));
      }
      const first = !this.installed.has(harnessId);
      this.installed.set(harnessId, {
        version,
        folder: name,
        commands: programs.map((program) => program.name),
        ...(sameArgs(args, starts[0] ?? []) ? {} : { args: [...args] }),
        ...(runtime ? { runtime } : {}),
        bytes,
      });
      this.save();
      if (first) await this.onFirstInstall(harnessId);
      this.announce(harnessId);
    } catch (error) {
      await remove(folder);
      throw error;
    } finally {
      await remove(trial);
    }
  }

  /** Writes the commands and returns the arguments that made the harness answer over ACP, if any did. */
  private async findStart(
    harnessId: string,
    trial: string,
    bin: string,
    programs: readonly Program[],
    runtime: string | undefined,
    starts: readonly (readonly string[])[],
    signal: AbortSignal,
  ): Promise<readonly string[] | undefined> {
    const hasNode = runtime && Bun.which('node', { PATH: process.env.PATH ?? '' });
    const env = { ...this.registry.builtInDefaultEnv(harnessId), ...childEnv([trial]) };
    for (const runner of hasNode ? (['bun', 'node'] as const) : (['bun'] as const)) {
      this.writeCommands(trial, programs, runtime, runner);
      for (const start of starts) {
        signal.throwIfAborted();
        const command = join(trial, `${bin}.cmd`);
        if (await this.handshake(command, start, env, HANDSHAKE_TIMEOUT_MS)) {
          signal.throwIfAborted();
          return start;
        }
      }
    }
    return undefined;
  }

  private async download(
    harnessId: string,
    download: HarnessDownload,
    folder: string,
    job: Job,
  ): Promise<string> {
    const { signal } = job.controller;
    const program = resolve(folder, download.program);
    if (!program.startsWith(folder + sep)) {
      throw new InstallError('download_failed', 'the program is outside its folder');
    }
    const response = await this.fetchFn(download.url, { signal }).catch(() => null);
    signal.throwIfAborted();
    if (!response?.ok || !response.body) {
      throw new InstallError('offline', `the download answered ${response?.status ?? 'nothing'}`);
    }
    const total = Number(response.headers.get('content-length')) || null;
    this.update(harnessId, job, { phase: 'downloading', received: 0, total });

    const isArchive = /\.(zip|tar\.gz|tgz)$/i.test(new URL(download.url).pathname);
    const file = isArchive ? join(folder, '.download') : program;
    mkdirSync(dirname(file), { recursive: true });
    const hash = createHash('sha256');
    const writer = Bun.file(file).writer();
    let received = 0;
    let shownAt = Date.now();
    try {
      for await (const chunk of response.body) {
        signal.throwIfAborted();
        hash.update(chunk);
        void writer.write(chunk);
        await writer.flush();
        received += chunk.byteLength;
        if (Date.now() - shownAt < PROGRESS_EVERY_MS) continue;
        shownAt = Date.now();
        this.update(harnessId, job, { phase: 'downloading', received, total });
      }
    } finally {
      await writer.end();
    }
    if (hash.digest('hex') !== download.sha256) {
      throw new InstallError('download_failed', 'the checksum does not match');
    }
    if (isArchive) {
      // Windows' own tar reads zip files and refuses paths that leave the folder. The archive's name is relative,
      // because tar can't open a path with letters outside the system's code page.
      const tar = join(dirname(windowsCmdExe()), 'tar.exe');
      await runTool([tar, '-xf', '.download'], folder, childEnv([]), signal);
      await remove(file);
    }
    if (!existsSync(program)) {
      throw new InstallError('download_failed', 'the program is not in the download');
    }
    return program;
  }

  private async installPackages(
    harnessId: string,
    packages: readonly string[],
    folder: string,
    job: Job,
  ): Promise<Contents> {
    const { signal } = job.controller;
    const bun = join(this.root, 'runtime', await this.ensureRuntime(), 'bun.exe');
    signal.throwIfAborted();
    const cache = join(folder, '.cache');
    // Only the packages named here may run setup scripts; this list also replaces Bun's own.
    writeFileSync(join(folder, 'package.json'), JSON.stringify({ trustedDependencies: packages }));
    this.update(harnessId, job, { phase: 'downloading', received: 0, total: null });
    let measuring = false;
    const timer = setInterval(() => {
      if (measuring) return;
      measuring = true;
      void folderSize(cache).then((received) => {
        measuring = false;
        if (job.phase === 'downloading' && received > job.received)
          this.update(harnessId, job, { phase: 'downloading', received, total: null });
      });
    }, PROGRESS_EVERY_MS);
    try {
      await runTool(
        [bun, 'add', '--exact', ...packages],
        folder,
        { ...childEnv([], [dirname(bun)]), BUN_INSTALL_CACHE_DIR: cache },
        signal,
      );
    } finally {
      clearInterval(timer);
    }
    await remove(cache);
    const folders = packages.map((name) => join(folder, 'node_modules', name));
    return {
      version: readManifest(folders[0] ?? folder).version,
      programs: folders.flatMap(packagePrograms),
    };
  }

  /** The private Bun, downloaded through the engine's own; returns its folder name. */
  private ensureRuntime(): Promise<string> {
    const version = Bun.version;
    const home = join(this.root, 'runtime', version);
    if (existsSync(join(home, 'node.exe'))) return Promise.resolve(version);
    this.runtime ??= (async () => {
      const work = join(this.root, `trial-${randomUUID().slice(0, 8)}`);
      mkdirSync(work, { recursive: true });
      try {
        writeFileSync(join(work, 'package.json'), '{}');
        // A compiled Bun program is a full Bun when BUN_BE_BUN is set. Harnesses don't run on it, because the
        // variable would reach Claude Code, which is a compiled Bun program too.
        const name = `@oven/bun-windows-${process.arch === 'arm64' ? 'aarch64' : 'x64'}`;
        await runTool([process.execPath, 'add', '--exact', `${name}@${version}`], work, {
          ...childEnv([]),
          BUN_BE_BUN: '1',
          BUN_INSTALL_CACHE_DIR: join(work, '.cache'),
        });
        mkdirSync(home, { recursive: true });
        copyFileSync(join(work, 'node_modules', name, 'bin', 'bun.exe'), join(home, 'bun.exe'));
        // Bun started as "node" stands in for Node.js, for CLIs that call it by name.
        linkSync(join(home, 'bun.exe'), join(home, 'node.exe'));
        return version;
      } finally {
        await remove(work);
        this.runtime = undefined;
      }
    })();
    return this.runtime;
  }

  private writeCommands(
    folder: string,
    programs: readonly Program[],
    runtime: string | undefined,
    runner: 'bun' | 'node',
  ): void {
    const home = `%~dp0..\\runtime\\${runtime}`;
    const run = runner === 'bun' ? `"${home}\\bun.exe" ` : 'node ';
    for (const { name, path, script } of programs) {
      const lines = [
        '@echo off',
        'setlocal',
        ...(runtime ? [`set "PATH=%PATH%;${home}"`] : []),
        // One line: cmd reads the file as it goes, and an update may replace it while this runs.
        `${script ? run : ''}"%~dp0..\\${relative(this.root, path)}" %* & exit /b`,
        '',
      ];
      writeFileSync(join(folder, `${name}.cmd`), lines.join('\r\n'));
    }
  }

  private removeCommands(names: readonly string[]): void {
    for (const name of names) rmSync(join(this.binDir, `${name}.cmd`), { force: true });
  }

  private checkForUpdates(): void {
    if (Date.now() - this.updatesCheckedAt < UPDATE_CHECK_EVERY_MS) return;
    this.updatesCheckedAt = Date.now();
    for (const [id, record] of this.installed) {
      void this.latestVersion(id, record).then((version) => {
        if (!version || !this.installed.has(id)) return;
        this.latest.set(id, version);
        this.emit(id);
      });
    }
  }

  private async latestVersion(
    harnessId: string,
    record: InstallRecord,
  ): Promise<string | undefined> {
    const source = this.sources[harnessId];
    if (!record.runtime) {
      if (source?.github) return (await latestRelease(this.fetchFn, source.github))?.version;
      return (await this.acpRegistry()).get(source?.registryId ?? '')?.version;
    }
    try {
      const response = await this.fetchFn(
        `https://registry.npmjs.org/${source?.packages?.[0]}/latest`,
        { signal: AbortSignal.timeout(10_000) },
      );
      return z.object({ version: z.string().min(1).max(64) }).parse(await response.json()).version;
    } catch {
      return undefined;
    }
  }

  private read(): Map<string, InstallRecord> {
    try {
      const raw: unknown = JSON.parse(readFileSync(join(this.root, 'installed.json'), 'utf8'));
      const records = Object.entries(z.record(z.string(), recordSchema).parse(raw));
      // A folder someone deleted by hand is not an install.
      return new Map(
        records.filter(
          ([id, record]) =>
            Object.hasOwn(this.sources, id) &&
            existsSync(join(this.root, 'agents', record.folder)) &&
            (!record.runtime || existsSync(join(this.root, 'runtime', record.runtime, 'bun.exe'))),
        ),
      );
    } catch {
      return new Map();
    }
  }

  private save(): void {
    const file = join(this.root, 'installed.json');
    writeFileSync(`${file}.tmp`, JSON.stringify(Object.fromEntries(this.installed), null, 2));
    renameSync(`${file}.tmp`, file);
  }

  /** Deletes what no install uses: old versions, interrupted installs, runtimes and their commands. */
  private clean(): void {
    const records = [...this.installed.values()];
    const agents = join(this.root, 'agents');
    const runtimes = join(this.root, 'runtime');
    const used = new Set([
      join(runtimes, Bun.version),
      ...records.flatMap((record) => [
        join(agents, record.folder),
        ...(record.runtime ? [join(runtimes, record.runtime)] : []),
        ...record.commands.map((command) => join(this.binDir, `${command}.cmd`)),
      ]),
    ]);
    const found = [
      ...childrenOf(this.root).filter((path) => /[\\/]trial-[^\\/]+$/.test(path)),
      ...childrenOf(agents).flatMap(childrenOf),
      ...childrenOf(runtimes),
      ...childrenOf(this.binDir),
    ];
    for (const path of found) if (!used.has(path)) void remove(path);
  }
}

const sameArgs = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((arg, index) => arg === b[index]);

const childrenOf = (folder: string): string[] => {
  try {
    return readdirSync(folder).map((name) => join(folder, name));
  } catch {
    return [];
  }
};

/** Deletes a file or folder. A locked one stays: `clean` tries again at the next start. */
const remove = (path: string): Promise<void> =>
  rm(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }).catch(() => undefined);

async function folderSize(folder: string): Promise<number> {
  const found = await readdir(folder, { withFileTypes: true }).catch(() => []);
  const sizes = await Promise.all(
    found.map(async (entry) => {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) return folderSize(path);
      if (!entry.isFile()) return 0;
      return stat(path).then(
        ({ size }) => size,
        () => 0,
      );
    }),
  );
  return sizes.reduce((sum, size) => sum + size, 0);
}

function childEnv(first: readonly string[], last: readonly string[] = []): Record<string, string> {
  const env = buildSafeChildEnv(process.env, NETWORK_ENV);
  delete env.Path;
  env.PATH = [...first, process.env.PATH ?? '', ...last].join(delimiter);
  return env;
}

/** Leaves out harnesses Usagii doesn't let chats use yet: installing one would only take up space. */
function usableSources(): Readonly<Record<string, HarnessSource>> {
  return Object.fromEntries(
    Object.entries(HARNESS_SOURCES).filter(([id]) => ACP_CERTIFIABLE_HARNESS_IDS.has(id)),
  );
}

/** Runs a tool without a window. */
async function runTool(
  command: readonly string[],
  cwd: string,
  env: Readonly<Record<string, string>>,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  const child = Bun.spawn([...command], {
    cwd,
    env: { ...env },
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'pipe',
    windowsHide: true,
  });
  const stop = (): void => {
    void terminateProcessTree(child.pid).finally(() => child.kill());
  };
  signal?.addEventListener('abort', stop, { once: true });
  try {
    const [errors, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
    signal?.throwIfAborted();
    if (code === 0) return;
    const offline =
      /ConnectionRefused|ENOTFOUND|FailedToOpenSocket|UnableToConnect|ETIMEDOUT/i.test(errors);
    throw new InstallError(offline ? 'offline' : 'download_failed', errors.trim().slice(-600));
  } finally {
    signal?.removeEventListener('abort', stop);
  }
}

const packageSchema = z.object({
  name: z.string(),
  version: z.string().min(1).max(64),
  bin: z.union([z.string(), z.record(z.string(), z.string())]).optional(),
});

const readManifest = (folder: string): z.infer<typeof packageSchema> =>
  packageSchema.parse(JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')));

/** The commands an npm package brings, as its `package.json` names them. */
export function packagePrograms(folder: string): Program[] {
  const { name, bin } = readManifest(folder);
  const commands = typeof bin === 'string' ? { [name.replace(/^.*\//, '')]: bin } : (bin ?? {});
  return (
    Object.entries(commands)
      // Command Code also calls itself `cmd`. This folder is first on `PATH`, so that would replace Windows' own.
      .filter(([command]) => /^[\w.-]{1,64}$/.test(command) && !/^cmd$/i.test(command))
      .map(([command, path]) => ({
        name: command,
        path: join(folder, path),
        script: !/\.exe$/i.test(path),
      }))
  );
}
