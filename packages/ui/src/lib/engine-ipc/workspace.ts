import type { DevServerAgentEvent } from '@usagii/shared';
import type { PushFrameBus } from './push-bus';
import type { EngineTransport, PayloadOf } from './transport';

export interface WorkspaceSessionIpc {
  importProject(rootPath: string, name?: string): Promise<PayloadOf<'project.list.result'>>;
  createProject?(input: PayloadOf<'project.create'>): Promise<PayloadOf<'project.list.result'>>;
  /** New worktree for a project; `baseRef` names an existing local branch to start from (default HEAD). */
  createProjectWorktree?(
    projectId: string,
    baseRef?: string,
  ): Promise<PayloadOf<'project.worktree.created'>>;
  /** Forgets a project; its folder and sessions stay. Optional for test doubles. */
  removeProject?(projectId: string): Promise<PayloadOf<'project.list.result'>>;
  listProjects(): Promise<PayloadOf<'project.list.result'>>;
  listExplorer(
    rootPath: string,
    relPath?: string,
    depth?: 1 | 2,
  ): Promise<PayloadOf<'explorer.list.result'>>;
  readExplorerFile(rootPath: string, relPath: string): Promise<PayloadOf<'explorer.read.result'>>;
  /** Starts (`true`) or releases (`false`) the engine's directory watcher for `rootPath`. */
  watchExplorer?(rootPath: string, watch: boolean): Promise<PayloadOf<'explorer.watch.result'>>;
  /** Receives `explorer.dir.changed` pushes for every watched root. */
  subscribeExplorerChanges?(
    listener: (payload: PayloadOf<'explorer.dir.changed'>) => void,
  ): () => void;
  getGitStatus(repoPath: string, distro?: string): Promise<PayloadOf<'git.status.result'>>;
  getGitDiff(input: PayloadOf<'git.diff'>): Promise<PayloadOf<'git.diff.result'>>;
  applyGitHunk(input: PayloadOf<'git.hunk.apply'>): Promise<PayloadOf<'git.mutation.result'>>;
  commitGit(input: PayloadOf<'git.commit'>): Promise<PayloadOf<'git.mutation.result'>>;
  getGitLog(input: PayloadOf<'git.log'>): Promise<PayloadOf<'git.log.result'>>;
  getGitBlame(input: PayloadOf<'git.blame'>): Promise<PayloadOf<'git.blame.result'>>;
  getGitCommit?(input: PayloadOf<'git.show'>): Promise<PayloadOf<'git.show.result'>>;
  getGitBranches?(input: PayloadOf<'git.branches'>): Promise<PayloadOf<'git.branches.result'>>;
  gitBranchAction?(
    input: PayloadOf<'git.branch.action'>,
  ): Promise<PayloadOf<'git.mutation.result'>>;
  gitSync?(input: PayloadOf<'git.sync'>): Promise<PayloadOf<'git.mutation.result'>>;
  openTerminal(input: PayloadOf<'terminal.open'>): Promise<PayloadOf<'terminal.opened'>>;
  writeTerminal(terminalId: string, data: string): Promise<PayloadOf<'terminal.ack'>>;
  resizeTerminal(
    terminalId: string,
    cols: number,
    rows: number,
  ): Promise<PayloadOf<'terminal.ack'>>;
  readTerminal(terminalId: string, afterByte: number): Promise<PayloadOf<'terminal.output'>>;
  closeTerminal(terminalId: string): Promise<PayloadOf<'terminal.ack'>>;
  /** Shell profiles that can start on this machine. Optional: older/mock transports omit it. */
  listTerminalProfiles?(): Promise<PayloadOf<'terminal.profiles.result'>>;
  /** Desktop IDEs, editors, file explorers, and terminals detected on the host. */
  listExternalApps?(): Promise<PayloadOf<'workspace.apps.list.result'>>;
  /** Opens a contained workspace file or folder in a detected desktop app. */
  openExternal?(
    input: PayloadOf<'workspace.openExternal'>,
  ): Promise<PayloadOf<'workspace.openExternal.result'>>;
  /** Lists detected or configured dev server targets for a worktree. */
  listDevServers?(input: PayloadOf<'devserver:list'>): Promise<PayloadOf<'devserver:list.result'>>;
  /** Launches a dev server target inside a managed PTY session. */
  launchDevServer?(
    input: PayloadOf<'devserver:launch'>,
  ): Promise<PayloadOf<'devserver:launch.result'>>;
  /** Cleanly stops a managed dev server target. */
  stopDevServer?(input: PayloadOf<'devserver:stop'>): Promise<PayloadOf<'devserver:stop.result'>>;
  /** Subscribes to unsolicited dev_server_detected / dev_server_ready / dev_server_stopped frames. */
  subscribeDevServerEvents?(listener: (event: DevServerAgentEvent) => void): () => void;
}

