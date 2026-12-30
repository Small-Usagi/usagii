import { randomUUID } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { type Message, PROTOCOL_VERSION, type ProjectRecord } from '@usagii/shared';
import { buildWorktreeSpawnSpec } from '../acp/transport/process-tree';
import { WorktreeBrokerError } from '../acp/worktree-broker';
import { DbError } from '../db/errors';
import type { SqliteWorkerClient } from '../db/worker-client';
import { GitBackgroundRefresher } from '../git/background-refresh';
import { listWorktreeDirectoryWithLookahead, readWorktreeFilePreview } from '../git/explorer';
import {
  createExplorerDirectoryWatcher,
  type ExplorerWatcherHandle,
  type ExplorerWatcherOptions,
} from '../git/explorer-watcher';
import { defaultGitExec, GitService, GitServiceError } from '../git/service';
import { resolveGit, toProcessArgv } from '../git/which-git';
import { PtyTerminalManager } from '../pty/manager';
import { classifyPath } from '../wsl/paths';
import {
  defaultExternalAppLauncher,
  ExternalAppCatalog,
  type ExternalAppLauncher,
  type ExternalAppProbe,
  launchExternalApp,
} from './external-apps';

export type WorkspaceInboundMessage = Extract<
  Message,
  {
    readonly type:
      | 'project.import'
      | 'project.create'
      | 'project.worktree.create'
      | 'project.remove'
      | 'project.list'
      | 'explorer.list'
      | 'explorer.read'
      | 'explorer.watch'
      | 'git.status'
      | 'git.diff'
      | 'git.hunk.apply'
      | 'git.commit'
      | 'git.log'
      | 'git.blame'
      | 'git.show'
      | 'git.branches'
      | 'git.branch.action'
      | 'git.sync'
      | 'terminal.open'
      | 'terminal.write'
      | 'terminal.resize'
      | 'terminal.read'
      | 'terminal.close'
      | 'terminal.profiles'
      | 'workspace.apps.list'
      | 'workspace.openExternal';
  }
>;

export const WORKSPACE_INBOUND_TYPES = new Set<string>([
  'project.import',
  'project.create',
  'project.worktree.create',
  'project.remove',
  'project.list',
  'explorer.list',
  'explorer.read',
  'explorer.watch',
  'git.status',
  'git.diff',
  'git.hunk.apply',
  'git.commit',
  'git.log',
  'git.blame',
  'git.show',
  'git.branches',
  'git.branch.action',
  'git.sync',
  'terminal.open',
  'terminal.write',
  'terminal.resize',
  'terminal.read',
  'terminal.close',
  'terminal.profiles',
  'workspace.apps.list',
  'workspace.openExternal',
]);

/**
 * @primitive WorkspaceServiceError.
 * @invariants The message is fixed service copy that may be sent over IPC.
 * @consumers WorkspaceService error handling and EnginePipeServer replies.
 */
export class WorkspaceServiceError extends Error {
  readonly code: string;

  constructor(code: string, message = code) {
    super(message);
    this.name = 'WorkspaceServiceError';
    this.code = code;
  }
}

function toSafeWireError(error: unknown): { code: string; message: string } {
  if (error instanceof WorkspaceServiceError) {
    return { code: error.code, message: error.message };
  }
  if (error instanceof GitServiceError || error instanceof DbError) {
    return { code: error.code, message: error.code };
  }
  if (error instanceof WorktreeBrokerError) {
    return {
      code: error.code === 'path_denied' ? 'invalid_worktree' : error.code,
      message: error.code,
    };
  }
  return { code: 'worker_failed', message: 'workspace operation failed' };
}

function sha256Hex(text: string): string {
  return new Bun.CryptoHasher('sha256').update(text).digest('hex');
}

function defaultIsDir(path: string): boolean {
  return existsSync(path) && statSync(path).isDirectory();
}

function resolveProjectRoot(rootPath: string): ReturnType<typeof buildWorktreeSpawnSpec> {
  try {
    return buildWorktreeSpawnSpec({ worktreeRoot: rootPath, command: 'noop', args: [] });
  } catch {
    throw new WorkspaceServiceError('invalid_worktree', 'Enter a supported absolute folder path.');
  }
}

