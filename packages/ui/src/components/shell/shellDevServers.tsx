import { createEffect, createMemo, Loading, lazy, onCleanup } from 'solid-js';
import type { DevServersHost } from '../../features/devserver/host';
import { isLive } from '../../features/devserver/runs';
import { type DevServerStore, useDevServerStore } from '../../features/devserver/useDevServerStore';
import type { createTerminalSessions } from '../../features/terminal/terminalSessions';
import type { createChatSession } from '../../lib/chat-session';
import type { WorkspaceSessionIpc } from '../../lib/engine-ipc';
import { createOrderedDraft, insertTextAt } from '../../lib/ordered-draft';
import { createSyncedSignal, withoutSyncFlush } from '../../lib/sync-signal';
import type { createWorkspaceSession } from '../../lib/workspace-session';
import { ComputerProgramming } from '../../primitives/icon';
import { spawnToast } from '../../primitives/shared';
import type { ShellLayout } from './createShellLayout';
import type { ShellSessions } from './createShellSessions';
import type { ShellPaneRegistries } from './registerShellPanes';

const loadDrawer = () => import('../../features/devserver/DevServersDrawer');
const LazyDrawer = lazy(() => loadDrawer().then((m) => ({ default: m.DevServersDrawer })));

/** Servers left running from before a reload are looked for once the start is over. */
const LOOK_AFTER_MS = 3_000;

export interface ShellDevServerStore extends DevServerStore {
  /** Reads the list of projects, which opens the one that was open last. */
  readonly readProjects: () => Promise<void>;
  /** The folders of all projects: `undefined` until they were read, `null` when that failed. */
  readonly folders: () => readonly string[] | null | undefined;
}

/** The dev server store of the shell: the open checkout is read when it opens, other projects' soon after. */
export function createShellDevServerStore(deps: {
  readonly ipc: WorkspaceSessionIpc;
  readonly workspaceSession: ReturnType<typeof createWorkspaceSession>;
  readonly chatSession: ReturnType<typeof createChatSession>;
  readonly terminalSessions: ReturnType<typeof createTerminalSessions>;
  readonly ready: () => boolean;
  readonly openPreview: (url: string, title: string) => void;
  readonly focusTerminal: (ptyId: string, label?: string) => void;
}): ShellDevServerStore {
  const { workspaceSession } = deps;
  const [projectsRead, setProjectsRead] = createSyncedSignal(false);
  const activeProject = () =>
    workspaceSession.projects().find((p) => p.projectId === workspaceSession.activeProjectId());
  const store = useDevServerStore({
    ipc: deps.ipc,
    getActiveWorktreePath: () => workspaceSession.activeWorktreePath() ?? null,
    getActiveThreadId: () => deps.chatSession.activeThreadId(),
    getDistro: (path) =>
      (path === workspaceSession.activeWorktreePath()
        ? activeProject()
        : workspaceSession.projects().find((project) => project.rootPath === path)
      )?.distro,
    onOpenBrowserPreview: (url, opts) => {
      const focused = opts.preserveFocus ? (document.activeElement as HTMLElement | null) : null;
      deps.openPreview(url, 'Preview');
      if (!focused?.isConnected) return;
      queueMicrotask(() => {
        if (focused.isConnected) focused.focus?.();
      });
    },
    onPtyLaunched: (ptyId, target) => {
      void deps.terminalSessions.attach(ptyId, { label: target.label, select: false });
    },
    onFocusTerminal: (ptyId, target) => deps.focusTerminal(ptyId, target?.label),
  });
  onCleanup(store.dispose);

  createEffect(
    () =>
      [
        deps.ready(),
        workspaceSession.activeWorktreePath(),
        activeProject()?.distro ?? null,
      ] as const,
    ([ready, path]) => {
      if (ready && path) void store.refresh(path).catch(() => undefined);
    },
  );
  const loaded = createMemo(() => deps.ready() && workspaceSession.projects().length > 0);
  createEffect(loaded, (ready) => {
    if (!ready) return undefined;
    const timer = setTimeout(() => {
      // Asking about a WSL folder would start its distro, so those wait until the drawer opens.
      for (const { rootPath, distro } of workspaceSession.projects()) {
        if (!distro) void store.refresh(rootPath).catch(() => undefined);
      }
    }, LOOK_AFTER_MS);
    return () => clearTimeout(timer);
  });
  return {
    ...store,
    readProjects: () => workspaceSession.load().finally(() => setProjectsRead(true)),
    folders: () => {
      if (!projectsRead()) return undefined;
      const projects = workspaceSession.projects();
      const failed = projects.length === 0 && workspaceSession.errorCode() !== null;
      return failed ? null : projects.map((project) => project.rootPath);
    },
  };
}

