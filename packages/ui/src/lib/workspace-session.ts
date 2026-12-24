import type {
  ExplorerEntry,
  ExternalAppEntry,
  ExternalAppId,
  GitBlameLine,
  GitCommitEntry,
  GitDiffFile,
  ProjectRecord,
} from '@usagii/shared';
import type { Accessor } from 'solid-js';
import { AppearanceIpcError, type PayloadOf, type WorkspaceSessionIpc } from './engine-ipc';
import { createSyncedSignal, syncFlush, withoutSyncFlush } from './sync-signal';

/** What a project selection came to; see `WorkspaceSession.selectProject`. */
export type ProjectSelection = 'selected' | 'missing' | 'superseded' | 'failed';

export interface ExplorerPreviewFile {
  readonly relPath: string;
  readonly isBinary: boolean;
  readonly truncated: boolean;
  readonly content: string;
}

export interface WorkspaceSession {
  readonly projects: Accessor<readonly ProjectRecord[]>;
  readonly activeProjectId: Accessor<string | null>;
  readonly activeWorktreePath: Accessor<string | null>;
  readonly explorerRelPath: Accessor<string>;
  readonly explorerEntries: Accessor<readonly ExplorerEntry[]>;
  readonly previewFile: Accessor<ExplorerPreviewFile | null>;
  readonly gitStatus: Accessor<PayloadOf<'git.status.result'> | null>;
  readonly requestedDiffStaged: Accessor<boolean>;
  readonly diffStaged: Accessor<boolean>;
  readonly diffLayout: Accessor<'unified' | 'split'>;
  readonly diffFiles: Accessor<readonly GitDiffFile[]>;
  readonly diffFileDetails: Accessor<Readonly<Record<string, GitDiffFile>>>;
  readonly loadingDiffFiles: Accessor<Readonly<Record<string, boolean>>>;
  readonly failedDiffFiles?: Accessor<Readonly<Record<string, boolean>>>;
  readonly branches: Accessor<readonly string[]>;
  readonly indexVersion: Accessor<string | null>;
  readonly staleWarning: Accessor<boolean>;
  readonly commits: Accessor<readonly GitCommitEntry[]>;
  readonly blameFile: Accessor<string | null>;
  readonly blameLines: Accessor<readonly GitBlameLine[]>;
  readonly terminalId: Accessor<string | null>;
  readonly terminalOutput: Accessor<string>;
  readonly terminalExited: Accessor<boolean>;
  readonly externalApps?: Accessor<readonly ExternalAppEntry[]>;
  readonly defaultExternalAppId?: Accessor<ExternalAppId | null>;
  readonly errorCode: Accessor<string | null>;
  readonly load: () => Promise<void>;
  readonly loadExternalApps?: () => Promise<void>;
  readonly openExternal?: (relPath?: string, appId?: ExternalAppId) => Promise<boolean>;
  readonly importProject: (rootPath: string, name?: string) => Promise<boolean>;
  readonly createProject: (input: PayloadOf<'project.create'>) => Promise<boolean>;
  /** New worktree for a project, optionally started from an existing local branch (`baseRef`). */
  readonly createProjectWorktree: (
    projectId: string,
    baseRef?: string,
  ) => Promise<PayloadOf<'project.worktree.created'>>;
  /**
   * Removes a project from the app's list. Its folder, files and sessions stay; the sessions show
   * in the Workspace. Optional for test doubles.
   */
  readonly removeProject?: (projectId: string) => Promise<boolean>;
  /** Reads the project list again after the engine added some itself; the open project stays. */
  readonly refreshProjects?: () => Promise<void>;
  /**
   * Opens a project (and optionally one of its worktrees). Resolves with what happened: `missing`
   * when the project isn't registered, `superseded` when a newer selection took over, `failed`
   * when its checkout couldn't be opened (the error is shown in the Git pane).
   */
  readonly selectProject: (projectId: string, worktreePath?: string) => Promise<ProjectSelection>;
  readonly selectWorktree: (path: string) => Promise<void>;
  readonly openExplorerDir: (relPath: string) => Promise<void>;
  /**
   * Lists one folder of the active worktree without changing `explorerRelPath`, so the file
   * tree can show several folders open at once. Resolves `null` when it could not be read.
   * Optional: a session without it falls back to one folder at a time.
   */
  readonly listExplorerDir?: (relPath: string) => Promise<readonly ExplorerEntry[] | null>;
  /**
   * Lists one folder (optionally with depth-2 lookahead). `speculative: true` (idle warming,
   * hover and focus prefetch) reports `null` on failure without publishing `errorCode` or
   * recording a failed folder; deliberate expansion and Retry leave it unset.
   */
  readonly listExplorerDirWithLookahead?: (
    relPath: string,
    depth?: 1 | 2,
    options?: { readonly speculative?: boolean },
  ) => Promise<{
    readonly entries: readonly ExplorerEntry[];
    readonly childrenByDir?: Readonly<Record<string, readonly ExplorerEntry[]>>;
  } | null>;
  /**
   * Subscribes to engine `explorer.dir.changed` pushes (`relPath` `''` is the root). The session
   * watches only the active worktree. Optional: test doubles and older transports omit it.
   */
  readonly onExplorerDirChanged?: (
    listener: (rootPath: string, relPath: string) => void,
  ) => () => void;
  readonly openExplorerFile: (relPath: string) => Promise<boolean>;
  readonly refreshGit: () => Promise<void>;
  readonly setDiffStaged: (staged: boolean) => Promise<void>;
  readonly setDiffLayout: (layout: 'unified' | 'split') => void;
  readonly loadFileDiff: (filePath: string, oldFilePath?: string) => Promise<GitDiffFile | null>;
  readonly applyHunk: (
    mode:
      | 'stage_hunk'
      | 'unstage_hunk'
      | 'stage_file'
      | 'unstage_file'
      | 'revert_hunk'
      | 'revert_file'
      | 'stage_all'
      | 'unstage_all',
    filePath?: string,
    hunkPatch?: string,
    threadId?: string,
    oldFilePath?: string,
  ) => Promise<void>;
  readonly commit: (message: string) => Promise<boolean>;
  readonly loadBranches: () => Promise<void>;
  readonly checkoutBranch: (branch: string) => Promise<boolean>;
  readonly createBranch: (branch: string) => Promise<boolean>;
  readonly syncGit: (
    action: PayloadOf<'git.sync'>['action'],
    branch?: string,
    expectedRepoPath?: string,
    expectedBranch?: string,
  ) => Promise<boolean>;
  readonly loadLog: (filePath?: string) => Promise<void>;
  readonly loadBlame: (filePath: string) => Promise<void>;
  readonly openTerminal: (cols?: number, rows?: number) => Promise<void>;
  readonly sendTerminalInput: (data: string) => Promise<void>;
  readonly resizeTerminal: (cols: number, rows: number) => Promise<void>;
  readonly closeTerminal: () => Promise<void>;
  readonly dispose: () => void;
}