function cloneUrl(input: string): string {
  const url = URL.parse(input);
  if (
    !url?.hostname ||
    (url.protocol !== 'https:' && url.protocol !== 'ssh:') ||
    url.password ||
    (url.protocol === 'https:' && url.username) ||
    url.search ||
    url.hash ||
    url.pathname.length <= 1
  ) {
    throw new WorkspaceServiceError('invalid_clone_url', 'Enter an HTTPS or SSH repository URL.');
  }
  return url.href;
}

async function reserveDirectory(rootPath: string): Promise<void> {
  try {
    await mkdir(rootPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EEXIST') {
      throw new WorkspaceServiceError('destination_exists', 'The destination already exists.');
    }
    throw new WorkspaceServiceError(
      'destination_unavailable',
      'Choose a new folder inside an existing, writable parent folder.',
    );
  }
}

async function runProjectGit(rootPath: string, args: readonly string[], timeoutMs?: number) {
  const route = resolveGit(rootPath);
  route.command.push(...args);
  return defaultGitExec(toProcessArgv(route), { timeoutMs }).catch(() => null);
}

/** Most worktree roots watched at once; opening one more closes the least recently watched. */
export const MAX_EXPLORER_WATCHERS = 8;

/** Factory for explorer directory watchers (injectable for tests). */
export type ExplorerWatcherFactory = (
  rootPath: string,
  options: Pick<ExplorerWatcherOptions, 'onDirChanged'>,
) => ExplorerWatcherHandle;

function extractHunkHeader(hunkPatch?: string): string | undefined {
  if (!hunkPatch) return undefined;
  for (const line of hunkPatch.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith('@@')) return trimmed;
  }
  return undefined;
}

/**
 * Orchestrates the M4 project catalog, contained worktree exploration, Git
 * status/diff/hunk/commit/log/blame, external-app launches, and the interactive ConPTY/WSL2 terminal
 * lifecycle through typed v1 pipe commands routed by `EnginePipeServer`.
 * @primitive WorkspaceService (engine commands)
 * @invariants
 * - Project creation reserves a new destination and catalogs it only after Git succeeds.
 * - Linked worktrees are created from registered repositories, before the UI can bind them to a thread.
 * - `git.hunk.apply` strips the optional `threadId` before calling `GitService.applyHunk`. Only a
 *   successful, non-stale `revert_hunk` carrying `threadId` invokes the best-effort `onHunkReverted`
 *   hook (with the patch's first `@@` header); hook errors are swallowed, so the
 *   `git.mutation.result` reply is never altered.
 * - `explorer.watch { watch: true }` reference-counts one `createExplorerDirectoryWatcher` per
 *   worktree root (at most `MAX_EXPLORER_WATCHERS`, least recently watched evicted first);
 *   `watch: false` releases it and the last release closes it. Each debounced folder change is
 *   pushed as `explorer.dir.changed { rootPath, relPath }` through `subscribePush`, which
 *   `EnginePipeServer` broadcasts. `disposeAll` closes every watcher.
 * @consumers EnginePipeServer, workspace session, chat sidebar and composer (via IPC), `main.ts`
 * (`onHunkReverted` -> `DurableChatService.recordHunkReverted`),
 * `packages/engine/test/hunk-revert-journal.test.ts`, `packages/engine/test/worktree-manager.test.ts`
 */
export class WorkspaceService {
  private readonly worker: SqliteWorkerClient;
  private readonly git: GitService;
  private readonly pty: PtyTerminalManager;
  private readonly isDir: (path: string) => boolean;
  private readonly refresher: GitBackgroundRefresher;
  private readonly externalApps: ExternalAppCatalog;
  private readonly externalAppLauncher: ExternalAppLauncher;
  private readonly createWatcher: ExplorerWatcherFactory;
  /** Reference-counted explorer watchers by worktree root, in least-recently-watched order. */
  private readonly watchers = new Map<
    string,
    { readonly handle: ExplorerWatcherHandle; refs: number }
  >();
  private readonly pushListeners = new Set<(msg: Message) => void>();
  private pushSeq = 0;
  private readonly gitListeners = new Set<(repoPath: string, distro?: string) => void>();
  /**
   * Optional best-effort hook invoked after a thread-scoped `revert_hunk` succeeds (D8).
   * Errors thrown by the callback are swallowed so the Git mutation reply is never altered.
   */
  private readonly onHunkReverted?: (input: {
    readonly threadId: string;
    readonly filePath: string;
    readonly header?: string;
  }) => Promise<void>;

