/**
 * Shell drawer, main/right pane, and bottom utility tray registry builder.
 *
 * Registers every left drawer (`threads`, `archive`, `explorer`, `git`, `automation`),
 * every docked pane (`chat`, `browser`, `preview`, `terminal`, `side-chat`, `subagent-chat`,
 * `git`, `git-history`, `file-explorer`, `context-inspector`, `compaction-summary`, `new-tab`),
 * and the bottom utility tray (`terminal`) over shared primitive registries.
 *
 * @consumers `AppShell.tsx`
 */
import type { JSX } from '@solidjs/web';
import { createMemo, Loading, onCleanup, Show } from 'solid-js';
import { InspectorContent } from '../../features/inspector';
import { createDemoTerminalIpc } from '../../features/terminal/demoTerminalIpc';
import { createTerminalSessions } from '../../features/terminal/terminalSessions';
import type { WorkspaceSessionIpc } from '../../lib/engine-ipc';
import type { DirectoryPickerFn, FilePickerFn } from '../../lib/file-picker';
import type { ShellIpcInput } from '../../lib/noop-ipc';
import { insertTextAt, updateDiffComment } from '../../lib/ordered-draft';
import { MAIN_PANE_UNSUPPORTED_KINDS, parseLauncherUrl } from '../../lib/workspace-panes';
import { ChatWorkspace } from '../../pages/ChatWorkspace';
import { isModalOverlayActive, PaneLauncher } from '../../primitives';
import {
  Archive,
  Bot,
  Columns2,
  Comment,
  FolderTree,
  GitBranch,
  Globe,
  History,
  ListCollapse,
  MessageSquare,
  PanelRight,
  SquareTerminal,
  Workflow,
} from '../../primitives/icon';
import { spawnToast } from '../../primitives/shared';
import {
  createBottomPaneRegistry,
  createDrawerRegistry,
  createPaneRegistry,
} from '../../registries';
import { DraftTargetBar } from '../chat/composer/DraftTargetBar';
import { ThreadSidebar } from '../chat/ThreadSidebar';
import { CompactionSummaryDoc } from '../chat/timeline/ContextDividers';
import type { ShellLayout } from './createShellLayout';
import type { ShellSessions } from './createShellSessions';
import {
  LazyAutomationPanel,
  LazyBrowserPreviewPanel,
  LazyFileExplorerPane,
  LazyGitWorkspace,
  LazySideChatPane,
  LazySubagentSideChatPane,
  LazyTerminalHeaderActions,
  LazyTerminalKeyRow,
  LazyTerminalView,
  loadAutomationPanel,
  loadFileExplorerPane,
} from './lazyShellViews';

export interface RegisterShellPanesArgs {
  readonly ipc: ShellIpcInput;
  readonly workspaceIpc?: WorkspaceSessionIpc;
  readonly pickFile: FilePickerFn;
  readonly pickDirectory?: DirectoryPickerFn;
  readonly sessions: ShellSessions;
  readonly shellLayout: ShellLayout;
}