/**
 * Reactive workspace session managing M4 projects, contained file explorer, Git status/diff/hunk
 * staging/commit/history/blame, and interactive ConPTY/WSL2 terminal output polling.
 */
export function createWorkspaceSession(
  ipc: WorkspaceSessionIpc,
  options: { readonly pollIntervalMs?: number } = {},
): WorkspaceSession {
  const pollIntervalMs = options.pollIntervalMs ?? 50;

  const [projects, setProjects] = createSyncedSignal<readonly ProjectRecord[]>([]);
  const [activeProjectId, setActiveProjectId] = createSyncedSignal<string | null>(null);
  const [activeWorktreePath, setActiveWorktreePath] = createSyncedSignal<string | null>(null);
  const [explorerRelPath, setExplorerRelPath] = createSyncedSignal('');
  const [explorerEntries, setExplorerEntries] = createSyncedSignal<readonly ExplorerEntry[]>([]);
  const [previewFile, setPreviewFile] = createSyncedSignal<ExplorerPreviewFile | null>(null);
  const [gitStatus, setGitStatus] = createSyncedSignal<PayloadOf<'git.status.result'> | null>(null);
  let summaryRequest = 0;
  let generation = 0;
  // Bumped each time a worktree is shown, so folder listings from an earlier visit report nothing.
  let worktreeVisit = 0;
  const [requestedDiffStaged, requestScope] = createSyncedSignal(false);
  const [diffStaged, setDiffStagedSignal] = createSyncedSignal(false);
  const [diffLayout, setDiffLayout] = createSyncedSignal<'unified' | 'split'>('unified');
  const emptyDict = <T>(): Record<string, T> => Object.create(null) as Record<string, T>;
  const withDictEntry = <T>(
    prev: Readonly<Record<string, T>>,
    key: string,
    value: T,
  ): Record<string, T> => {
    const next = Object.assign(emptyDict<T>(), prev);
    next[key] = value;
    return next;
  };
  const withoutDictEntry = <T>(
    prev: Readonly<Record<string, T>>,
    key: string,
  ): Record<string, T> => {
    const next = Object.assign(emptyDict<T>(), prev);
    delete next[key];
    return next;
  };

  const [diffFiles, setDiffFiles] = createSyncedSignal<readonly GitDiffFile[]>([]);
  const [diffFileDetails, setDiffFileDetails] = createSyncedSignal<
    Readonly<Record<string, GitDiffFile>>
  >(emptyDict<GitDiffFile>());
  const [loadingDiffFiles, setLoadingDiffFiles] = createSyncedSignal<
    Readonly<Record<string, boolean>>
  >(emptyDict<boolean>());
  const [failedDiffFiles, setFailedDiffFiles] = createSyncedSignal<
    Readonly<Record<string, boolean>>
  >(emptyDict<boolean>());
  const [branches, setBranches] = createSyncedSignal<readonly string[]>([]);
  const [indexVersion, setIndexVersion] = createSyncedSignal<string | null>(null);
  const [staleWarning, setStaleWarning] = createSyncedSignal(false);
  const [commits, setCommits] = createSyncedSignal<readonly GitCommitEntry[]>([]);
  const [blameFile, setBlameFile] = createSyncedSignal<string | null>(null);
  const [blameLines, setBlameLines] = createSyncedSignal<readonly GitBlameLine[]>([]);
  const [terminalId, setTerminalId] = createSyncedSignal<string | null>(null);
  const [terminalOutput, setTerminalOutput] = createSyncedSignal('');
  const [terminalExited, setTerminalExited] = createSyncedSignal(false);
  const [externalApps, setExternalApps] = createSyncedSignal<readonly ExternalAppEntry[]>([]);
  const [defaultExternalAppId, setDefaultExternalAppId] = createSyncedSignal<ExternalAppId | null>(
    null,
  );
  const [errorCode, writeErrorCode] = createSyncedSignal<string | null>(null);
  // Counts every error shown, restored ones included, so a recovering operation can tell whether
  // the error on screen is still the one it published.
  let errorSeq = 0;
  const setErrorCode = (code: string | null): void => {
    if (code !== null) errorSeq += 1;
    writeErrorCode(code);
  };
  let externalAppsLoaded = false;

  let disposed = false;
  let terminalCursor = 0;
  let pollTimer: ReturnType<typeof setInterval> | undefined;
  let pollBusy = false;
  let worktreeRequest = 0;
  let previewRequest = 0;
  const isCurrentWorktreeRequest = (request: number): boolean =>
    !disposed && request === worktreeRequest;

  const activeDistro = (): string | undefined => {
    const pid = activeProjectId();
    const proj = projects().find((p) => p.projectId === pid);
    return proj?.distro ?? undefined;
  };

  const captureError = (err: unknown): void => {
    if (err instanceof AppearanceIpcError) {
      setErrorCode(err.code);
      return;
    }
    setErrorCode('worker_failed');
  };

  const stopTerminalPolling = (): void => {
    if (pollTimer !== undefined) {
      clearInterval(pollTimer);
      pollTimer = undefined;
    }
  };

  const pollTerminalOnce = async (): Promise<void> => {
    const id = terminalId();
    if (disposed || !id || pollBusy) return;
    pollBusy = true;
    try {
      const out = await ipc.readTerminal(id, terminalCursor);
      if (disposed || terminalId() !== id) return;
      if (out.data.length > 0) {
        setTerminalOutput((prev) => `${prev}${out.data}`);
      }
      terminalCursor = out.nextByte;
      if (out.exited) {
        setTerminalExited(true);
        stopTerminalPolling();
      }
    } catch {
      // Ignore transient poll failure.
    } finally {
      pollBusy = false;
    }
  };

  const startTerminalPolling = (): void => {
    stopTerminalPolling();
    pollTimer = setInterval(() => {
      void pollTerminalOnce();
    }, pollIntervalMs);
  };

  const refreshWorktree = async (
    rootPath: string,
    project: ProjectRecord,
    request: number,
  ): Promise<boolean> => {
    const distro = project.distro ?? undefined;
    const staged = requestedDiffStaged();
    const [expRes, statusRes, diffRes, logRes] = await Promise.all([
      ipc.listExplorer(rootPath, ''),
      ipc.getGitStatus(rootPath, distro).catch(() => null),
      ipc.getGitDiff({ repoPath: rootPath, staged, summaryOnly: true, distro }).catch(() => null),
      ipc.getGitLog({ repoPath: rootPath, limit: 50, distro }).catch(() => null),
    ]);
    if (!isCurrentWorktreeRequest(request)) return false;
    // A project removed while its checkout loaded never becomes active.
    if (!projects().some((p) => p.projectId === project.projectId)) return false;
    withoutSyncFlush(() => {
      ++summaryRequest;
      ++generation;
      ++worktreeVisit;
      // Listings from the visit that ends here no longer count; neither does an error they showed.
      failedListings.clear();
      latestListing.clear();
      clearListingError();
      setDiffStagedSignal(staged);
      setActiveProjectId(project.projectId);
      setActiveWorktreePath(rootPath);
      setExplorerRelPath('');
      setExplorerEntries(expRes.entries);
      previewRequest += 1;
      setPreviewFile(null);
      setGitStatus(statusRes);
      setDiffFiles(diffRes?.files ?? []);
      setDiffFileDetails(emptyDict<GitDiffFile>());
      setLoadingDiffFiles(emptyDict<boolean>());
      setFailedDiffFiles(emptyDict<boolean>());
      setIndexVersion(diffRes?.indexVersion ?? statusRes?.indexVersion ?? null);
      setStaleWarning(false);
      setCommits(logRes?.commits ?? []);
      setBlameFile(null);
      setBlameLines([]);
    });
    syncFlush();
    syncExplorerWatch(rootPath);
    if (staged !== requestedDiffStaged()) await refreshGit();

    return true;
  };

  const refreshGit = async (): Promise<void> => {
    const request = ++summaryRequest;
    const staged = requestedDiffStaged();
    const repoPath = activeWorktreePath();
    if (!repoPath) return;
    const distro = activeDistro();
    try {
      setErrorCode(null);
      const [statusRes, diffRes, logRes] = await Promise.all([
        ipc.getGitStatus(repoPath, distro),
        ipc.getGitDiff({ repoPath, staged, summaryOnly: true, distro }),
        ipc.getGitLog({ repoPath, limit: 50, distro }),
      ]);
      if (disposed || request !== summaryRequest || repoPath !== activeWorktreePath()) return;
      withoutSyncFlush(() => {
        ++generation;
        setDiffStagedSignal(staged);
        setGitStatus(statusRes);
        setDiffFiles(diffRes.files);
        setDiffFileDetails(emptyDict<GitDiffFile>());
        setLoadingDiffFiles(emptyDict<boolean>());
        setFailedDiffFiles(emptyDict<boolean>());
        setIndexVersion(diffRes.indexVersion);
        setCommits(logRes.commits);
      });
      syncFlush();
    } catch (err) {
      if (disposed || request !== summaryRequest) return;
      requestScope(diffStaged());
      captureError(err);
    }
  };

  const load = async (): Promise<void> => {
    const request = ++worktreeRequest;
    try {
      setErrorCode(null);
      const res = await ipc.listProjects();
      if (!isCurrentWorktreeRequest(request)) return;
      setProjects(res.projects);
      const initial =
        res.projects.find((p) => p.projectId === res.activeProjectId) ?? res.projects[0];
      if (initial) {
        await refreshWorktree(initial.rootPath, initial, request);
      }
    } catch (err) {
      if (isCurrentWorktreeRequest(request)) captureError(err);
    }
  };

  const refreshProjects = async (): Promise<void> => {
    if (activeProjectId() === null) return load();
    try {
      const res = await ipc.listProjects();
      if (!disposed) setProjects(res.projects);
    } catch (err) {
      captureError(err);
    }
  };

  const updateProjectCatalog = async (
    operation: () => Promise<PayloadOf<'project.list.result'>>,
  ): Promise<boolean> => {
    const request = ++worktreeRequest;
    try {
      setErrorCode(null);
      const res = await operation();
      if (disposed) return false;
      if (!isCurrentWorktreeRequest(request)) {
        // A superseded write may have saved projects; retain new entries without replacing newer data.
        setProjects((current) => {
          const known = new Set(current.map((project) => project.projectId));
          const added = res.projects.filter((project) => !known.has(project.projectId));
          return added.length > 0 ? [...current, ...added] : current;
        });
        return false;
      }
      setProjects(res.projects);
      const target = res.projects.find((p) => p.projectId === res.activeProjectId);
      if (!target) throw new AppearanceIpcError('not_found');
      return await refreshWorktree(target.rootPath, target, request);
    } catch (err) {
      if (isCurrentWorktreeRequest(request)) captureError(err);
      return false;
    }
  };

  const importProject = async (rootPath: string, name?: string): Promise<boolean> => {
    const clean = rootPath.trim();
    if (!clean) return false;
    return updateProjectCatalog(() => ipc.importProject(clean, name?.trim() || undefined));
  };

  const createProject = (input: PayloadOf<'project.create'>): Promise<boolean> =>
    updateProjectCatalog(() => {
      if (!ipc.createProject) throw new AppearanceIpcError('unavailable');
      return ipc.createProject(input);
    });

  const createProjectWorktree = async (projectId: string, baseRef?: string) => {
    if (!ipc.createProjectWorktree) throw new AppearanceIpcError('unavailable');
    return ipc.createProjectWorktree(projectId, baseRef);
  };

  // Engine directory watcher for the active worktree: one watch per visit, released on leave.
  let watchedRoot: string | null = null;
  const syncExplorerWatch = (root: string | null): void => {
    if (!ipc.watchExplorer || root === watchedRoot) return;
    const previous = watchedRoot;
    watchedRoot = disposed ? null : root;
    if (previous) void ipc.watchExplorer(previous, false).catch(() => undefined);
    if (watchedRoot) void ipc.watchExplorer(watchedRoot, true).catch(() => undefined);
  };

  const explorerChangeListeners = new Set<(rootPath: string, relPath: string) => void>();
  let unsubscribeExplorerPush: (() => void) | undefined;
  const onExplorerDirChanged = (
    listener: (rootPath: string, relPath: string) => void,
  ): (() => void) => {
    explorerChangeListeners.add(listener);
    if (!unsubscribeExplorerPush && ipc.subscribeExplorerChanges) {
      unsubscribeExplorerPush = ipc.subscribeExplorerChanges((payload) => {
        if (disposed) return;
        for (const fn of explorerChangeListeners) fn(payload.rootPath, payload.relPath);
      });
    }
    return () => {
      explorerChangeListeners.delete(listener);
    };
  };

  /** Clears the active checkout: no project, folder, files, preview or Git state. */
  const detachWorktree = (): void => {
    withoutSyncFlush(() => {
      ++summaryRequest;
      ++generation;
      ++worktreeVisit;
      failedListings.clear();
      latestListing.clear();
      clearListingError();
      setActiveProjectId(null);
      setActiveWorktreePath(null);
      setExplorerRelPath('');
      setExplorerEntries([]);
      previewRequest += 1;
      setPreviewFile(null);
      setGitStatus(null);
      setDiffFiles([]);
      setDiffFileDetails(emptyDict<GitDiffFile>());
      setLoadingDiffFiles(emptyDict<boolean>());
      setFailedDiffFiles(emptyDict<boolean>());
      setIndexVersion(null);
      setStaleWarning(false);
      setCommits([]);
      setBlameFile(null);
      setBlameLines([]);
    });
    syncFlush();
    syncExplorerWatch(null);
  };

  const removeProject = async (projectId: string): Promise<boolean> => {
    if (!ipc.removeProject) {
      setErrorCode('unavailable');
      return false;
    }
    try {
      setErrorCode(null);
      const res = await ipc.removeProject(projectId);
      if (disposed) return false;
      setProjects(res.projects);
      if (activeProjectId() === projectId) {
        // Cancel any in-flight checkout load for the removed active project before detaching.
        ++worktreeRequest;
        // Let go of the removed checkout first, so nothing shows it if the next one can't open.
        detachWorktree();
        const next = res.projects[0];
        if (next) await selectProject(next.projectId);
      }
      return true;
    } catch (err) {
      captureError(err);
      return false;
    }
  };

  const selectProject = async (
    projectId: string,
    worktreePath?: string,
  ): Promise<ProjectSelection> => {
    const target = projects().find((p) => p.projectId === projectId);
    if (!target) return 'missing';
    const request = ++worktreeRequest;
    try {
      setErrorCode(null);
      await refreshWorktree(worktreePath ?? target.rootPath, target, request);
    } catch (err) {
      if (!isCurrentWorktreeRequest(request)) return 'superseded';
      captureError(err);
      return 'failed';
    }
    if (!isCurrentWorktreeRequest(request)) return 'superseded';
    return activeProjectId() === projectId ? 'selected' : 'failed';
  };

  const selectWorktree = async (path: string): Promise<void> => {
    const projectId = activeProjectId();
    if (projectId) await selectProject(projectId, path);
  };

  const openExplorerDir = async (relPath: string): Promise<void> => {
    const rootPath = activeWorktreePath();
    if (!rootPath) return;
    try {
      setErrorCode(null);
      const res = await ipc.listExplorer(rootPath, relPath);
      if (disposed) return;
      setExplorerRelPath(res.relPath);
      setExplorerEntries(res.entries);
    } catch (err) {
      captureError(err);
    }
  };

  // Folder listings that failed in this visit to the worktree. When the last one recovers, the
  // error shown is cleared, but only if a listing failure published it and no other operation has
  // shown an error since.
  const failedListings = new Set<string>();
  const EXPLORER_ENTRY_CAP = 500;
  let listingErrorSeq = -1;
  // The newest listing request for each folder: an older one that finishes late must not change
  // the error state that a newer request for the same folder has set.
  const latestListing = new Map<string, number>();
  let listingRequestSeq = 0;
  const clearListingError = (): void => {
    if (failedListings.size === 0 && listingErrorSeq === errorSeq && errorCode() !== null) {
      setErrorCode(null);
    }
  };
  const listExplorerDirWithLookahead = async (
    relPath: string,
    depth: 1 | 2 = 2,
    listOptions: { readonly speculative?: boolean } = {},
  ): Promise<{
    readonly entries: readonly ExplorerEntry[];
    readonly childrenByDir?: Readonly<Record<string, readonly ExplorerEntry[]>>;
  } | null> => {
    const rootPath = activeWorktreePath();
    if (!rootPath) return null;
    if (listOptions.speculative) {
      // A prefetch nobody asked for never touches the error banner or the failed-folder record.
      try {
        const res = await ipc.listExplorer(rootPath, relPath, depth);
        if (disposed || activeWorktreePath() !== rootPath) return null;
        return {
          entries: res.entries,
          ...(res.childrenByDir ? { childrenByDir: res.childrenByDir } : {}),
        };
      } catch {
        return null;
      }
    }
    const visit = worktreeVisit;
    const request = ++listingRequestSeq;
    latestListing.set(relPath, request);
    // A request from an earlier visit, or one a newer request for this folder overtook, reports nothing.
    const isLatest = (): boolean =>
      !disposed && visit === worktreeVisit && latestListing.get(relPath) === request;
    try {
      const res = await ipc.listExplorer(rootPath, relPath, depth);
      if (disposed || activeWorktreePath() !== rootPath) return null;
      const result = {
        entries: res.entries,
        ...(res.childrenByDir ? { childrenByDir: res.childrenByDir } : {}),
      };
      if (!isLatest()) return result;
      latestListing.delete(relPath);
      failedListings.delete(relPath);
      // A failed folder this listing no longer shows (removed or renamed) has nothing left to retry.
      // A listing at the engine's entry cap may leave out folders that still exist, so it proves nothing.
      const base = relPath === '' ? '' : `${relPath}/`;
      const dirs = res.entries.filter((e) => e.isDir).map((e) => e.relPath);
      const complete = res.entries.length < EXPLORER_ENTRY_CAP;
      for (const failed of complete ? failedListings : []) {
        if (!failed.startsWith(base) || failed === relPath) continue;
        if (!dirs.some((dir) => failed === dir || failed.startsWith(`${dir}/`))) {
          failedListings.delete(failed);
        }
      }
      clearListingError();
      return result;
    } catch (err) {
      if (disposed || activeWorktreePath() !== rootPath || !isLatest()) return null;
      latestListing.delete(relPath);
      captureError(err);
      listingErrorSeq = errorSeq;
      failedListings.add(relPath);
      return null;
    }
  };

  const listExplorerDir = async (relPath: string): Promise<readonly ExplorerEntry[] | null> => {
    const res = await listExplorerDirWithLookahead(relPath, 1);
    return res ? res.entries : null;
  };

  const openExplorerFile = async (relPath: string): Promise<boolean> => {
    const rootPath = activeWorktreePath();
    if (!rootPath) return false;
    const req = ++previewRequest;
    try {
      setErrorCode(null);
      const res = await ipc.readExplorerFile(rootPath, relPath);
      if (disposed || req !== previewRequest || rootPath !== activeWorktreePath()) return false;
      setPreviewFile({
        relPath: res.relPath,
        isBinary: res.isBinary,
        truncated: res.truncated,
        content: res.content,
      });
      return true;
    } catch (err) {
      if (!disposed && req === previewRequest && rootPath === activeWorktreePath()) {
        captureError(err);
      }
      return false;
    }
  };

  const setDiffStaged = async (staged: boolean): Promise<void> => {
    requestScope(staged);
    await refreshGit();
  };

  const loadFileDiff = async (
    filePath: string,
    oldFilePath?: string,
  ): Promise<GitDiffFile | null> => {
    const version = generation;
    const current = () => !disposed && version === generation;
    if (Object.hasOwn(loadingDiffFiles(), filePath)) return null;
    const details = diffFileDetails();
    if (Object.hasOwn(details, filePath)) {
      const existing = details[filePath];
      if (existing) return existing;
    }
    const summaryEntry = diffFiles().find((f) => f.newPath === filePath);
    if (summaryEntry && summaryEntry.hunks.length > 0) {
      setDiffFileDetails((prev) => withDictEntry(prev, filePath, summaryEntry));
      return summaryEntry;
    }
    const repoPath = activeWorktreePath();
    if (!repoPath) return null;
    const staged = diffStaged();
    const distro = activeDistro();
    const resolvedOldPath =
      oldFilePath ??
      (summaryEntry && summaryEntry.oldPath !== summaryEntry.newPath
        ? summaryEntry.oldPath
        : undefined);
    setFailedDiffFiles((prev) => withoutDictEntry(prev, filePath));
    setLoadingDiffFiles((prev) => withDictEntry(prev, filePath, true));
    try {
      const res = await ipc.getGitDiff({
        repoPath,
        staged,
        filePath,
        ...(resolvedOldPath ? { oldFilePath: resolvedOldPath } : {}),
        distro,
      });
      if (!current()) {
        return null;
      }
      const match =
        res.indexVersion === indexVersion()
          ? (res.files.find((f) => f.newPath === filePath) ?? null)
          : null;
      if (match) {
        setDiffFileDetails((prev) => withDictEntry(prev, filePath, match));
      } else {
        setFailedDiffFiles((prev) => withDictEntry(prev, filePath, true));
      }
      return match;
    } catch (err) {
      if (!current()) return null;
      setFailedDiffFiles((prev) => withDictEntry(prev, filePath, true));
      captureError(err);
      return null;
    } finally {
      if (current()) {
        setLoadingDiffFiles((prev) => withoutDictEntry(prev, filePath));
      }
    }
  };

  const applyHunk = async (
    mode:
      | 'stage_hunk'
      | 'unstage_hunk'
      | 'stage_file'
      | 'unstage_file'
      | 'revert_hunk'
      | 'revert_file'
      | 'stage_all'
      | 'unstage_all',
    filePath?: string,
    hunkPatch?: string,
    threadId?: string,
    oldFilePath?: string,
  ): Promise<void> => {
    if (diffStaged() !== requestedDiffStaged()) return;
    const repoPath = activeWorktreePath();
    const expectedIndexVersion = indexVersion();
    if (!repoPath || !expectedIndexVersion) return;
    try {
      setErrorCode(null);
      const res = await ipc.applyGitHunk({
        repoPath,
        mode,
        ...(filePath !== undefined ? { filePath } : {}),
        ...(oldFilePath ? { oldFilePath } : {}),
        ...(hunkPatch !== undefined ? { hunkPatch } : {}),
        expectedIndexVersion,
        ...(activeDistro() ? { distro: activeDistro() } : {}),
        ...(threadId ? { threadId } : {}),
      });
      if (disposed) return;
      if (res.stale) {
        setStaleWarning(true);
        setIndexVersion(res.indexVersion);

        return;
      }
      setStaleWarning(false);
      await refreshGit();
    } catch (err) {
      captureError(err);
    }
  };

  const loadBranches = async (): Promise<void> => {
    const repoPath = activeWorktreePath();
    if (!repoPath || !ipc.getGitBranches) return;
    try {
      const res = await ipc.getGitBranches({
        repoPath,
        ...(activeDistro() ? { distro: activeDistro() } : {}),
      });
      if (disposed || repoPath !== activeWorktreePath()) return;
      setBranches(res.branches);
    } catch (err) {
      captureError(err);
    }
  };

  const runBranchAction = async (
    action: 'checkout' | 'create',
    branch: string,
  ): Promise<boolean> => {
    const repoPath = activeWorktreePath();
    const trimmed = branch.trim();
    if (!repoPath || !trimmed || !ipc.gitBranchAction) return false;
    try {
      setErrorCode(null);
      const res = await ipc.gitBranchAction({
        repoPath,
        action,
        branch: trimmed,
        ...(activeDistro() ? { distro: activeDistro() } : {}),
      });
      if (disposed) return false;
      await Promise.all([refreshGit(), loadBranches()]);
      return res.applied;
    } catch (err) {
      captureError(err);
      return false;
    }
  };

  const checkoutBranch = (branch: string): Promise<boolean> => runBranchAction('checkout', branch);
  const createBranch = (branch: string): Promise<boolean> => runBranchAction('create', branch);

  const syncGit = async (
    action: PayloadOf<'git.sync'>['action'],
    branch?: string,
    expectedRepoPath?: string,
    expectedBranch?: string,
  ): Promise<boolean> => {
    const repoPath = activeWorktreePath();
    if (!repoPath || !ipc.gitSync) return false;
    if (expectedRepoPath !== undefined && repoPath !== expectedRepoPath) return false;
    if (expectedBranch !== undefined && gitStatus()?.branch !== expectedBranch) return false;
    try {
      setErrorCode(null);
      const res = await ipc.gitSync({
        repoPath,
        action,
        ...(expectedRepoPath ? { expectedRepoPath } : {}),
        ...(expectedBranch ? { expectedBranch } : {}),
        ...(branch ? { branch } : {}),
        ...(activeDistro() ? { distro: activeDistro() } : {}),
      });
      if (disposed) return false;
      await refreshGit();
      return res.applied;
    } catch (err) {
      captureError(err);
      const savedError = errorCode();
      if (action === 'stash_pop' || action === 'pull' || action === 'pull_origin') {
        await refreshGit();
        if (!disposed && savedError) setErrorCode(savedError);
      }
      return false;
    }
  };

  const commit = async (message: string): Promise<boolean> => {
    const repoPath = activeWorktreePath();
    const expectedIndexVersion = indexVersion();
    const trimmed = message.trim();
    if (!repoPath || !expectedIndexVersion || !trimmed) return false;
    try {
      setErrorCode(null);
      const res = await ipc.commitGit({
        repoPath,
        message: trimmed,
        expectedIndexVersion,
        ...(activeDistro() ? { distro: activeDistro() } : {}),
      });
      if (disposed) return false;
      if (res.stale) {
        setStaleWarning(true);
        setIndexVersion(res.indexVersion);

        return false;
      }
      setStaleWarning(false);
      await refreshGit();
      return res.applied;
    } catch (err) {
      captureError(err);
      return false;
    }
  };

  // Each loadLog call takes a generation; a reply is applied only while it is still the newest call
  // and the project / worktree it was requested for is still selected.
  let logRequest = 0;
  const loadLog = async (filePath?: string): Promise<void> => {
    const repoPath = activeWorktreePath();
    if (!repoPath) return;
    const projectId = activeProjectId();
    const request = ++logRequest;
    const isCurrentLogRequest = (): boolean =>
      !disposed &&
      request === logRequest &&
      repoPath === activeWorktreePath() &&
      projectId === activeProjectId();
    try {
      setErrorCode(null);
      const res = await ipc.getGitLog({
        repoPath,
        limit: 50,
        ...(filePath ? { filePath } : {}),
        ...(activeDistro() ? { distro: activeDistro() } : {}),
      });
      if (isCurrentLogRequest()) {
        setCommits(res.commits);
      }
    } catch (err) {
      if (isCurrentLogRequest()) captureError(err);
    }
  };

  // A blame reply is applied only during the checkout visit it was requested in: one that lands
  // after the project was removed or another checkout opened would show the old file's lines.
  const loadBlame = async (filePath: string): Promise<void> => {
    const repoPath = activeWorktreePath();
    if (!repoPath) return;
    const visit = worktreeVisit;
    const isCurrentVisit = (): boolean => !disposed && visit === worktreeVisit;
    try {
      setErrorCode(null);
      const res = await ipc.getGitBlame({
        repoPath,
        filePath,
        ...(activeDistro() ? { distro: activeDistro() } : {}),
      });
      if (isCurrentVisit()) {
        setBlameFile(res.filePath);
        setBlameLines(res.lines);
      }
    } catch (err) {
      if (isCurrentVisit()) captureError(err);
    }
  };

  const openTerminal = async (cols = 100, rows = 28): Promise<void> => {
    const worktreeRoot = activeWorktreePath();
    if (!worktreeRoot) return;
    try {
      setErrorCode(null);
      const existing = terminalId();
      if (existing) {
        await ipc.closeTerminal(existing).catch(() => undefined);
      }
      const opened = await ipc.openTerminal({
        worktreeRoot,
        cols,
        rows,
        ...(activeDistro() ? { distro: activeDistro() } : {}),
      });
      if (disposed) return;
      terminalCursor = 0;
      setTerminalId(opened.terminalId);
      setTerminalOutput('');
      setTerminalExited(false);

      startTerminalPolling();
      await pollTerminalOnce();
    } catch (err) {
      captureError(err);
    }
  };

  const sendTerminalInput = async (data: string): Promise<void> => {
    const id = terminalId();
    if (!id || !data) return;
    try {
      setErrorCode(null);
      await ipc.writeTerminal(id, data);
      await pollTerminalOnce();
    } catch (err) {
      captureError(err);
    }
  };

  const resizeTerminal = async (cols: number, rows: number): Promise<void> => {
    const id = terminalId();
    if (!id) return;
    try {
      await ipc.resizeTerminal(id, cols, rows);
    } catch (err) {
      captureError(err);
    }
  };

  const closeTerminal = async (): Promise<void> => {
    const id = terminalId();
    stopTerminalPolling();
    if (!id) return;
    try {
      await ipc.closeTerminal(id);
    } catch {
      // Ignore already-closed terminal.
    } finally {
      if (!disposed) {
        setTerminalId(null);
        setTerminalExited(false);
      }
    }
  };

  const loadExternalApps = async (): Promise<void> => {
    if (externalAppsLoaded || !ipc.listExternalApps) return;
    externalAppsLoaded = true;
    try {
      const res = await ipc.listExternalApps();
      if (!disposed) {
        setExternalApps(res.apps);
        setDefaultExternalAppId(res.defaultAppId);
      }
    } catch {
      externalAppsLoaded = false;
    }
  };

  const openExternal = async (relPath?: string, appId?: ExternalAppId): Promise<boolean> => {
    const worktreeRoot = activeWorktreePath();
    if (!worktreeRoot || !ipc.openExternal) return false;
    try {
      setErrorCode(null);
      const res = await ipc.openExternal({
        worktreeRoot,
        ...(relPath ? { relPath } : {}),
        ...(appId ? { appId } : {}),
        ...(activeDistro() ? { distro: activeDistro() } : {}),
      });
      if (!disposed && res.opened && res.appId) {
        const picked = externalApps().find((a) => a.id === res.appId);
        if (picked?.category === 'ide') {
          setDefaultExternalAppId(res.appId);
        }
      }
      return res.opened;
    } catch (err) {
      captureError(err);
      return false;
    }
  };

  const dispose = (): void => {
    syncExplorerWatch(null);
    disposed = true;
    stopTerminalPolling();
    unsubscribeExplorerPush?.();
    unsubscribeExplorerPush = undefined;
    explorerChangeListeners.clear();
  };

  return {
    projects,
    activeProjectId,
    activeWorktreePath,
    explorerRelPath,
    explorerEntries,
    listExplorerDir,
    listExplorerDirWithLookahead,
    onExplorerDirChanged,
    previewFile,
    gitStatus,
    diffStaged,
    requestedDiffStaged,
    diffLayout,
    diffFiles,
    diffFileDetails,
    loadingDiffFiles,
    failedDiffFiles,
    branches,
    indexVersion,
    staleWarning,
    commits,
    blameFile,
    blameLines,
    terminalId,
    terminalOutput,
    terminalExited,
    externalApps,
    defaultExternalAppId,
    errorCode,
    load,
    loadExternalApps,
    openExternal,
    importProject,
    createProject,
    createProjectWorktree,
    removeProject,
    refreshProjects,
    selectProject,
    selectWorktree,
    openExplorerDir,
    openExplorerFile,
    refreshGit,
    setDiffStaged,
    setDiffLayout,
    loadFileDiff,
    applyHunk,
    commit,
    loadBranches,
    checkoutBranch,
    createBranch,
    syncGit,
    loadLog,
    loadBlame,
    openTerminal,
    sendTerminalInput,
    resizeTerminal,
    closeTerminal,
    dispose,
  };
}