  /** Environment variables of the project a terminal opens in. */
  private readonly projectEnv?: (
    root: string | undefined,
  ) => Promise<Readonly<Record<string, string>>>;

  constructor(options: {
    readonly worker: SqliteWorkerClient;
    readonly projectEnv?: (root: string | undefined) => Promise<Readonly<Record<string, string>>>;
    readonly git?: GitService;
    readonly pty?: PtyTerminalManager;
    readonly isDir?: (path: string) => boolean;
    readonly refresher?: GitBackgroundRefresher;
    readonly externalAppProbe?: ExternalAppProbe;
    readonly externalAppLauncher?: ExternalAppLauncher;
    readonly createExplorerWatcher?: ExplorerWatcherFactory;
    readonly onHunkReverted?: (input: {
      readonly threadId: string;
      readonly filePath: string;
      readonly header?: string;
    }) => Promise<void>;
  }) {
    this.worker = options.worker;
    this.projectEnv = options.projectEnv;
    this.git = options.git ?? new GitService();
    this.pty = options.pty ?? new PtyTerminalManager();
    this.isDir = options.isDir ?? defaultIsDir;
    this.refresher = options.refresher ?? new GitBackgroundRefresher({ git: this.git });
    this.externalApps = new ExternalAppCatalog(options.externalAppProbe);
    this.externalAppLauncher = options.externalAppLauncher ?? defaultExternalAppLauncher;
    this.onHunkReverted = options.onHunkReverted;
    this.createWatcher =
      options.createExplorerWatcher ??
      ((rootPath, watcherOptions) => createExplorerDirectoryWatcher(rootPath, watcherOptions));
  }

  async disposeAll(): Promise<void> {
    this.refresher.dispose();
    this.closeAllWatchers();
    this.pushListeners.clear();
    await this.pty.disposeAll();
  }

  /**
   * Subscribes to unsolicited workspace pushes (`explorer.dir.changed`); `EnginePipeServer`
   * broadcasts them to every connected client. Returns the unsubscribe function.
   */
  subscribePush(listener: (msg: Message) => void): () => void {
    this.pushListeners.add(listener);
    return () => {
      this.pushListeners.delete(listener);
    };
  }

  private emitPush(msg: Message): void {
    for (const listener of this.pushListeners) {
      try {
        listener(msg);
      } catch {
        // A failing subscriber never breaks the watcher.
      }
    }
  }

  /** Told the folder after a Git command from the UI. Returns the unsubscribe function. */
  observeGit(listener: (repoPath: string, distro?: string) => void): () => void {
    this.gitListeners.add(listener);
    return () => this.gitListeners.delete(listener);
  }

  private async gitMutation(
    { id, payload: p }: { id: string; payload: { repoPath: string; distro?: string } },
    done: ReturnType<GitService['commit']>,
  ): Promise<Message> {
    const result = await done;
    for (const f of this.gitListeners) void Promise.try(f, p.repoPath, p.distro).catch(() => {});
    return { v: PROTOCOL_VERSION, id, type: 'git.mutation.result', payload: result };
  }

  private closeAllWatchers(): void {
    for (const { handle } of this.watchers.values()) {
      try {
        handle.close();
      } catch {
        // Ignore watcher teardown failures.
      }
    }
    this.watchers.clear();
  }

  private setExplorerWatch(rootPath: string, watch: boolean): boolean {
    const existing = this.watchers.get(rootPath);
    if (!watch) {
      if (existing) {
        existing.refs -= 1;
        if (existing.refs <= 0) {
          this.watchers.delete(rootPath);
          existing.handle.close();
        }
      }
      return this.watchers.has(rootPath);
    }
    if (existing) {
      existing.refs += 1;
      // Refresh recency so eviction drops the root watched least recently.
      this.watchers.delete(rootPath);
      this.watchers.set(rootPath, existing);
      return true;
    }
    const spec = resolveProjectRoot(rootPath);
    if (spec.kind === 'windows' && !this.isDir(rootPath)) {
      throw new WorkspaceServiceError('invalid_worktree');
    }
    while (this.watchers.size >= MAX_EXPLORER_WATCHERS) {
      const oldest = this.watchers.keys().next().value;
      if (oldest === undefined) break;
      this.watchers.get(oldest)?.handle.close();
      this.watchers.delete(oldest);
    }
    const handle = this.createWatcher(rootPath, {
      onDirChanged: (relPath) => {
        if (Buffer.byteLength(relPath) > 1024 || !this.watchers.has(rootPath)) return;
        this.pushSeq += 1;
        this.emitPush({
          v: PROTOCOL_VERSION,
          id: `explorer-dir-${this.pushSeq}`,
          type: 'explorer.dir.changed',
          payload: { rootPath, relPath },
        });
      },
    });
    this.watchers.set(rootPath, { handle, refs: 1 });
    return true;
  }