export function createWorkspaceIpc(
  transport: EngineTransport,
  pushBus: PushFrameBus,
): WorkspaceSessionIpc {
  const { request } = transport;

  return {
    importProject(rootPath: string, name?: string): Promise<PayloadOf<'project.list.result'>> {
      return request(
        'project.import',
        name ? { rootPath, name } : { rootPath },
        'project.list.result',
      );
    },

    createProject(input: PayloadOf<'project.create'>): Promise<PayloadOf<'project.list.result'>> {
      return request('project.create', input, 'project.list.result');
    },

    createProjectWorktree(
      projectId: string,
      baseRef?: string,
    ): Promise<PayloadOf<'project.worktree.created'>> {
      return request(
        'project.worktree.create',
        baseRef === undefined ? { projectId } : { projectId, baseRef },
        'project.worktree.created',
      );
    },

    removeProject(projectId: string): Promise<PayloadOf<'project.list.result'>> {
      return request('project.remove', { projectId }, 'project.list.result');
    },

    listProjects(): Promise<PayloadOf<'project.list.result'>> {
      return request('project.list', {}, 'project.list.result');
    },

    listExplorer(
      rootPath: string,
      relPath?: string,
      depth?: 1 | 2,
    ): Promise<PayloadOf<'explorer.list.result'>> {
      return request(
        'explorer.list',
        {
          rootPath,
          ...(relPath !== undefined ? { relPath } : {}),
          ...(depth !== undefined ? { depth } : {}),
        },
        'explorer.list.result',
      );
    },

    readExplorerFile(
      rootPath: string,
      relPath: string,
    ): Promise<PayloadOf<'explorer.read.result'>> {
      return request('explorer.read', { rootPath, relPath }, 'explorer.read.result');
    },

    watchExplorer(rootPath: string, watch: boolean): Promise<PayloadOf<'explorer.watch.result'>> {
      return request('explorer.watch', { rootPath, watch }, 'explorer.watch.result');
    },

    subscribeExplorerChanges(
      listener: (payload: PayloadOf<'explorer.dir.changed'>) => void,
    ): () => void {
      return pushBus.subscribe('explorer.dir.changed', (msg) => {
        listener(msg.payload);
      });
    },

    getGitStatus(repoPath: string, distro?: string): Promise<PayloadOf<'git.status.result'>> {
      return request(
        'git.status',
        distro ? { repoPath, distro } : { repoPath },
        'git.status.result',
      );
    },

    getGitDiff(input: PayloadOf<'git.diff'>): Promise<PayloadOf<'git.diff.result'>> {
      return request('git.diff', input, 'git.diff.result');
    },

    applyGitHunk(input: PayloadOf<'git.hunk.apply'>): Promise<PayloadOf<'git.mutation.result'>> {
      return request('git.hunk.apply', input, 'git.mutation.result');
    },

    commitGit(input: PayloadOf<'git.commit'>): Promise<PayloadOf<'git.mutation.result'>> {
      return request('git.commit', input, 'git.mutation.result');
    },

    getGitLog(input: PayloadOf<'git.log'>): Promise<PayloadOf<'git.log.result'>> {
      return request('git.log', input, 'git.log.result');
    },

    getGitBlame(input: PayloadOf<'git.blame'>): Promise<PayloadOf<'git.blame.result'>> {
      return request('git.blame', input, 'git.blame.result');
    },

    getGitCommit(input: PayloadOf<'git.show'>): Promise<PayloadOf<'git.show.result'>> {
      return request('git.show', input, 'git.show.result');
    },

    getGitBranches(input: PayloadOf<'git.branches'>): Promise<PayloadOf<'git.branches.result'>> {
      return request('git.branches', input, 'git.branches.result');
    },

    gitBranchAction(
      input: PayloadOf<'git.branch.action'>,
    ): Promise<PayloadOf<'git.mutation.result'>> {
      return request('git.branch.action', input, 'git.mutation.result');
    },

    gitSync(input: PayloadOf<'git.sync'>): Promise<PayloadOf<'git.mutation.result'>> {
      return request('git.sync', input, 'git.mutation.result');
    },

    openTerminal(input: PayloadOf<'terminal.open'>): Promise<PayloadOf<'terminal.opened'>> {
      return request('terminal.open', input, 'terminal.opened');
    },

    writeTerminal(terminalId: string, data: string): Promise<PayloadOf<'terminal.ack'>> {
      return request('terminal.write', { terminalId, data }, 'terminal.ack');
    },

    resizeTerminal(
      terminalId: string,
      cols: number,
      rows: number,
    ): Promise<PayloadOf<'terminal.ack'>> {
      return request('terminal.resize', { terminalId, cols, rows }, 'terminal.ack');
    },

    readTerminal(terminalId: string, afterByte: number): Promise<PayloadOf<'terminal.output'>> {
      return request('terminal.read', { terminalId, afterByte }, 'terminal.output');
    },

    closeTerminal(terminalId: string): Promise<PayloadOf<'terminal.ack'>> {
      return request('terminal.close', { terminalId }, 'terminal.ack');
    },

    listTerminalProfiles(): Promise<PayloadOf<'terminal.profiles.result'>> {
      return request('terminal.profiles', {}, 'terminal.profiles.result');
    },

    listExternalApps(): Promise<PayloadOf<'workspace.apps.list.result'>> {
      return request('workspace.apps.list', {}, 'workspace.apps.list.result');
    },

    openExternal(
      input: PayloadOf<'workspace.openExternal'>,
    ): Promise<PayloadOf<'workspace.openExternal.result'>> {
      return request('workspace.openExternal', input, 'workspace.openExternal.result');
    },

    listDevServers(
      input: PayloadOf<'devserver:list'>,
    ): Promise<PayloadOf<'devserver:list.result'>> {
      return request('devserver:list', input, 'devserver:list.result');
    },

    launchDevServer(
      input: PayloadOf<'devserver:launch'>,
    ): Promise<PayloadOf<'devserver:launch.result'>> {
      return request('devserver:launch', input, 'devserver:launch.result');
    },

    stopDevServer(input: PayloadOf<'devserver:stop'>): Promise<PayloadOf<'devserver:stop.result'>> {
      return request('devserver:stop', input, 'devserver:stop.result');
    },

    subscribeDevServerEvents(listener: (event: DevServerAgentEvent) => void): () => void {
      return pushBus.subscribeMany(
        ['dev_server_detected', 'dev_server_ready', 'dev_server_stopped'],
        (msg) => {
          listener({
            v: 1,
            kind: msg.type,
            ...msg.payload,
          } as DevServerAgentEvent);
        },
      );
    },
  };
}