const folderOf = (path: string): string => path.split(/[\\/]/).findLast(Boolean) ?? path;

/**
 * @feature registerShellDevServers
 * @invariants
 * - Registers the `devservers` drawer, with the number of servers that are up as its badge, and gives the title bar
 *   button, the chat cards and the session marks their `DevServersHost`.
 * @consumers `shellFeatures.tsx`
 */
export function registerShellDevServers(
  sessions: ShellSessions,
  shellLayout: ShellLayout,
  panes: ShellPaneRegistries,
): DevServersHost {
  const { i18n, chatSession, workspaceSession, devServerStore: store } = sessions;

  const report = (work: Promise<unknown>): void => {
    work.catch(() => spawnToast('error', i18n.t('devserver.failed')));
  };
  // A worktree outside the project's folder is only known to belong to it while it is open.
  const places = new Map<string, string>();
  const placeOf = (path: string): string => {
    const projects = workspaceSession.projects();
    const root = projects.find((project) => project.rootPath === path);
    if (root) return root.name;
    const open = projects.find((p) => p.projectId === workspaceSession.activeProjectId());
    if (open && path === workspaceSession.activeWorktreePath()) places.set(path, open.name);
    const project = places.get(path);
    return project ? `${project}, ${folderOf(path)}` : folderOf(path);
  };

  // In the shell's body, where a forced flush would run the effects of others inside this scope.
  withoutSyncFlush(() => {
    panes.shellDrawerRegistry.register({
      id: 'devservers',
      get label() {
        return i18n.t('devserver.title');
      },
      order: 5,
      icon: () => <ComputerProgramming class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      badge: () => store.entries().filter(({ target }) => isLive(target)).length,
      onPreload: () => {
        void loadDrawer();
      },
      component: () => (
        <Loading fallback={null}>
          <LazyDrawer />
        </Loading>
      ),
    });
  });

  return {
    store,
    placeOf,
    offers: (path) =>
      path === workspaceSession.activeWorktreePath() ||
      workspaceSession.projects().some((project) => project.rootPath === path),
    sessionTitle: (threadId) =>
      chatSession.threads().find((thread) => thread.threadId === threadId)?.title,
    openSession: shellLayout.openNotifiedChat,
    openDrawer: () => shellLayout.openDrawer('devservers'),
    drawerOpen: () => shellLayout.sidebarOpen() && shellLayout.drawerPanel() === 'devservers',
    folders: store.folders,
    readFolders: () => void store.readProjects(),
    askToFix: ({ target }) => {
      const text = i18n.t('devserver.fixPrompt', {
        command: target.command,
        reason: target.errorMessage ?? '',
      });
      // The session that started it may be deleted by now.
      const own = chatSession.threads().find((thread) => thread.threadId === target.threadId);
      const threadId = own?.threadId ?? chatSession.activeThreadId();
      if (threadId && threadId !== chatSession.activeThreadId()) {
        shellLayout.openNotifiedChat(threadId);
      }
      chatSession.updateDraftForThread?.(threadId, (prev) =>
        prev.parts.length === 0 ? createOrderedDraft(text) : insertTextAt(prev, `\n${text}`),
      );
    },
    report,
    stopAll: () =>
      report(
        store.stopAll().then(({ startAgain, failed }) => {
          const said = i18n.t(failed ? 'devserver.stoppedSome' : 'devserver.stoppedAll');
          const undo = startAgain && (() => report(startAgain()));
          spawnToast(
            failed ? 'error' : 'success',
            said,
            undo ? i18n.t('devserver.undo') : undefined,
            undo ?? undefined,
          );
        }),
      ),
  };
}