  async handleCommand(msg: WorkspaceInboundMessage): Promise<Message> {
    try {
      return await this.dispatch(msg);
    } catch (error) {
      return {
        v: PROTOCOL_VERSION,
        id: msg.id,
        type: 'error',
        payload: toSafeWireError(error),
      };
    }
  }

  private async catalogProject(id: string, rootPath: string, name?: string): Promise<Message> {
    const spec = resolveProjectRoot(rootPath);
    if (spec.kind === 'windows' && !this.isDir(rootPath)) {
      throw new WorkspaceServiceError('invalid_worktree');
    }
    const status = await this.git.getStatus(rootPath, spec.distro).catch(() => null);
    const derivedName = name?.trim() || basename(rootPath.replace(/[\\/]+$/, '')) || 'Project';
    let nameBytes = 0;
    let displayName = '';
    for (const char of derivedName) {
      nameBytes += Buffer.byteLength(char);
      if (nameBytes > 128) break;
      displayName += char;
    }
    const projectId = `proj-${sha256Hex(rootPath).slice(0, 16)}`;
    const saved = await this.worker.projectOp<ProjectRecord>('upsertProject', {
      projectId,
      name: displayName,
      rootPath,
      envKind: spec.kind,
      distro: spec.distro ?? null,
      defaultBranch: status?.branch ?? 'main',
    });
    const projects = await this.worker.projectOp<ProjectRecord[]>('listProjects', undefined);
    return {
      v: PROTOCOL_VERSION,
      id,
      type: 'project.list.result',
      payload: { projects, activeProjectId: saved.projectId },
    };
  }

  private async dispatch(msg: WorkspaceInboundMessage): Promise<Message> {
    switch (msg.type) {
      case 'project.import':
        return this.catalogProject(msg.id, msg.payload.rootPath.trim(), msg.payload.name);

      case 'project.create': {
        const input = msg.payload;
        const rootPath = input.rootPath.trim();
        resolveProjectRoot(rootPath);
        const args =
          input.mode === 'clone'
            ? [
                '-c',
                'protocol.allow=never',
                '-c',
                'protocol.https.allow=always',
                '-c',
                'protocol.ssh.allow=always',
                '-c',
                'protocol.ext.allow=never',
                '-c',
                'protocol.file.allow=never',
                'clone',
                '--no-recurse-submodules',
                '--',
                cloneUrl(input.url),
                '.',
              ]
            : ['init', '--initial-branch=main'];
        await reserveDirectory(rootPath);
        const result = await runProjectGit(rootPath, args, 120_000);
        if (result?.exitCode !== 0) {
          throw new WorkspaceServiceError(
            'git_failed',
            input.mode === 'clone'
              ? 'Git could not clone the repository. Check its URL and credentials, then use a new destination.'
              : 'Git could not initialize the repository. Check Git and use a new destination.',
          );
        }
        return this.catalogProject(
          msg.id,
          rootPath,
          input.mode === 'blank' ? input.name : undefined,
        );
      }

      case 'project.worktree.create': {
        const project = await this.worker.projectOp<ProjectRecord | null>('getProject', {
          projectId: msg.payload.projectId,
        });
        if (!project) throw new WorkspaceServiceError('not_found', 'The project is unavailable.');
        const root = await runProjectGit(project.rootPath, ['rev-parse', '--show-prefix']);
        if (root?.exitCode !== 0 || root.stdout.trim() !== '') {
          throw new WorkspaceServiceError(
            'invalid_worktree',
            'New worktrees require a project opened at the root of a Git repository.',
          );
        }
        const head = await runProjectGit(project.rootPath, ['rev-parse', '--verify', 'HEAD']);
        if (head?.exitCode !== 0) {
          throw new WorkspaceServiceError(
            'worktree_requires_commit',
            'Commit to the project before creating a worktree.',
          );
        }
        // An optional start point: an existing local branch (the schema already rejects names
        // that could read as options or ranges). Checked before any folder is reserved.
        const baseRef = msg.payload.baseRef;
        if (baseRef !== undefined) {
          const base = await runProjectGit(project.rootPath, [
            'rev-parse',
            '--verify',
            '--quiet',
            `refs/heads/${baseRef}`,
          ]);
          if (base?.exitCode !== 0) {
            throw new WorkspaceServiceError(
              'invalid_worktree',
              'The branch to start the worktree from does not exist.',
            );
          }
        }
        const suffix = randomUUID();
        const branch = `usagii/${suffix}`;
        const worktreePath = join(dirname(project.rootPath), `usagii-worktree-${suffix}`);
        const target = classifyPath(worktreePath);
        const gitPath = target.kind === 'wsl' ? target.linuxPath : worktreePath;
        await reserveDirectory(worktreePath);
        const result = await runProjectGit(
          project.rootPath,
          [
            'worktree',
            'add',
            '-b',
            branch,
            '--',
            gitPath,
            ...(baseRef !== undefined ? [`refs/heads/${baseRef}`] : []),
          ],
          120_000,
        );
        if (result?.exitCode !== 0) {
          throw new WorkspaceServiceError(
            'git_failed',
            'Git could not check out the new worktree.',
          );
        }
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'project.worktree.created',
          payload: { worktreePath, branch },
        };
      }

      case 'project.remove': {
        // Only the app's record goes: the folder, its files and its sessions stay as they are.
        await this.worker.projectOp<boolean>('removeProject', {
          projectId: msg.payload.projectId,
        });
        const projects = await this.worker.projectOp<ProjectRecord[]>('listProjects', undefined);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'project.list.result',
          payload: { projects, activeProjectId: projects[0]?.projectId ?? null },
        };
      }

