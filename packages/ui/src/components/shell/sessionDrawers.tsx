/** The rail's two session drawers: the sessions pane and the archived sessions. */
import { createMemo, onCleanup } from 'solid-js';
import { createBranchPullRequests } from '../../lib/branch-pull-requests';
import { createProjectColoring } from '../../lib/project-look';
import { openProjectSettings } from '../../lib/project-settings-request';
import { Archive, Comment } from '../../primitives/icon';
import { spawnToast } from '../../primitives/shared';
import type { DrawerRegistration } from '../../registries';
import { ThreadSidebar } from '../chat/ThreadSidebar';
import type { RegisterShellPanesArgs } from './registerShellPanes';

export function sessionDrawers(args: RegisterShellPanesArgs): readonly DrawerRegistration[] {
  const { sessions, shellLayout } = args;
  const { i18n, chatSession, workspaceSession, importSession, profileSession, threadDelete } =
    sessions;
  const { envKind, setEnvKind, openDrawer, sideChatLifecycle, visibleRightPanes } = shellLayout;

  const pullRequests = createBranchPullRequests(sessions.appRpc);
  onCleanup(pullRequests.dispose);
  createProjectColoring(workspaceSession.projects, sessions.appSettings.setting('project'));

  // "Open in split pane" shows a session in a Side chat tab, which adopts its thread instead of starting one.
  const sessionIn = (
    tab: { readonly id: string; readonly kind: string } | undefined,
  ): string | null =>
    tab?.kind === 'side-chat' ? sideChatLifecycle.getSideChatStore(tab.id).threadId() : null;
  const openBeside = (threadId: string): void => {
    const held = [...shellLayout.rightPanes(), ...shellLayout.detached.panes()]
      .flatMap((pane) => pane.tabs)
      .find((tab) => sessionIn(tab) === threadId);
    const tabId = shellLayout.openSideChatTab(held?.id);
    if (!held) void sideChatLifecycle.getSideChatStore(tabId).adoptThread?.(threadId);
  };
  /** Sessions on screen beside Main count as seen, and their rows say so. */
  const openSessionIds = createMemo<ReadonlySet<string>>(() => {
    const beside = visibleRightPanes().flatMap((pane) => {
      const threadId = sessionIn(pane.tabs.find((tab) => tab.id === pane.activeTabId));
      return threadId ? [threadId] : [];
    });
    return new Set([...shellLayout.secondaryOpenSessionIds(), ...beside]);
  });

  const revealProject = async (projectId: string): Promise<void> => {
    const project = workspaceSession.projects().find((item) => item.projectId === projectId);
    if (!project) return;
    const opened = await args.workspaceIpc
      ?.openExternal?.({
        worktreeRoot: project.rootPath,
        appId: 'file-explorer',
        ...(project.distro ? { distro: project.distro } : {}),
      })
      .then((result) => result.opened)
      .catch(() => false);
    if (!opened) spawnToast('error', i18n.t('chat.threads.openInExplorerFailed'));
  };
  const onRevealProject = args.workspaceIpc?.openExternal
    ? (projectId: string) => void revealProject(projectId)
    : undefined;

  return [
    {
      id: 'threads',
      label: i18n.t('shell.view.chat'),
      order: 1,
      hideHeader: true,
      icon: () => <Comment class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      component: () => (
        <ThreadSidebar
          session={chatSession}
          workspaceSession={workspaceSession}
          parallelSession={sessions.parallelSession}
          onCreateProjectThread={sessions.handleCreateProjectThread}
          creatingProjectThread={sessions.creatingProjectThread()}
          onDeleteThread={sessions.handleDeleteThread}
          hiddenThreadIds={threadDelete.hiddenThreadIds()}
          onRemoveProject={(projectId) => void sessions.handleRemoveProject(projectId)}
          onEditProject={openProjectSettings}
          onRevealProject={onRevealProject}
          onOpenBeside={openBeside}
          findPullRequests={pullRequests.find}
          projectSharing={profileSession.projectSharing}
          onShareProject={sessions.handleShareProject}
          pickDirectory={args.pickDirectory}
          onImportAgents={sessions.openImport}
          importedProjects={importSession.homes()}
          onOpenGit={() => shellLayout.layout.openSplit('git')}
          envKind={envKind()}
          onToggleEnv={() => setEnvKind((prev) => (prev === 'local' ? 'wsl' : 'local'))}
          onToggleArchive={() => openDrawer('archive')}
          onSelectSession={shellLayout.handleSidebarSessionClick}
          onSessionStarted={() => shellLayout.showMainChat()}
          onSessionPointerDown={(sessionId, event) =>
            shellLayout.workspaceDrag.startPointerDrag({ type: 'session', sessionId }, event)
          }
          secondaryOpenSessionIds={openSessionIds}
          subagents={shellLayout.sidebarSubagents}
          newSessionShortcut={sessions.shortcutLabelFor('thread.new')}
        />
      ),
    },
    {
      id: 'archive',
      label: i18n.t('chat.threads.archivedPane'),
      order: 1.5,
      hideHeader: true,
      hideFromRail: true,
      icon: () => <Archive class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      component: () => (
        <ThreadSidebar
          mode="archive"
          onEditProject={openProjectSettings}
          onRevealProject={onRevealProject}
          importedProjects={importSession.homes()}
          session={chatSession}
          onDeleteThread={sessions.handleDeleteThread}
          hiddenThreadIds={threadDelete.hiddenThreadIds()}
          workspaceSession={workspaceSession}
          parallelSession={sessions.parallelSession}
          pickDirectory={args.pickDirectory}
          findPullRequests={pullRequests.find}
          envKind={envKind()}
          onToggleEnv={() => setEnvKind((prev) => (prev === 'local' ? 'wsl' : 'local'))}
          onToggleArchive={() => openDrawer('threads')}
        />
      ),
    },
  ];
}