export function registerShellPanes(args: RegisterShellPanesArgs) {
  const { sessions, shellLayout } = args;
  const {
    i18n,
    appearanceSession,
    chatSession,
    chatProject,
    draftTarget,
    inlineShell,
    workspaceIpc,
    workspaceSession,
    importSession,
    openImport,
    parallelSession,
    composerModels,
    automationSession,
    contextSession,
    previewIpc,
    previewSession,
    terminalProfiles,
    terminalDemo,
    terminalSessions,
    terminalT,
    subagentSettings,
    profileSession,
    subagentSession,
    previewSessionForPane,
    previewHistory,
    browserControl,
    browserAnnotator,
    previewFindOpen,
    setPreviewFindOpen,
    setFocusPreviewAddress,
    confirmRevertFile,
    confirmRewind,
    checkpointTurnIds,
    activeSessionTitle,
    creatingProjectThread,
    handleCreateProjectThread,
    threadDelete,
    handleDeleteThread,
    handleRemoveProject,
    handleShareProject,
    mockPreviewController,
    activeSubagentRuns,
    handleAbortSubagent,
    handleRetrySubagent,
    sessionSubagents,
    shortcutLabelFor,
  } = sessions;

  const {
    layout,
    envKind,
    setEnvKind,
    compactionSummaryView,
    openCompactionSummary,
    visibleCompactionSummaryTarget,
    rightPaneRevealing,
    visibleRightPanes,
    secondaryOpenSessionIds,
    sideChatLifecycle,
    narrowWindow,
    splitExpanded,
    openDrawer,
    openSplitPane,
    openFileInRightSplit,
    openTerminalAndEnsureSession,
    handleReplaceNewTab,
    activeSubagentSideChatId,
    openSubagentSideChat,
    sidebarSubagents,
    openMockPreviewInRightSplit,
    showMainChat,
    handleSidebarSessionClick,
    workspaceDrag,
  } = shellLayout;

  const shellDrawerRegistry = createDrawerRegistry([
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
          parallelSession={parallelSession}
          onCreateProjectThread={handleCreateProjectThread}
          creatingProjectThread={creatingProjectThread()}
          onDeleteThread={handleDeleteThread}
          hiddenThreadIds={threadDelete.hiddenThreadIds()}
          onRemoveProject={(projectId) => void handleRemoveProject(projectId)}
          projectSharing={profileSession.projectSharing}
          onShareProject={handleShareProject}
          pickDirectory={args.pickDirectory}
          onImportAgents={openImport}
          importedProjects={importSession.homes()}
          onOpenGit={() => layout.openSplit('git')}
          envKind={envKind()}
          onToggleEnv={() => setEnvKind((prev) => (prev === 'local' ? 'wsl' : 'local'))}
          onToggleArchive={() => openDrawer('archive')}
          onSelectSession={handleSidebarSessionClick}
          onSessionStarted={() => showMainChat()}
          onSessionPointerDown={(sessionId, event) =>
            workspaceDrag.startPointerDrag({ type: 'session', sessionId }, event)
          }
          secondaryOpenSessionIds={secondaryOpenSessionIds}
          subagents={sidebarSubagents}
          newSessionShortcut={shortcutLabelFor('thread.new')}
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
          importedProjects={importSession.homes()}
          session={chatSession}
          onDeleteThread={handleDeleteThread}
          hiddenThreadIds={threadDelete.hiddenThreadIds()}
          workspaceSession={workspaceSession}
          parallelSession={parallelSession}
          pickDirectory={args.pickDirectory}
          envKind={envKind()}
          onToggleEnv={() => setEnvKind((prev) => (prev === 'local' ? 'wsl' : 'local'))}
          onToggleArchive={() => openDrawer('threads')}
        />
      ),
    },
    {
      id: 'explorer',
      label: i18n.t('git.tabs.explorer'),
      order: 2,
      icon: () => <FolderTree class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      onPreload: () => {
        void loadFileExplorerPane();
      },
      component: () => (
        <Loading fallback={<div class="flex-1 min-h-0 bg-bg-surface" />}>
          <LazyFileExplorerPane
            mode="sidebar"
            session={workspaceSession}
            onSelectFile={() => openSplitPane('file-explorer')}
            onOpenGit={() => openSplitPane('git')}
          />
        </Loading>
      ),
    },
    {
      id: 'git',
      label: i18n.t('shell.view.git'),
      order: 3,
      // Off the rail: Git lives in the right-pane launcher ("Git changes"). Kept registered so a
      // persisted `leftPanel: 'git'` layout still renders instead of "Unregistered drawer".
      hideFromRail: true,
      icon: () => <GitBranch class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      component: () => (
        <Loading fallback={<div class="flex-1 min-h-0 bg-bg-surface" />}>
          <LazyGitWorkspace
            section="changes"
            session={workspaceSession}
            confirmRevertFile={confirmRevertFile}
            onAskDiffReference={(ref, commentId) => {
              chatSession.updateCurrentDraft((prev) =>
                commentId ? updateDiffComment(prev, commentId, ref) : insertTextAt(prev, `${ref} `),
              );
            }}
            onOpenFilePreview={openFileInRightSplit}
            onOpenHistory={() => openSplitPane('git-history')}
          />
        </Loading>
      ),
    },
    {
      id: 'automation',
      label: i18n.t('shell.view.automation'),
      order: 5,
      icon: () => <Workflow class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      onPreload: () => {
        void loadAutomationPanel();
      },
      component: () => (
        <Loading fallback={<div class="flex-1 min-h-0 bg-bg-surface" />}>
          <LazyAutomationPanel session={automationSession} locale={i18n.locale()} />
        </Loading>
      ),
    },
  ]);

  // The open project draft's branch plan for the Inspector; null when it runs as the folder is now.
  const draftNote = createMemo((): string | null => {
    if (chatSession.activeThreadId() !== null) return null;
    if ((chatSession.newSessionProjectId?.() ?? null) === null) return null;
    const branch = draftTarget.branch() ?? workspaceSession.gitStatus()?.branch ?? null;
    if (draftTarget.mode() === 'worktree') {
      return branch
        ? i18n.t('chat.draftTarget.startsInWorktree', { branch })
        : i18n.t('chat.draftTarget.worktree');
    }
    const picked = draftTarget.branch();
    return picked ? i18n.t('chat.draftTarget.startsOn', { branch: picked }) : null;
  });

  const renderMainChatWorkspace = (): JSX.Element => (
    <div class="flex-1 min-w-0 min-h-0 flex overflow-hidden">
      <ChatWorkspace
        session={chatSession}
        contextSession={contextSession}
        workspaceSession={workspaceSession}
        pickFile={args.pickFile}
        sessionTitle={activeSessionTitle()}
        hideHeader
        clipboardError={sessions.clipboardError}
        recap={sessions.sessionRecap}
        inspectorOpen={
          layout.inspectorOpen() && (visibleRightPanes().length === 0 || rightPaneRevealing())
        }
        activeTurnSendMode={
          chatProject.own()?.sendMode ?? appearanceSession.state().settings.activeTurnSendMode
        }
        queuedFollowUps={chatSession.queuedItems()}
        onSendMidStream={chatSession.sendMidStream}
        onPromoteQueuedToSteer={chatSession.promoteQueued}
        onCancelQueued={chatSession.cancelQueued}
        onRewindTurn={(turnId, threadId) => chatSession.rewindTurn(turnId, undefined, threadId)}
        confirmRewind={confirmRewind}
        checkpointTurnIds={checkpointTurnIds()}
        followStreaming={appearanceSession.state().settings.followStreaming}
        collapseLongUserMessages={appearanceSession.state().settings.collapseLongUserMessages}
        stickyUserHeader={appearanceSession.state().settings.stickyUserHeader}
        promptNavigator={appearanceSession.state().settings.promptNavigator}
        inlineAssistantActions={appearanceSession.state().settings.inlineAssistantActions}
        timeFormat={appearanceSession.state().settings.timeFormat}
        onOpenGit={() => openSplitPane('git')}
        onOpenCompactionSummary={openCompactionSummary}
        activeCompactionSummary={visibleCompactionSummaryTarget()}
        onOpenFile={openFileInRightSplit}
        inlineShell={inlineShell}
        onOpenTerminal={openTerminalAndEnsureSession}
        subagents={sessionSubagents()}
        onFocusSubagent={() => openDrawer('threads')}
        subagentRuns={activeSubagentRuns()}
        subagentProfiles={subagentSettings.settings().profiles}
        activeSubagentSideChatId={activeSubagentSideChatId()}
        onOpenSubagentSideChat={openSubagentSideChat}
        onAbortSubagent={handleAbortSubagent}
        onRetrySubagent={handleRetrySubagent}
        mockPreviewBaseUrl={mockPreviewController.baseUrl()}
        mockPreviewReceiptsForTurn={(turnId) => {
          const tid = chatSession.activeThreadId();
          return tid ? mockPreviewController.receiptsForTurn(tid, turnId) : [];
        }}
        onOpenMockPreview={openMockPreviewInRightSplit}
        composerModels={composerModels}
        draftTargetBar={
          <DraftTargetBar
            session={chatSession}
            workspaceSession={workspaceSession}
            target={draftTarget}
            pickDirectory={args.pickDirectory}
            onImportAgents={openImport}
            onError={(message) => spawnToast('error', message)}
          />
        }
        draftNote={draftNote()}
      />
    </div>
  );

  /**
   * One Side chat tab: its own side thread, plus the passage it quotes when "By the way…" opened it.
   * The store is read once per mount, so a retained exit-animating pane never re-creates a store for a
   * closed tab id (a moved tab remounts under its new id and finds the transferred store).
   */
  const renderSideChatTab = (tabId: string): JSX.Element => {
    const store = sideChatLifecycle.getSideChatStore(tabId);
    return (
      <Loading fallback={<div class="flex-1 min-h-0 bg-bg-surface" />}>
        <LazySideChatPane
          store={store}
          anchor={sideChatLifecycle.sideChatAnchor(tabId)}
          session={chatSession}
          workspaceSession={workspaceSession}
          pickFile={args.pickFile}
          models={composerModels}
          selection={sideChatLifecycle.sideThreadSelection}
          onPromote={() => void sideChatLifecycle.promoteSideChatThread(tabId)}
          onClear={() => sideChatLifecycle.clearSideChatThread(tabId)}
          onRemoveQuote={() => sideChatLifecycle.removeSideChatQuote(tabId)}
        />
      </Loading>
    );
  };

  const shellPaneRegistry = createPaneRegistry([
    {
      kind: 'chat',
      get label() {
        return activeSessionTitle();
      },
      icon: () => <MessageSquare class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      allowMultiple: true,
      heavy: false,
      component: (paneProps) => (
        <Show when={paneProps.paneId === 'main'} fallback={renderSideChatTab(paneProps.tabId)}>
          {renderMainChatWorkspace()}
        </Show>
      ),
    },
    {
      kind: 'browser',
      get label() {
        return i18n.t('shell.view.browser');
      },
      icon: () => <Globe class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      allowMultiple: true,
      heavy: true,
      component: (paneProps) => {
        const paneId = () => paneProps.paneId;
        return (
          <Loading fallback={<div class="flex-1 min-h-0 bg-bg-surface" />}>
            <LazyBrowserPreviewPanel
              session={previewSession}
              locale={i18n.locale()}
              hidden={paneProps.hidden}
              coveredBySheet={isModalOverlayActive() || narrowWindow()}
              layoutSyncKey={`${layout.leftOpen()}:${layout.leftWidthPx()}:${layout.splitRatio()}:${visibleRightPanes().length}:${splitExpanded()}`}
              chrome={{
                session: previewSessionForPane(paneId()),
                history: previewHistory,
                control: browserControl,
                annotator: browserAnnotator,
                get findOpen() {
                  return previewFindOpen();
                },
                // Hosted in a PaneTabBar-backed pane: its bar (or the bar's leading slot for a lone
                // browser tab) shows the browser tabs, so the view never draws a second strip.
                hideTabStrip: true,
                hideNewTabButton: true,
                onOpenFind: () => setPreviewFindOpen(true),
                onCloseFind: () => setPreviewFindOpen(false),
                onReady: (api) => {
                  setFocusPreviewAddress(api.focusAddress);
                },
              }}
            />
          </Loading>
        );
      },
    },
    {
      kind: 'preview',
      get label() {
        return i18n.t('shell.view.browser');
      },
      icon: () => <Globe class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      allowMultiple: true,
      component: (paneProps) => {
        const paneId = () => paneProps.paneId;
        return (
          <Loading fallback={<div class="flex-1 min-h-0 bg-bg-surface" />}>
            <LazyBrowserPreviewPanel
              session={previewSession}
              locale={i18n.locale()}
              hidden={paneProps.hidden}
              coveredBySheet={isModalOverlayActive() || narrowWindow()}
              layoutSyncKey={`${layout.leftOpen()}:${layout.leftWidthPx()}:${layout.splitRatio()}:${visibleRightPanes().length}:${splitExpanded()}`}
              chrome={{
                session: previewSessionForPane(paneId()),
                history: previewHistory,
                control: browserControl,
                annotator: browserAnnotator,
                get findOpen() {
                  return previewFindOpen();
                },
                // Hosted in a PaneTabBar-backed pane: its bar (or the bar's leading slot for a lone
                // browser tab) shows the browser tabs, so the view never draws a second strip.
                hideTabStrip: true,
                hideNewTabButton: true,
                onOpenFind: () => setPreviewFindOpen(true),
                onCloseFind: () => setPreviewFindOpen(false),
                onReady: (api) => {
                  setFocusPreviewAddress(api.focusAddress);
                },
              }}
            />
          </Loading>
        );
      },
    },
    {
      kind: 'terminal',
      label: i18n.t('git.terminal.toggle'),
      icon: () => <SquareTerminal class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      allowMultiple: true,
      heavy: true,
      component: (paneProps) => {
        const sideSessions = createTerminalSessions({
          ipc: terminalDemo ? createDemoTerminalIpc() : workspaceIpc,
          available: () => terminalDemo || Boolean(args.workspaceIpc) || 'listProjects' in args.ipc,
          cwd: workspaceSession.activeWorktreePath,
          distro: () =>
            workspaceSession
              .projects()
              .find((p) => p.projectId === workspaceSession.activeProjectId())?.distro ?? undefined,
          openLink: (url) => {
            if (/^https?:\/\//i.test(url)) void previewIpc.openExternal?.(url);
          },
          onEmpty: () => paneProps.onClose(),
          storage: null,
        });
        onCleanup(() => sideSessions.dispose());
        return (
          <Loading fallback={<div class="flex-1 min-h-0 bg-bg-surface" />}>
            <LazyTerminalView
              sessions={sideSessions}
              profiles={terminalProfiles}
              t={terminalT}
              singleSession
              hideKeyRow
              hidden={paneProps.hidden}
            />
          </Loading>
        );
      },
    },
    {
      kind: 'side-chat',
      get label() {
        return i18n.t('chat.sideChat.title');
      },
      icon: () => <MessageSquare class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      allowMultiple: true,
      component: (paneProps) => renderSideChatTab(paneProps.tabId),
    },
    {
      kind: 'subagent-chat',
      get label() {
        const activeRun = subagentSession.getRun(subagentSession.activeSideChatRunId());
        if (activeRun) {
          return activeRun.profileName ?? activeRun.profileId;
        }
        return i18n.t('subagents.sideChat.heading');
      },
      icon: () => <Bot class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      allowMultiple: false,
      component: () => (
        <Loading fallback={<div class="flex-1 min-h-0 bg-bg-surface" />}>
          <LazySubagentSideChatPane
            runs={activeSubagentRuns()}
            activeRunId={subagentSession.activeSideChatRunId()}
            profiles={subagentSettings.settings().profiles}
            pendingApprovals={chatSession.pendingApprovals()}
            onSelectRun={(runId) => subagentSession.openSideChat(runId)}
            onRespondApproval={(requestId, decision) => {
              void chatSession.respondToApproval(requestId, decision);
            }}
            onAbort={handleAbortSubagent}
            onRetry={handleRetrySubagent}
          />
        </Loading>
      ),
    },
    {
      kind: 'git',
      label: i18n.t('git.tabs.changes'),
      icon: () => <GitBranch class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      allowMultiple: false,
      component: () => (
        <Loading fallback={<div class="flex-1 min-h-0 bg-bg-surface" />}>
          <LazyGitWorkspace
            section="changes"
            session={workspaceSession}
            confirmRevertFile={confirmRevertFile}
            onAskDiffReference={(ref, commentId) => {
              chatSession.updateCurrentDraft((prev) =>
                commentId ? updateDiffComment(prev, commentId, ref) : insertTextAt(prev, `${ref} `),
              );
            }}
            onOpenFilePreview={openFileInRightSplit}
            onOpenHistory={() => openSplitPane('git-history')}
          />
        </Loading>
      ),
    },
    {
      kind: 'git-history',
      label: i18n.t('git.tabs.history'),
      icon: () => <History class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      allowMultiple: false,
      component: () => (
        <Loading fallback={<div class="flex-1 min-h-0 bg-bg-surface" />}>
          <LazyGitWorkspace
            section="history"
            session={workspaceSession}
            onOpenChanges={() => openSplitPane('git')}
          />
        </Loading>
      ),
    },
    {
      kind: 'file-explorer',
      get label() {
        const rel = workspaceSession.previewFile()?.relPath;
        if (!rel) return i18n.t('git.tabs.explorer');
        const normalized = rel.replaceAll('\\', '/');
        const idx = normalized.lastIndexOf('/');
        return idx === -1 ? normalized : normalized.slice(idx + 1);
      },
      icon: () => <FolderTree class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      allowMultiple: false,
      onPreload: () => {
        void loadFileExplorerPane();
      },
      component: () => (
        <Loading fallback={<div class="flex-1 min-h-0 bg-bg-surface" />}>
          <LazyFileExplorerPane
            mode="preview"
            session={workspaceSession}
            onOpenGit={() => openSplitPane('git')}
            onOpenHistory={() => openSplitPane('git-history')}
          />
        </Loading>
      ),
    },
    {
      kind: 'context-inspector',
      label: i18n.t('chat.inspector.heading'),
      icon: () => <PanelRight class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      allowMultiple: false,
      component: () => (
        <div class="h-full overflow-y-auto scrollbar-ura p-3">
          <InspectorContent
            session={chatSession}
            workspaceSession={workspaceSession}
            onOpenGit={() => openSplitPane('git')}
            onOpenHistory={() => openSplitPane('git-history')}
            subagents={sessionSubagents()}
            onFocusSubagent={() => openDrawer('threads')}
            subagentRuns={activeSubagentRuns()}
            subagentProfiles={subagentSettings.settings().profiles}
            activeSubagentSideChatId={activeSubagentSideChatId()}
            onOpenSubagentSideChat={openSubagentSideChat}
            onAbortSubagent={handleAbortSubagent}
            onRetrySubagent={handleRetrySubagent}
          />
        </div>
      ),
    },
    {
      kind: 'compaction-summary',
      get label() {
        return i18n.t('chat.divider.compacted.docTitle');
      },
      icon: () => <ListCollapse class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      allowMultiple: false,
      component: () => (
        <CompactionSummaryDoc
          compaction={compactionSummaryView()?.compaction ?? null}
          live={compactionSummaryView()?.live ?? null}
        />
      ),
    },
    {
      kind: 'new-tab',
      label: i18n.t('shell.split.newTabChip'),
      icon: () => <Columns2 class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      allowMultiple: true,
      component: (paneProps) => {
        const isMain = () => paneProps.paneId === 'main';
        const items = () => {
          const all = [
            {
              id: 'preview',
              label: i18n.t('shell.view.browser'),
              description: i18n.t('shell.split.launcher.browserDesc'),
              keywords: ['browser', 'web', 'url', 'localhost', 'http', 'preview'],
              icon: () => <Globe class="stroke-icon w-5 h-5 shrink-0" aria-hidden="true" />,
              onSelect: () => handleReplaceNewTab(paneProps.paneId, paneProps.tabId, 'preview'),
            },
            {
              id: 'terminal',
              label: i18n.t('git.terminal.toggle'),
              description: i18n.t('shell.split.launcher.terminalDesc'),
              keywords: ['shell', 'bash', 'zsh', 'powershell', 'cmd', 'cli'],
              icon: () => (
                <SquareTerminal class="stroke-icon w-5 h-5 shrink-0" aria-hidden="true" />
              ),
              onSelect: () => handleReplaceNewTab(paneProps.paneId, paneProps.tabId, 'terminal'),
            },
            {
              id: 'side-chat',
              label: i18n.t('chat.sideChat.title'),
              description: i18n.t('shell.split.launcher.sideChatDesc'),
              keywords: ['ask', 'thread', 'assistant', 'question', 'chat'],
              icon: () => <MessageSquare class="stroke-icon w-5 h-5 shrink-0" aria-hidden="true" />,
              onSelect: () => handleReplaceNewTab(paneProps.paneId, paneProps.tabId, 'side-chat'),
            },
            {
              id: 'git',
              label: i18n.t('git.tabs.changes'),
              description: i18n.t('shell.split.launcher.gitDesc'),
              keywords: ['git', 'diff', 'stage', 'status', 'changes'],
              icon: () => <GitBranch class="stroke-icon w-5 h-5 shrink-0" aria-hidden="true" />,
              onSelect: () => handleReplaceNewTab(paneProps.paneId, paneProps.tabId, 'git'),
            },
            {
              id: 'git-history',
              label: i18n.t('git.tabs.history'),
              description: i18n.t('shell.split.launcher.gitHistoryDesc'),
              keywords: ['git', 'log', 'commits', 'blame', 'history'],
              icon: () => <History class="stroke-icon w-5 h-5 shrink-0" aria-hidden="true" />,
              onSelect: () => handleReplaceNewTab(paneProps.paneId, paneProps.tabId, 'git-history'),
            },
          ];
          return isMain()
            ? all.filter((entry) => !MAIN_PANE_UNSUPPORTED_KINDS.has(entry.id as 'preview'))
            : all;
        };
        return (
          <PaneLauncher
            title={i18n.t('shell.split.newTabTitle')}
            subtitle={i18n.t('shell.split.newTabSubtitle')}
            items={items()}
            resolveQueryAction={
              isMain()
                ? undefined
                : (query) => {
                    const url = parseLauncherUrl(query);
                    if (!url) return null;
                    return {
                      label: i18n.t('shell.view.browser'),
                      detail: url,
                      icon: () => <Globe class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
                      onSelect: () =>
                        handleReplaceNewTab(paneProps.paneId, paneProps.tabId, 'preview', url),
                    };
                  }
            }
          />
        );
      },
    },
  ]);

  const shellRightPaneRegistry = shellPaneRegistry;

  // Isolated bottom utility tray registry: only bottom tray views (currently 'terminal') may open here.
  const shellBottomPaneRegistry = createBottomPaneRegistry([
    {
      kind: 'terminal',
      label: i18n.t('git.terminal.toggle'),
      icon: () => <SquareTerminal class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      // One shared `terminalSessions` set backs the tray; its own tab strip holds extra shells.
      allowMultiple: false,
      heavy: true,
      component: (paneProps) => (
        <Loading fallback={<div class="flex-1 min-h-0 bg-bg-surface" />}>
          <LazyTerminalView
            sessions={terminalSessions}
            profiles={terminalProfiles}
            t={terminalT}
            hideKeyRow
            hidden={paneProps.hidden}
          />
        </Loading>
      ),
      headerActions: () => (
        <Loading fallback={null}>
          <LazyTerminalHeaderActions
            sessions={terminalSessions}
            profiles={terminalProfiles}
            t={terminalT}
          />
        </Loading>
      ),
      floatingAccessory: () => (
        <Loading fallback={null}>
          <LazyTerminalKeyRow
            sessions={terminalSessions}
            profiles={terminalProfiles}
            t={terminalT}
          />
        </Loading>
      ),
    },
  ]);

  return {
    shellDrawerRegistry,
    shellPaneRegistry,
    shellRightPaneRegistry,
    shellBottomPaneRegistry,
  };
}

export type ShellPaneRegistries = ReturnType<typeof registerShellPanes>;