      case 'project.list': {
        const projects = await this.worker.projectOp<ProjectRecord[]>('listProjects', undefined);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'project.list.result',
          payload: { projects, activeProjectId: projects[0]?.projectId ?? null },
        };
      }

      case 'explorer.list': {
        const relPath = msg.payload.relPath ?? '';
        const depth = msg.payload.depth === 2 ? 2 : 1;
        try {
          const listed = listWorktreeDirectoryWithLookahead(msg.payload.rootPath, relPath, {
            depth,
          });
          return {
            v: PROTOCOL_VERSION,
            id: msg.id,
            type: 'explorer.list.result',
            payload: {
              rootPath: msg.payload.rootPath,
              relPath,
              entries: listed.entries,
              ...(listed.childrenByDir ? { childrenByDir: listed.childrenByDir } : {}),
            },
          };
        } catch (err) {
          if (err instanceof WorktreeBrokerError) throw err;
          throw new WorkspaceServiceError('not_found');
        }
      }

      case 'explorer.watch': {
        const watching = this.setExplorerWatch(msg.payload.rootPath, msg.payload.watch);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'explorer.watch.result',
          payload: { rootPath: msg.payload.rootPath, watching },
        };
      }

      case 'explorer.read': {
        try {
          const preview = readWorktreeFilePreview(msg.payload.rootPath, msg.payload.relPath);
          return {
            v: PROTOCOL_VERSION,
            id: msg.id,
            type: 'explorer.read.result',
            payload: {
              rootPath: msg.payload.rootPath,
              relPath: msg.payload.relPath,
              isBinary: preview.isBinary,
              truncated: preview.truncated,
              content: preview.content,
            },
          };
        } catch (err) {
          if (err instanceof WorktreeBrokerError) throw err;
          throw new WorkspaceServiceError('not_found');
        }
      }

      case 'git.status': {
        const { repoPath, distro } = msg.payload;
        const [res, aheadBehind] = await Promise.all([
          this.git.getStatus(repoPath, distro),
          // Local refs only (cheap); never fail the status read over upstream bookkeeping.
          Promise.resolve()
            .then(() => this.git.getAheadBehind(repoPath, distro))
            .catch(() => null),
        ]);
        // Updates remote-tracking refs off the request path so the next status read is current.
        void this.refresher.scheduleRefresh(repoPath, distro ? { distro } : {});
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'git.status.result',
          payload: aheadBehind ? { ...res, aheadBehind } : res,
        };
      }

      case 'git.diff': {
        const res = await this.git.getDiff(msg.payload);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'git.diff.result',
          payload: res,
        };
      }

      case 'git.hunk.apply': {
        const { threadId, ...gitInput } = msg.payload;
        const res = await this.git.applyHunk(gitInput);
        if (
          gitInput.mode === 'revert_hunk' &&
          threadId &&
          res.applied &&
          !res.stale &&
          this.onHunkReverted
        ) {
          const header = extractHunkHeader(gitInput.hunkPatch);
          try {
            await this.onHunkReverted({
              threadId,
              filePath: gitInput.filePath ?? '',
              ...(header ? { header } : {}),
            });
          } catch {
            // Best-effort journaling (D8): never fail or alter the git.mutation.result reply.
          }
        }
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'git.mutation.result',
          payload: res,
        };
      }

      case 'git.commit':
        return this.gitMutation(msg, this.git.commit(msg.payload));

      case 'git.log': {
        const { repoPath } = msg.payload;
        const payload = { repoPath, ...(await this.git.getLog(msg.payload)) };
        return { v: PROTOCOL_VERSION, id: msg.id, type: 'git.log.result', payload };
      }

      case 'git.blame': {
        const { repoPath, filePath } = msg.payload;
        const payload = { repoPath, filePath, ...(await this.git.getBlame(msg.payload)) };
        return { v: PROTOCOL_VERSION, id: msg.id, type: 'git.blame.result', payload };
      }

      case 'git.show': {
        const { repoPath, oid } = msg.payload;
        const payload = { repoPath, oid, ...(await this.git.getCommit(msg.payload)) };
        return { v: PROTOCOL_VERSION, id: msg.id, type: 'git.show.result', payload };
      }

      case 'git.branches': {
        const res = await this.git.listBranches(msg.payload.repoPath, msg.payload.distro);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'git.branches.result',
          payload: {
            repoPath: msg.payload.repoPath,
            current: res.current,
            branches: res.branches,
          },
        };
      }

      case 'git.branch.action':
        return this.gitMutation(msg, this.git.branchAction(msg.payload));

      case 'git.sync':
        return this.gitMutation(msg, this.git.sync(msg.payload));

      case 'terminal.open': {
        const projectEnv = await this.projectEnv?.(msg.payload.worktreeRoot);
        let opened: ReturnType<PtyTerminalManager['open']>;
        try {
          opened = this.pty.open({ ...msg.payload, projectEnv });
        } catch (error) {
          throw new WorkspaceServiceError(
            error instanceof Error && error.message === 'profile_unavailable'
              ? 'profile_unavailable'
              : 'invalid_worktree',
          );
        }
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'terminal.opened',
          payload: opened,
        };
      }

      case 'terminal.write': {
        const ok = this.pty.write(msg.payload.terminalId, msg.payload.data);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'terminal.ack',
          payload: { terminalId: msg.payload.terminalId, ok },
        };
      }

      case 'terminal.resize': {
        const ok = this.pty.resize(msg.payload.terminalId, msg.payload.cols, msg.payload.rows);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'terminal.ack',
          payload: { terminalId: msg.payload.terminalId, ok },
        };
      }

      case 'terminal.read': {
        const out = this.pty.read(msg.payload.terminalId, msg.payload.afterByte);
        if (!out) {
          throw new WorkspaceServiceError('terminal_not_found');
        }
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'terminal.output',
          payload: out,
        };
      }

      case 'terminal.profiles': {
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'terminal.profiles.result',
          payload: this.pty.profiles(),
        };
      }

      case 'terminal.close': {
        const ok = await this.pty.close(msg.payload.terminalId);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'terminal.ack',
          payload: { terminalId: msg.payload.terminalId, ok },
        };
      }

      case 'workspace.apps.list': {
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'workspace.apps.list.result',
          payload: this.externalApps.list(),
        };
      }

      case 'workspace.openExternal': {
        const result = launchExternalApp(
          {
            worktreeRoot: msg.payload.worktreeRoot,
            relPath: msg.payload.relPath,
            appId: msg.payload.appId,
            distro: msg.payload.distro,
          },
          this.externalApps,
          this.externalAppLauncher,
        );
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'workspace.openExternal.result',
          payload: result,
        };
      }
    }
  }
}
