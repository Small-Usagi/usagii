import type { JSX } from '@solidjs/web';
import { Dynamic } from '@solidjs/web';
import {
  agentMenu,
  type ChatPlace,
  chatPermission,
  isSubagentProfileEnabled,
  type ProjectSharing,
  type SubagentRunState,
  startAgent,
  TERMINAL_PROFILE_IDS,
} from '@usagii/shared';
import {
  createEffect,
  createMemo,
  createSignal,
  Loading,
  lazy,
  onCleanup,
  Show,
  untrack,
} from 'solid-js';
import { ChatDetailContext } from './components/chat/chat-detail';
import { DraftTargetBar } from './components/chat/composer/DraftTargetBar';
import { SideChatPane } from './components/chat/SideChatPane';
import {
  readStoredMap,
  ThreadSidebar,
  type ThreadSidebarSubagents,
} from './components/chat/ThreadSidebar';
import {
  CompactionSummaryDoc,
  type CompactionSummaryTarget,
} from './components/chat/timeline/ContextDividers';
import { Button, PrimitiveI18nProvider } from './components/primitives';
import { GlobalGlassTooltip, spawnToast, TOAST_DURATION_MS } from './components/primitives/shared';
import { AppShellHotkeys } from './components/shell/AppShellHotkeys';
import { BrowserTabStrip } from './features/browser/BrowserTabStrip';
import { registerDefaultChatInlineBlocks } from './features/chat/ChatInlineBlocks';
import { bindComposerMentionProviders } from './features/composer/bind-mention-providers';
import {
  type InstructionTagSources,
  InstructionTagsContext,
} from './features/composer/instruction-tags';
import { DevServerPill } from './features/devserver/DevServerPill';
import { useDevServerStore } from './features/devserver/useDevServerStore';
import { ExplorerHeaderActions } from './features/explorer/ExplorerHeaderActions';
import { registerGenUiInlineBlocks } from './features/genui';
import {
  InspectorContent,
  type InspectorSubagentItem,
  InspectorTitlebarButton,
} from './features/inspector';
import {
  BusySwitchActions,
  busySwitchText,
  ProfileNotes,
  ProfileSwitcher,
} from './features/profiles/ProfileSwitcher';
import { SettingsScope } from './features/profiles/SettingsScope';
import { SubagentSideChatPane } from './features/subagents/SubagentSideChatPane';
import { createDemoTerminalIpc } from './features/terminal/demoTerminalIpc';
import { TerminalHeaderActions, TerminalKeyRow } from './features/terminal/TerminalChrome';
import { createTerminalSessions } from './features/terminal/terminalSessions';
import { registerJitInstallBlock } from './features/tools/JitInstallCard';
import { resolveRailUsageMeters } from './features/usage/railMeters';
import { UsageLimitRings } from './features/usage/UsageLimitRings';
import { createI18n } from './i18n/catalog';
import type { SupportedLocale } from './i18n/types';
import { connectAccountUsage } from './lib/account-usage';
import { type AhpClientPort, createAhpClient } from './lib/ahp-client';
import type { AppCloseHooks } from './lib/app-close';
import { type AppRpc, AppRpcContext, createAppRpc } from './lib/app-rpc';
import { AppSettingsContext, createAppSettings } from './lib/app-settings';
import { createAppearanceSession } from './lib/appearance-session';
import { createAutomationSession } from './lib/automation-session';
import { createBrowserAnnotator, readAnnotationTheme } from './lib/browser-annotator';
import { createBrowserControl } from './lib/browser-control';
import { defaultBrowserDevice } from './lib/browser-default-device';
import { createBrowserSettings } from './lib/browser-settings';
import { createBrowserShortcuts } from './lib/browser-shortcuts';
import { browserTabTitle } from './lib/browser-tab-title';
import { createChatProject, followChatProject } from './lib/chat-project';
import {
  type CompactionInProgress,
  createChatSession,
  type HydratedCompaction,
  type NewSessionCheckout,
} from './lib/chat-session';
import { createClipboardErrorWatcher } from './lib/clipboard-error-watcher';
import { bindCompactSlashCommand } from './lib/compact-slash-command';
import { createContextSession } from './lib/context-session';
import { bindAppCustomSlashCommands } from './lib/custom-slash-commands';
import type { DesktopSettingsPort } from './lib/desktop-settings';
import {
  type DetachedPaneIpcPort,
  type DetachedTabPayload,
  serializeTabsForDetach,
} from './lib/detached-pane';
import { createDraftTarget } from './lib/draft-target';
import type {
  DailyDriverIpc,
  EngineLinkStatus,
  ProjectSettingsIpc,
  ThreadTitleSettingsIpc,
} from './lib/engine-ipc';
import {
  AppearanceIpcError,
  type AutomationSessionIpc,
  type ChatSessionIpc,
  type ContextSessionIpc,
  type EngineIpc,
  type OptionalToolsSessionIpc,
  type ParallelSessionIpc,
  type ProviderSessionIpc,
  type QualificationSessionIpc,
  type SubagentDispatchIpc,
  type WorkspaceSessionIpc,
} from './lib/engine-ipc';
import type { DirectoryPickerFn, FilePickerFn } from './lib/file-picker';
import { closeGithubAttach, githubAttachRequest } from './lib/github-attach';
import { createHarnessInstalls } from './lib/harness-installs';
import { createHotkeySettings, type HotkeySettingsIpcPort } from './lib/hotkey-settings';
import { createImportSession, importHeading } from './lib/import-session';
import { createInlineShellSession } from './lib/inline-shell-session';
import { createMockPreviewController } from './lib/mock-preview-controller';
import { planAccessIn } from './lib/model-catalog';
import {
  resolveAutomationIpc,
  resolveBrowserStorage,
  resolveChatIpc,
  resolveContextIpc,
  resolveOptionalToolsIpc,
  resolveParallelIpc,
  resolvePreviewIpc,
  resolvePreviewTabPort,
  resolveProviderIpc,
  resolveWorkspaceIpc,
  type ShellIpcInput,
} from './lib/noop-ipc';
import { playSound } from './lib/notification-sounds';
import {
  createOrderedDraft,
  insertAnnotationAt,
  insertTextAt,
  updateDiffComment,
} from './lib/ordered-draft';
import { createParallelSession } from './lib/parallel-session';
import { createPreviewHistory } from './lib/preview-history';
import { connectKeyRelay, type PreviewIpcPort } from './lib/preview-ipc';
import { createPreviewSession } from './lib/preview-session';
import { createPreviewTabOwnership, createPreviewTabSession } from './lib/preview-tab-session';
import { createProfileSession, ProfileSessionContext } from './lib/profile-session';
import { createProjectSettings } from './lib/project-settings';
import { createProviderSession } from './lib/provider-session';
import { createSessionRecap } from './lib/session-recap';
import { bindShSlashCommand } from './lib/sh-slash-command';
import { createModelQuoteAnchor, createSideChatLifecycle } from './lib/side-chat-lifecycle';
import { bindSpawnSlashCommands } from './lib/spawn-slash-commands';
import { type SubagentPromptPort, sendSubagentPrompt } from './lib/subagent-prompt';
import { createSubagentSession, type SubagentSessionIpcPort } from './lib/subagent-session';
import { createSubagentSettings, type SubagentSettingsIpcPort } from './lib/subagent-settings';
import { resolveSubagentSideChatPlacement } from './lib/subagent-side-chat';
import { createThreadTitleSettings } from './lib/thread-title-settings';
import { resolveThreadTitle } from './lib/thread-titles';
import {
  createUndoableThreadDelete,
  type PendingThreadDeleteStore,
} from './lib/undoable-thread-delete';
import { createUsageRailSettings, type UsageRailSettingsIpcPort } from './lib/usage-rail-settings';
import { syncNativeWindowBackground } from './lib/window-background';
import {
  createLocalStorageLayoutPort,
  createWorkspaceLayout,
  isSplitPanelId,
  type LayoutStoragePort,
  type LeftPanelId,
  SPLIT_RATIO_MAX,
  SPLIT_RATIO_MIN,
  type SplitPanelId,
  TERMINAL_HEIGHT_MAX_PX,
  TERMINAL_HEIGHT_MIN_PX,
} from './lib/workspace-layout';
import {
  collectSecondaryOpenSessionIds,
  createBottomDrawerController,
  MAIN_PANE_UNSUPPORTED_KINDS,
  PANE_BOUND_KINDS,
  planWorkspaceDrop,
  reorderTabList,
  resolveReattachTargetPaneId,
  SPAWN_MENU_HIDDEN_KINDS,
} from './lib/workspace-panes';
import { createWorkspaceSession } from './lib/workspace-session';
import { AutomationPanel } from './pages/AutomationPanel';
import { ChatWorkspace } from './pages/ChatWorkspace';
import {
  AboutPage,
  AgentsPage,
  AppearancePanel,
  BrowserPage,
  CommandsPage,
  ComputerPage,
  ContextPage,
  GeneralPanel,
  HarnessesPage,
  IntegrationsPage,
  KeybindingsSettingsPanel,
  McpPage,
  NotificationsPage,
  PluginsPage,
  ProfilesPage,
  ProjectPage,
  ProvidersPage,
  preloadSettingsPages,
  SkillsPage,
  SubagentsPage,
  UpdatesPage,
  UsagePage,
} from './pages/settings/lazy-pages';
import { harnessInstalled, plansLeftOff } from './pages/settings/providers/provider-data';
import { HarnessModelsContext } from './pages/settings/shared/HarnessModelField';
import { ListSkeleton } from './pages/settings/shared/Skeletons';
import type { RepoRoles } from './pages/settings/subagents/ImportRolesPage';

const loadFileExplorerPane = () => import('./features/explorer/FileExplorerPane');
const loadTerminalView = () => import('./features/terminal/TerminalView');
const loadBrowserPreviewPanel = () => import('./pages/BrowserPreviewPanel');
const loadGitWorkspace = () => import('./pages/GitWorkspace');

const LazyFileExplorerPane = lazy(() =>
  loadFileExplorerPane().then((m) => ({ default: m.FileExplorerPane })),
);
const LazyTerminalView = lazy(() => loadTerminalView().then((m) => ({ default: m.TerminalView })));
const LazyBrowserPreviewPanel = lazy(() =>
  loadBrowserPreviewPanel().then((m) => ({ default: m.BrowserPreviewPanel })),
);
const LazyGitWorkspace = lazy(() => loadGitWorkspace().then((m) => ({ default: m.GitWorkspace })));
const LazyGithubAttach = lazy(() =>
  import('./features/github/GithubAttachWindow').then((m) => ({ default: m.GithubAttachWindow })),
);
const LazyImportDialog = lazy(() =>
  import('./features/import/ImportDialog').then((m) => ({ default: m.ImportDialog })),
);
const LazyCommandPalette = lazy(() =>
  import('./features/command-palette/CommandPalette').then((m) => ({ default: m.CommandPalette })),
);

function preloadHeavyPaneModules(): void {
  void loadFileExplorerPane();
  void loadTerminalView();
  void loadBrowserPreviewPanel();
  void loadGitWorkspace();
  // The page Settings opens on, so it is there at once; the others follow when Settings opens.
  void GeneralPanel.preload();
}

import {
  ActivityRail,
  AppLogo,
  addColumnWeight,
  BottomDrawerHost,
  ChromeIconButton,
  createWorkspaceDragController,
  GlassToastHost,
  type IndexLeaveGuardApi,
  IndexTabsHost,
  isModalOverlayActive,
  MAX_RIGHT_PANES,
  ModalHost,
  normalizeColumnWeights,
  type PaneColumnState,
  PaneContainer,
  PaneLauncher,
  type PaneTabState,
  PRIMARY_PANE_POLICY,
  type RightPaneColumnState,
  type RightPaneTabState,
  RightSplitHost,
  resizeMainColumn,
  SecondaryDrawerHost,
  ShellTitleBar,
  WindowControls,
  WorkspaceDragOverlay,
  WorkspaceShell,
} from './primitives';
import {
  AiProgramming,
  Archive,
  Bell,
  BookOpen,
  Bot,
  CloudServer,
  CollapsePane,
  Columns2,
  Comment,
  Configuration,
  ExpandPane,
  FolderTree,
  Gauge,
  GitBranch,
  GitCompare,
  Globe,
  History,
  Info,
  InstallingUpdates,
  Keyboard,
  Layers,
  LayoutGrid,
  ListCollapse,
  McpServer,
  MessageSquare,
  Monitor,
  Palette,
  PanelLeft,
  PanelRight,
  ProjectFolder,
  Puzzle,
  Robot,
  Settings,
  SquareTerminal,
  Terminal,
  User,
  Workflow,
  Zsh,
} from './primitives/icon';
import {
  initHostViewportFreeze,
  isInstantMotion,
  isViewportFrozen,
  subscribeViewportRestore,
  syncViewportFreeze,
} from './primitives/motion';
import {
  createBottomPaneRegistry,
  createDrawerRegistry,
  createModalRegistry,
  createPaneRegistry,
  createSettingsRegistry,
  inlineBlockRegistry,
  mentionProviderRegistry,
  type PaneKind,
  type RightPaneKind,
  slashCommandRegistry,
  usageMeterRegistry,
} from './registries';
import { createTerminalProfileRegistry } from './registries/terminalProfileRegistry';
import { startThemeController } from './theme/apply-theme';
import type { MediaQueryPort, ResolvedAppearance } from './theme/media-queries';

/** `/spawn:` approval polling cadence, and how long to poll before the run is first seen. */
const DISPATCH_APPROVAL_POLL_MS = 1_000;
const DISPATCH_APPROVAL_UNSEEN_WATCH_MS = 130_000;

/** Production ports come from the entrypoint; tests inject fakes. */
export interface AppShellProps {
  readonly ipc: ShellIpcInput;
  readonly chatIpc?: ChatSessionIpc;
  /** Tauri bridge for the AHP relay (desktop only). Absent: chat stays on v1. */
  readonly ahpPort?: AhpClientPort;
  readonly workspaceIpc?: WorkspaceSessionIpc;
  readonly providerIpc?: ProviderSessionIpc;
  readonly parallelIpc?: ParallelSessionIpc;
  readonly automationIpc?: AutomationSessionIpc;
  readonly qualificationIpc?: QualificationSessionIpc;
  readonly contextIpc?: ContextSessionIpc;
  readonly optionalToolsIpc?: OptionalToolsSessionIpc;
  readonly previewIpc?: PreviewIpcPort;
  readonly pickFile: FilePickerFn;
  readonly pickDirectory?: DirectoryPickerFn;
  readonly mediaPort: MediaQueryPort;
  readonly themeRoot: HTMLElement;
  readonly locale: SupportedLocale;
  /** Defaults to localStorage under `usagii.layout.v1`. */
  readonly layoutStorage?: LayoutStoragePort;
  /** Reopen the side pane at launch if it was open last time. Default false: the app starts with it closed. */
  readonly restoreSidePaneOnLaunch?: boolean;
  /** Optional Tauri v2 IPC port for detaching panes to secondary windows and ack-before-close re-attach. */
  readonly detachedPaneIpc?: DetachedPaneIpcPort;
  /** The app channel to the engine. Absent in tests that don't use it: every call then fails. */
  readonly appRpc?: AppRpc;
  /** The app-close handshake: work registered here finishes before the window closes. */
  readonly appClose?: AppCloseHooks;
  /** Startup entry and close to tray, owned by the desktop host. Absent in a browser build. */
  readonly desktopSettings?: DesktopSettingsPort;
  /** Keeps unconfirmed session deletes across launches (localStorage in the app; none in tests). */
  readonly pendingDeleteStore?: PendingThreadDeleteStore;
}

import { formatForDisplay, HotkeysProvider } from './primitives/hotkeys';
import {
  APP_HOTKEY_I18N,
  APP_HOTKEY_IDS,
  appHotkeys,
  type UsagiiHotkeyId,
} from './registries/appHotkeys';

type DrawerPanel = LeftPanelId;
type SettingsTab =
  | 'profiles'
  | 'notifications'
  | 'computer'
  | 'agents'
  | 'integrations'
  | 'mcp'
  | 'skills'
  | 'commands'
  | 'plugins'
  | 'general'
  | 'appearance'
  | 'keybindings'
  | 'browser'
  | 'project'
  | 'providers'
  | 'harnesses'
  | 'context'
  | 'subagents'
  | 'usage'
  | 'recovery'
  | 'about';

export {
  createNoopAutomationIpc,
  createNoopChatIpc,
  createNoopContextIpc,
  createNoopExtensibilityIpc,
  createNoopParallelIpc,
  createNoopPreviewIpc,
  createNoopProviderIpc,
  createNoopQualificationIpc,
  createNoopWorkspaceIpc,
} from './lib/noop-ipc';

// Rounded so float noise from `1 - x` never reaches aria-valuemin/max.
const CHAT_SHARE_MIN = Math.round((1 - SPLIT_RATIO_MAX) * 1000) / 1000;
const CHAT_SHARE_MAX = Math.round((1 - SPLIT_RATIO_MIN) * 1000) / 1000;
const SPLIT_OVERLAY_BREAKPOINT_PX = 900;

/** Owns the single theme controller, appearance, chat, workspace, providers and preview sessions for every view. */
export function AppShell(props: AppShellProps): JSX.Element {
  const i18n = createI18n(props.locale);
  const appRpc =
    untrack(() => props.appRpc) ?? createAppRpc(() => Promise.reject(new Error('no_engine')));
  const appSettings = createAppSettings(appRpc);
  const agentSettings = appSettings.setting('agents');
  const appearanceSession = createAppearanceSession(props.ipc);
  const ahpClient = props.ahpPort ? createAhpClient(props.ahpPort) : undefined;
  const authoritativeThreadBindings = new Map<
    string,
    { readonly rootPath: string; readonly distro: string | undefined }
  >();
  const rawChatIpc = resolveChatIpc(props);
  const chatIpc = {
    ...rawChatIpc,
    async setThreadWorktree(threadId: string, rootPath: string) {
      const result = await rawChatIpc.setThreadWorktree(threadId, rootPath);
      authoritativeThreadBindings.set(result.threadId, {
        rootPath: result.rootPath,
        distro: result.distro ?? undefined,
      });
      return result;
    },
  };
  const distroOf = (rootPath: string | null): string | null =>
    workspaceSession.projects().find((item) => item.rootPath === rootPath)?.distro ?? null;
  const projectRootOf = (projectId: string | null): string | null =>
    workspaceSession.projects().find((item) => item.projectId === projectId)?.rootPath ?? null;
  // The open draft's branch and Local / New worktree choice (its project lives in chatSession).
  const draftTarget = createDraftTarget();
  const chatSession = createChatSession(chatIpc, {
    ...(ahpClient ? { ahp: ahpClient } : {}),
    renderMode: () =>
      (chatProject.own()?.visualResponses ?? appearanceSession.state().settings.visualResponses)
        ? 'auto'
        : 'text-only',
    projectPermission: () => chatProject.own()?.permission ?? null,
    distro: (projectId) =>
      distroOf(projectId === undefined ? chatProject.root() : projectRootOf(projectId)),
    agents: {
      all: () => agentSettings.value().agents,
      menu: () => agentMenu(agentSettings.value(), chatProject.own()),
      start: (projectId) => {
        const root = projectId === undefined ? chatProject.root() : projectRootOf(projectId);
        const own = root ? appSettings.setting('project').value(root) : null;
        return startAgent(agentSettings.value(), own);
      },
    },
    projectModel: (projectId) => {
      const root = projectRootOf(projectId);
      return root ? appSettings.setting('project').value(root).model : null;
    },
    // A project's new-session draft runs its first turn in that project's folder, on the branch and
    // checkout picked under the composer: a new worktree (from the picked branch), or the project
    // folder checked out on the picked branch. Throwing stops the send: the first turn never runs
    // outside the draft's project or on the wrong branch, and the draft stays to retry.
    onNewSessionThreadCreated: async (threadId, projectId) => {
      // Read, not reset: if binding fails the draft stays, with the same picks, to retry.
      const target = draftTarget.snapshot();
      if (!projectId) return undefined;
      const project = workspaceSession.projects().find((p) => p.projectId === projectId);
      if (!project) throw new Error('project_removed');
      let rootPath = project.rootPath;
      let checkout: NewSessionCheckout | undefined;
      if (target.mode === 'worktree') {
        try {
          const created = await workspaceSession.createProjectWorktree(
            projectId,
            target.branch ?? undefined,
          );
          rootPath = created.worktreePath;
          checkout = { branch: created.branch, worktree: true };
        } catch (err) {
          spawnToast('error', i18n.t('chat.draftTarget.worktreeFailed'));
          throw err;
        }
      } else if (target.branch) {
        // Check out the picked branch in the project folder itself (Git refuses over local changes).
        if (
          workspaceSession.activeProjectId() !== projectId ||
          workspaceSession.activeWorktreePath() !== project.rootPath
        ) {
          await workspaceSession.selectProject(projectId, project.rootPath);
        }
        const current = workspaceSession.gitStatus()?.branch ?? null;
        if (current !== target.branch && !(await workspaceSession.checkoutBranch(target.branch))) {
          spawnToast('error', i18n.t('chat.draftTarget.checkoutFailed', { branch: target.branch }));
          throw new Error('checkout_failed');
        }
      }
      await chatIpc.setThreadWorktree(threadId, rootPath);
      // Git, explorer and terminal follow through `followChatProject` while this session is open.
      chatProject.remember(threadId, project.rootPath, rootPath);
      return checkout;
    },
  });
  /** The open chat's project and what it changes for itself. */
  const chatProject = createChatProject({
    rpc: appRpc,
    settings: appSettings,
    threadId: chatSession.activeThreadId,
    draftRoot: () => projectRootOf(chatSession.newSessionProjectId?.() ?? null),
  });
  // A branch belongs to its project and a pick to its draft: any other draft, project or open
  // session starts back on the project's current branch, in the project folder.
  createEffect(
    () => [chatSession.activeThreadId(), chatSession.newSessionProjectId?.() ?? null] as const,
    () => draftTarget.reset(),
  );
  createEffect(
    () => undefined,
    () => {
      // After the effect run: connecting writes its state at once, which an effect may not do.
      queueMicrotask(() => void ahpClient?.connect());
    },
  );
  onCleanup(() => ahpClient?.dispose());
  // Run on shell code fences: live runs from `shell:event`, finished ones from thread snapshots.
  const inlineShell = createInlineShellSession(chatIpc);
  onCleanup(() => inlineShell.dispose());
  createEffect(
    () => chatSession.activeThread()?.shellRuns,
    (runs) => {
      if (runs) inlineShell.hydrate(runs);
    },
  );
  const workspaceIpc = resolveWorkspaceIpc(props);
  const workspaceSession = createWorkspaceSession(workspaceIpc);
  followChatProject({
    chat: chatProject,
    threadId: chatSession.activeThreadId,
    workspace: workspaceSession,
  });
  const [importOpen, setImportOpen] = createSignal(false);
  const importSession = createImportSession(appRpc, (result) => {
    void workspaceSession.refreshProjects?.();
    void chatSession.refreshThreads();
    // The window shows the result itself while it is open.
    if (untrack(importOpen) || result.chats === 0) return;
    const key = result.chats === 1 ? 'import.chats.one' : 'import.chats.many';
    spawnToast('success', i18n.t('import.toast', { chats: i18n.t(key, { count: result.chats }) }));
  });
  onCleanup(() => importSession.dispose());
  /** The newest imported chat of a project, once the chat list knows it. */
  const newestImported = (folder: string | null): string | undefined => {
    const same = (path: string): string => path.replaceAll('/', '\\').toLowerCase();
    const project = workspaceSession
      .projects()
      .find((item) => folder !== null && same(item.rootPath) === same(folder));
    const homes = importSession.homes();
    return chatSession
      .threads()
      .filter((item) => project && !item.archived && homes[item.threadId] === project.projectId)
      .reduce<ReturnType<typeof chatSession.threads>[number] | undefined>(
        (newest, item) => (newest && newest.updatedAt >= item.updatedAt ? newest : item),
        undefined,
      )?.threadId;
  };
  const openImport = (): void => {
    importSession.scan();
    setImportOpen(true);
  };
  const parallelSession = createParallelSession(resolveParallelIpc(props));
  const providerSession = createProviderSession(resolveProviderIpc(props));
  // Provider hooks shared by the main composer and the side-chat model capsule.
  const composerModels = {
    registry: providerSession.models,
    providers: providerSession.providers,
    planAccess: () => planAccessIn(providerSession.planAccess(), distroOf(chatProject.root())),
    toggleRegistryFavorite: (routeId: string) => {
      void providerSession.toggleFavorite(routeId);
    },
    onAddProvider: () => openSettingsOn('providers'),
    onOpenProviders: () => openSettingsOn('providers'),
    onOpenHarnesses: () => openSettingsOn('harnesses'),
  };
  const automationSession = createAutomationSession(resolveAutomationIpc(props));
  const contextSession = createContextSession(resolveContextIpc(props));
  const optionalToolsIpc = resolveOptionalToolsIpc(props);
  createEffect(
    () => undefined,
    () => {
      const unregisterChatBlocks = registerDefaultChatInlineBlocks(inlineBlockRegistry);
      const unregisterGenUiBlocks = registerGenUiInlineBlocks(inlineBlockRegistry);
      const unregisterJitInstall = registerJitInstallBlock(inlineBlockRegistry, {
        onInstallAndContinue: async (toolId) => {
          if (!optionalToolsIpc) {
            throw new Error('Optional tools service is unavailable');
          }
          const spec = await optionalToolsIpc.installOptionalTool(toolId);
          if (spec.status !== 'ready') {
            throw new Error(spec.errorMessage ?? 'Optional tool installation failed');
          }
        },
      });
      return () => {
        unregisterChatBlocks();
        unregisterGenUiBlocks();
        unregisterJitInstall();
      };
    },
  );
  const previewIpc = resolvePreviewIpc(props);
  const previewSession = createPreviewSession({ ipc: previewIpc });
  const terminalProfiles = createTerminalProfileRegistry(
    TERMINAL_PROFILE_IDS.map((id) => ({ id, label: i18n.t(`terminal.profile.${id}`) })),
  );
  // Dev-only `?terminalDemo`: a fake shell so the terminal can be looked at in the browser build.
  const terminalDemo =
    Boolean(import.meta.env?.DEV) &&
    typeof location !== 'undefined' &&
    new URLSearchParams(location.search).has('terminalDemo');
  const terminalSessions = createTerminalSessions({
    ipc: terminalDemo ? createDemoTerminalIpc() : workspaceIpc,
    // The noop transport (browser dev build, tests) cannot spawn shells.
    available: () => terminalDemo || Boolean(props.workspaceIpc) || 'listProjects' in props.ipc,
    cwd: workspaceSession.activeWorktreePath,
    distro: () =>
      workspaceSession.projects().find((p) => p.projectId === workspaceSession.activeProjectId())
        ?.distro ?? undefined,
    openLink: (url) => {
      if (/^https?:\/\//i.test(url)) void previewIpc.openExternal?.(url);
    },
    // The last shell ended (e.g. `exit`): fold the drawer away like VS Code hides its panel.
    onEmpty: () => layout.setTerminalOpen(false),
  });
  onCleanup(() => terminalSessions.dispose());
  const terminalT = (key: `terminal.${string}`): string =>
    i18n.t(key as Parameters<typeof i18n.t>[0]);
  const browserStorage = resolveBrowserStorage();
  const browserSettings = createBrowserSettings(browserStorage, appSettings.setting('browser'));
  createEffect(
    () => appSettings.setting('browser').ready(),
    (ready) => {
      if (ready) browserSettings.moveToEngine();
    },
  );
  const subagentSettingsIpc: SubagentSettingsIpcPort | undefined =
    'getSubagentSettings' in props.ipc &&
    typeof props.ipc.getSubagentSettings === 'function' &&
    'setSubagentSettings' in props.ipc &&
    typeof props.ipc.setSubagentSettings === 'function'
      ? (props.ipc as unknown as SubagentSettingsIpcPort)
      : undefined;
  const subagentSettings = createSubagentSettings(browserStorage, subagentSettingsIpc);
  const usageRailSettingsIpc: UsageRailSettingsIpcPort | undefined =
    'getUsageRailSettings' in props.ipc &&
    typeof props.ipc.getUsageRailSettings === 'function' &&
    'setUsageRailSettings' in props.ipc &&
    typeof props.ipc.setUsageRailSettings === 'function'
      ? (props.ipc as unknown as UsageRailSettingsIpcPort)
      : undefined;
  const usageRailSettings = createUsageRailSettings(usageRailSettingsIpc);
  const hotkeySettingsIpc: HotkeySettingsIpcPort | undefined = untrack(() => {
    const ipc = props.ipc;
    return 'getHotkeySettings' in ipc &&
      typeof ipc.getHotkeySettings === 'function' &&
      'setHotkeySettings' in ipc &&
      typeof ipc.setHotkeySettings === 'function'
      ? (ipc as unknown as HotkeySettingsIpcPort)
      : undefined;
  });
  const hotkeySettings = createHotkeySettings(hotkeySettingsIpc);
  /** "Reset all settings" changed them in the engine; the window still shows the old ones. */
  const reloadSettings = (): void => {
    browserSettings.reset();
    loadSettings();
  };
  /** The engine has other values than this window: loads those that no event brings. */
  const loadSettings = (): void => {
    void appearanceSession.load();
    void contextSession.load();
    void subagentSettings.syncFromEngine();
    void usageRailSettings.syncFromEngine();
    void hotkeySettings.syncFromEngine();
    void threadTitleSettings?.load();
  };
  // An agent changed them, with the user's approval; a later save here must not bring the old values back.
  onCleanup(
    appRpc.on('settings.outside', ({ area }) => {
      if (area === 'appearance') void appearanceSession.load();
      if (area === 'subagents') void subagentSettings.syncFromEngine();
    }),
  );
  // The IPC port is fixed for the shell's lifetime: feature-detect it once.
  const projectSettingsIpc: ProjectSettingsIpc | undefined = untrack(() => {
    const ipc = props.ipc;
    return 'getProjectSettings' in ipc &&
      typeof ipc.getProjectSettings === 'function' &&
      'setProjectSettings' in ipc &&
      typeof ipc.setProjectSettings === 'function'
      ? (ipc as unknown as ProjectSettingsIpc)
      : undefined;
  });
  const threadTitleSettings = untrack(() => {
    const ipc = props.ipc;
    return 'getThreadTitleSettings' in ipc && typeof ipc.getThreadTitleSettings === 'function'
      ? createThreadTitleSettings(ipc as unknown as ThreadTitleSettingsIpc)
      : undefined;
  });
  // Clipboard error chip and "Where you left off": present only with an engine that answers them.
  const dailyDriverIpc: DailyDriverIpc | undefined = untrack(() => {
    const ipc = props.ipc;
    return 'readClipboardSafe' in ipc && typeof ipc.readClipboardSafe === 'function'
      ? (ipc as unknown as DailyDriverIpc)
      : undefined;
  });
  const clipboardError = dailyDriverIpc
    ? createClipboardErrorWatcher({
        ipc: dailyDriverIpc,
        scope: () => {
          const project = workspaceSession
            .projects()
            .find((p) => p.projectId === workspaceSession.activeProjectId());
          return {
            rootPath: workspaceSession.activeWorktreePath(),
            ...(project?.distro ? { distro: project.distro } : {}),
          };
        },
      })
    : undefined;
  onCleanup(() => clipboardError?.dispose());
  const sessionRecap = dailyDriverIpc
    ? createSessionRecap({
        ipc: dailyDriverIpc,
        activeThreadId: chatSession.activeThreadId,
        turnRunning: () =>
          chatSession.activeThread()?.turns.some((turn) => turn.status === 'open') ?? false,
      })
    : undefined;
  const profileSession = createProfileSession(appRpc);
  onCleanup(() => profileSession.dispose());
  const [startNewProfile, setStartNewProfile] = createSignal(false);
  const accountUsage = connectAccountUsage(appRpc, usageMeterRegistry, {
    i18n,
    timeFormat: () => appearanceSession.state().settings.timeFormat,
  });
  onCleanup(() => accountUsage.dispose());
  // Real sources only: the rail tracker stays hidden until an account reports its usage.
  const railUsageMeters = createMemo(() =>
    resolveRailUsageMeters(
      usageMeterRegistry.list(),
      usageRailSettings.settings(),
      usageRailSettings.hydrated(),
    ),
  );
  const subagentSessionIpc: SubagentSessionIpcPort | undefined =
    'listSubagents' in props.ipc &&
    typeof props.ipc.listSubagents === 'function' &&
    'abortSubagent' in props.ipc &&
    typeof props.ipc.abortSubagent === 'function'
      ? (props.ipc as unknown as SubagentSessionIpcPort)
      : undefined;
  const subagentSession = createSubagentSession(subagentSessionIpc);
  subagentSession.bindActiveThread(chatSession.activeThreadId);
  // User-initiated subagent work: `/spawn:<role>` dispatch + manual Sync Repo Agents.
  const subagentDispatchIpc: SubagentDispatchIpc | undefined =
    'dispatchSubagent' in props.ipc &&
    typeof props.ipc.dispatchSubagent === 'function' &&
    'scanRepoAgents' in props.ipc &&
    typeof props.ipc.scanRepoAgents === 'function' &&
    'importRepoAgents' in props.ipc &&
    typeof props.ipc.importRepoAgents === 'function'
      ? (props.ipc as unknown as SubagentDispatchIpc)
      : undefined;
  if (subagentDispatchIpc) {
    const dispatchIpc = subagentDispatchIpc;
    bindSpawnSlashCommands({
      registry: slashCommandRegistry,
      settings: subagentSettings.settings,
      hydrated: subagentSettings.hydrated,
      activeThreadId: chatSession.activeThreadId,
      dispatch: (threadId, profileId, task) =>
        dispatchIpc.dispatchSubagent(threadId, profileId, task),
      harnessLabel: (harnessId) =>
        providerSession.harnesses().find((h) => h.manifest.harnessId === harnessId)?.manifest
          .displayName ?? harnessId,
      t: (key, params) => i18n.t(key, params),
      notify: (tone, message) => {
        spawnToast(tone, message);
      },
      onStarted: (threadId, runId) => watchDispatchApprovals(threadId, runId),
    });
  }
  /** The open chat for composer lookups; a new one goes by the project picked for it. */
  const chatPlace = (): ChatPlace => {
    const threadId = chatSession.activeThreadId();
    if (threadId) return { threadId };
    const projectId = chatSession.newSessionProjectId?.();
    const project = workspaceSession.projects().find((item) => item.projectId === projectId);
    return project ? { project: project.rootPath } : {};
  };
  const openProjectRoot = (): string | undefined =>
    workspaceSession
      .projects()
      .find((item) => item.projectId === workspaceSession.activeProjectId())?.rootPath;
  const instructionTags: InstructionTagSources = {
    agents: () => subagentSettings.settings().profiles.filter(isSubagentProfileEnabled),
    hasProject: () => openProjectRoot() !== undefined,
    searchFiles: async (query, project = openProjectRoot()) =>
      (
        await appRpc.call('project.search', {
          chat: project ? { project } : chatPlace(),
          kind: 'file',
          query: query.slice(0, 256),
        })
      ).paths,
  };
  // Built-in composer trigger providers (`@` agents/targets, `$` skills, `#` sessions/projects, `!`
  // workspace context) over live session data; pills carry refs the engine expands and masks on send.
  onCleanup(
    bindComposerMentionProviders(mentionProviderRegistry, {
      agents: () => subagentSettings.settings().profiles,
      threads: () => {
        const homes = readStoredMap('usagii.threadProjects');
        const names = new Map(workspaceSession.projects().map((p) => [p.projectId, p.name]));
        return chatSession
          .threads()
          .filter((t) => !t.archived)
          .map(({ threadId, title }) => ({
            threadId,
            title,
            detail: names.get(homes[threadId] ?? ''),
          }));
      },
      projects: () => workspaceSession.projects(),
      searchProject: async (kind, query) =>
        (
          await appRpc.call('project.search', {
            chat: chatPlace(),
            kind,
            query: query.slice(0, 256),
          })
        ).paths,
      readContext: async (ref, kind, content) =>
        (
          await appRpc.call('project.context', {
            chat: chatPlace(),
            ref,
            kind,
            ...(content === undefined ? {} : { content }),
          })
        ).context,
      commits: () => workspaceSession.commits(),
      hasGitRepo: () => workspaceSession.gitStatus() !== null,
      // Active terminal's scrollback; the engine masks `!terminal` content before dispatch.
      terminalOutput: () => terminalSessions.activeScrollback(),
      skills: async () => (await appRpc.call('skills.forChat', { chat: chatPlace() })).skills,
    }),
  );
  /**
   * A `/spawn:` run's approvals (the write-role spawn gate and its child's edits) open without a
   * running turn, so no AHP gate event announces them: poll `approval.list` while the run is
   * pending/running, and for up to the engine's approval timeout before it is first seen.
   */
  function watchDispatchApprovals(threadId: string, runId: string): void {
    const startedAt = Date.now();
    const timer = setInterval(() => {
      const run = subagentSession.getRun(runId);
      const live = run ? run.status === 'pending' || run.status === 'running' : true;
      const expired = !run && Date.now() - startedAt > DISPATCH_APPROVAL_UNSEEN_WATCH_MS;
      void chatSession.refreshApprovals(threadId);
      // Self-terminating: stops once the run settles or was never seen within the timeout.
      if (!live || expired) clearInterval(timer);
    }, DISPATCH_APPROVAL_POLL_MS);
  }
  /** The roles this repo already has, for Settings > Subagents. */
  const repoRoles: RepoRoles | undefined = subagentDispatchIpc && {
    scan: (includeForeign) => {
      const threadId = chatSession.activeThreadId();
      return subagentDispatchIpc.scanRepoAgents({
        ...(threadId ? { threadId } : {}),
        includeForeign,
      });
    },
    save: async (profiles) => {
      await subagentDispatchIpc.importRepoAgents([...profiles]);
      await subagentSettings.syncFromEngine();
      spawnToast(
        'success',
        profiles.length === 1
          ? i18n.t('subagentsPage.import.doneOne')
          : i18n.t('subagentsPage.import.done', { count: profiles.length }),
      );
    },
  };
  const previewTabPort = resolvePreviewTabPort(previewIpc);
  // Both browser panes share one native tab host and one event stream; the ownership registry
  // keeps each session from adopting, resizing or re-showing the other's tabs.
  const previewTabOwnership = createPreviewTabOwnership();
  const browserDefaultDevice = () =>
    defaultBrowserDevice(
      chatProject.own()?.screenSize ?? appSettings.setting('browser').value().screenSize,
    );
  const browserHomepage = () => chatProject.own()?.homepage ?? browserSettings.homepage();
  const previewTabSession = createPreviewTabSession({
    ipc: previewTabPort,
    homepage: browserHomepage,
    defaultDevice: browserDefaultDevice,
    ownership: previewTabOwnership,
    onAfterSwitch: () => {
      if (isPanePreviewActive('secondary')) {
        void secondaryPreviewTabSession.resyncVisibility();
      }
    },
  });
  const secondaryPreviewTabSession = createPreviewTabSession({
    ipc: previewTabPort,
    homepage: browserHomepage,
    defaultDevice: browserDefaultDevice,
    isolated: true,
    ownership: previewTabOwnership,
    onAfterSwitch: () => {
      if (isPanePreviewActive('primary')) {
        void previewTabSession.resyncVisibility();
      }
    },
  });
  type PreviewTabSessionInstance = typeof previewTabSession;
  // Right pane ids alternate between 'primary' and 'secondary' (see primaryPaneKey); each id owns one
  // browser tab session for its whole life, so lookups are keyed by id, never by column position.
  const previewTabSessionsByPane: ReadonlyMap<'primary' | 'secondary', PreviewTabSessionInstance> =
    new Map([
      ['primary', previewTabSession],
      ['secondary', secondaryPreviewTabSession],
    ]);
  const previewSessionForPane = (paneId: string): PreviewTabSessionInstance => {
    const session = previewTabSessionsByPane.get(paneId as 'primary' | 'secondary');
    if (!session) {
      throw new Error(`No browser tab session for right pane "${paneId}"`);
    }
    return session;
  };
  const [browserTabsLoaded, setBrowserTabsLoaded] = createSignal(false);
  const previewHistory = createPreviewHistory({
    projectId: 'preview',
    storage: browserStorage,
  });
  const browserControl = createBrowserControl({
    getBrowserControl: chatIpc.getBrowserControl,
    browserControlAction: chatIpc.browserControlAction,
    subscribeBrowserControl: chatIpc.subscribeBrowserControl,
    subscribeEngineStatus:
      chatIpc.subscribeEngineStatus ??
      (props.ipc as Partial<EngineIpc> | undefined)?.subscribeEngineStatus,
  });
  onCleanup(browserControl.dispose);
  const browserAnnotator = createBrowserAnnotator({
    port: {
      setBrowserAnnotation: chatIpc.setBrowserAnnotation,
      subscribeBrowserAnnotations: chatIpc.subscribeBrowserAnnotations,
      subscribeEngineStatus:
        chatIpc.subscribeEngineStatus ??
        (props.ipc as Partial<EngineIpc> | undefined)?.subscribeEngineStatus,
    },
    theme: () => readAnnotationTheme(props.themeRoot),
    labels: () => ({
      comment: i18n.t('preview.annotate.comment'),
      placeholder: i18n.t('preview.annotate.placeholder'),
      add: i18n.t('preview.annotate.add'),
      undo: i18n.t('preview.annotate.undo'),
      pin: i18n.t('preview.annotate.pin'),
      cancel: i18n.t('preview.annotate.cancel'),
      area: i18n.t('preview.annotate.area'),
      palette: i18n.t('preview.annotate.palette'),
      move: i18n.t('preview.annotate.move'),
      toolElement: i18n.t('preview.annotate.toolElement'),
      toolArea: i18n.t('preview.annotate.toolArea'),
      toolDraw: i18n.t('preview.annotate.toolDraw'),
      failed: i18n.t('preview.annotate.failed'),
    }),
    draftKey: () => chatSession.currentDraftKey?.(),
    // Goes to the draft that was open when the tool was opened, or the current one if that is gone.
    onCreated: (annotation, key) => {
      if (
        key !== undefined &&
        key !== chatSession.currentDraftKey?.() &&
        chatSession.updateDraftForKey?.(key, (prev) => insertAnnotationAt(prev, annotation))
      ) {
        return;
      }
      chatSession.updateCurrentDraft((prev) =>
        insertAnnotationAt(prev, annotation, chatSession.draftCaret?.()),
      );
    },
  });
  createEffect(
    () => chatSession.lastNewSessionThread?.(),
    (created) => {
      if (created?.draftKey) browserAnnotator.followDraft(created.draftKey, created.threadId);
    },
  );
  onCleanup(browserAnnotator.dispose);
  const [previewFindOpen, setPreviewFindOpen] = createSignal(false);
  let focusPreviewAddress = (): void => undefined;
  // The controller applies the theme synchronously on start (inside this component's owner, where Solid 2.0
  // forbids writing component signals), so its first result seeds `resolved`; later results are written.
  let initialResolved: ResolvedAppearance | null = null;
  let publishResolved: ((next: ResolvedAppearance) => void) | undefined;
  const controller = startThemeController(
    props.themeRoot,
    appearanceSession.state(),
    props.mediaPort,
    (next) => {
      if (publishResolved) publishResolved(next);
      else initialResolved = next;
      syncNativeWindowBackground(props.themeRoot);
      try {
        localStorage.setItem('usagii.theme.mode.v1', next.mode);
      } catch {
        // Ignore storage unavailability in sandboxed/test hosts.
      }
    },
  );
  const [resolved, setResolved] = createSignal<ResolvedAppearance | null>(initialResolved);
  publishResolved = (next) => setResolved(next);
  const layout = createWorkspaceLayout({
    storage: props.layoutStorage ?? createLocalStorageLayoutPort(),
    restoreSplitOpen: props.restoreSidePaneOnLaunch === true,
  });
  createEffect(workspaceSession.activeProjectId, (id) => layout.setActiveWorkspace(id));
  const drawerPanel = (): DrawerPanel =>
    layout.leftPanel() === 'parallel' ? 'threads' : layout.leftPanel();
  const sidebarOpen = layout.leftOpen;
  const [resizing, setResizing] = createSignal(false);
  const [narrowWindow, setNarrowWindow] = createSignal(false);
  const [splitExpanded, setSplitExpanded] = createSignal(false);
  createEffect(
    () => !layout.splitOpen() || narrowWindow(),
    (mustCollapse) => {
      if (mustCollapse) setSplitExpanded(false);
    },
  );
  // Opening the left drawer while the split is expanded would keep the drawer slot hidden behind the
  // compact canvas: un-expand so the drawer is actually revealed.
  createEffect(layout.leftOpen, (leftOpen) => {
    if (leftOpen && untrack(splitExpanded)) setSplitExpanded(false);
  });
  createEffect(
    () => undefined,
    () => {
      const disposeHostFreeze = initHostViewportFreeze();
      const syncWidth = (): void => {
        if (isViewportFrozen()) return;
        setNarrowWindow(window.innerWidth < SPLIT_OVERLAY_BREAKPOINT_PX);
      };
      const onVisibilityChange = (): void => {
        if (!syncViewportFreeze()) syncWidth();
      };
      syncWidth();
      const offRestore = subscribeViewportRestore(syncWidth);
      window.addEventListener('resize', syncWidth);
      document.addEventListener('visibilitychange', onVisibilityChange);
      return () => {
        disposeHostFreeze();
        offRestore();
        window.removeEventListener('resize', syncWidth);
        document.removeEventListener('visibilitychange', onVisibilityChange);
      };
    },
  );
  const leftWidthPx = layout.leftWidthPx;
  const [rightPanesCollapsed, setRightPanesCollapsed] = createSignal(false);
  // Which summary the `compaction-summary` side pane shows: one cut at a turn, or the one being
  // written. A live pick follows the compaction: once it settles, the newest checkpoint shows.
  const [compactionSummaryPick, setCompactionSummaryPick] =
    createSignal<CompactionSummaryTarget | null>(null);
  const compactionSummaryView = (): {
    readonly target: CompactionSummaryTarget;
    readonly compaction: HydratedCompaction | null;
    readonly live: CompactionInProgress | null;
  } | null => {
    const pick = compactionSummaryPick();
    if (!pick) return null;
    const turns = chatSession.activeThread()?.turns ?? [];
    if (pick.kind === 'live') {
      const live = chatSession.compactionInProgress();
      if (live) return { target: pick, compaction: null, live };
      const newest = [...turns].reverse().find((turn) => turn.compaction);
      return newest?.compaction
        ? {
            target: { kind: 'turn', turnId: newest.turnId },
            compaction: newest.compaction,
            live: null,
          }
        : null;
    }
    const compaction = turns.find((turn) => turn.turnId === pick.turnId)?.compaction ?? null;
    return compaction ? { target: pick, compaction, live: null } : null;
  };
  const openCompactionSummary = (target: CompactionSummaryTarget) => {
    setCompactionSummaryPick(target);
    setRightPanesCollapsed(false);
    layout.openSplit('compaction-summary');
    // Opening onto a split that already has this pane as its root writes the same values, so the
    // split effect does not rerun; select the root tab here, as the explorer and Git openers do.
    setPrimaryActiveTabId(primaryRootTabId());
  };
  // The summary's Open beside the chat button shows as pressed only while its pane is the tab on screen.
  const visibleCompactionSummaryTarget = (): CompactionSummaryTarget | null => {
    const shown =
      layout.splitOpen() &&
      layout.splitTab() === 'compaction-summary' &&
      !rightPanesCollapsed() &&
      primaryActiveTabId() === primaryRootTabId();
    return shown ? (compactionSummaryView()?.target ?? null) : null;
  };
  // True while the right split slides over the context panel; the panel stays mounted underneath until covered.
  const [rightPaneRevealing, setRightPaneRevealing] = createSignal(false);
  const [primaryExtraTabs, setPrimaryExtraTabs] = createSignal<readonly RightPaneTabState[]>([]);
  const [primaryActiveTabId, setPrimaryActiveTabId] = createSignal<string>('primary-root');
  // Root tab id of the primary right pane: follows the promoted tab when the left pane closes so the
  // surviving pane's active view keeps its identity (no unmount/remount).
  const [primaryRootTabId, setPrimaryRootTabId] = createSignal<string>('primary-root');
  const [extraRightPane, setExtraRightPane] = createSignal<RightPaneColumnState | null>(null);
  // Pane ids follow the pane, not its position: when the first column closes while a second exists, the survivor
  // keeps its id and becomes the first column, so RightSplitHost removes (and animates out) the column that was
  // actually closed. The two ids alternate between 'primary' and 'secondary'.
  const [primaryPaneKey, setPrimaryPaneKey] = createSignal<'primary' | 'secondary'>('primary');
  const isPrimaryPane = (paneId: string): boolean => paneId === primaryPaneKey();
  const secondaryPaneKey = (): 'primary' | 'secondary' =>
    primaryPaneKey() === 'primary' ? 'secondary' : 'primary';
  createEffect(
    () => !layout.splitOpen() && !extraRightPane(),
    (allClosed) => {
      // Once the first column is gone and nothing else is open, start fresh with the canonical ids.
      if (allClosed) {
        setPrimaryPaneKey('primary');
        setPrimaryRootTabId('primary-root');
        setPrimaryActiveTabId('primary-root');
      }
    },
  );
  const [activePaneId, setActivePaneId] = createSignal<string>('main');
  const [mainTabs, setMainTabs] = createSignal<readonly PaneTabState[]>([
    { id: 'main-chat-root', kind: 'chat', closable: false, keepAlive: true },
  ]);
  const [mainActiveTabId, setMainActiveTabId] = createSignal<string>('main-chat-root');
  const mainPaneState = createMemo<PaneColumnState>(() => ({
    id: 'main',
    activeTabId: mainActiveTabId(),
    tabs: mainTabs(),
  }));

  const bottomDrawer = createBottomDrawerController({
    initialHeightPx: layout.terminalHeightPx(),
    onPersistHeight: (heightPx) => layout.setTerminalHeightPx(heightPx, true),
    terminalTitle: () => i18n.t('git.terminal.toggle'),
  });
  // Keep bottomDrawer.open in sync when layout.terminalOpen changes externally (e.g. persisted snapshot / project switch).
  createEffect(
    () => layout.terminalOpen(),
    (isOpen) => {
      queueMicrotask(() => {
        if (isOpen !== bottomDrawer.open()) {
          bottomDrawer.setOpen(isOpen);
        }
      });
    },
  );
  let nextPaneTabSeq = 0;

  const [columnWeights, setColumnWeights] = createSignal<readonly number[]>([1]);

  const rightPanes = createMemo<readonly RightPaneColumnState[]>(() => {
    const panes: RightPaneColumnState[] = [];
    if (layout.splitOpen()) {
      const storedTab = layout.splitTab();
      const rootTab: RightPaneTabState = {
        id: primaryRootTabId(),
        kind: storedTab === 'parallel' ? 'git' : storedTab,
        closable: true,
      };
      const tabs = [rootTab, ...primaryExtraTabs()];
      panes.push({
        id: primaryPaneKey(),
        activeTabId: primaryActiveTabId(),
        tabs,
        flexGrow: 1,
      });
    }
    const secondary = extraRightPane();
    if (secondary && secondary.tabs.length > 0) {
      panes.push(secondary);
    }
    return panes.slice(0, MAX_RIGHT_PANES);
  });

  const visibleRightPanes = createMemo<readonly RightPaneColumnState[]>(() =>
    rightPanesCollapsed() ? [] : rightPanes(),
  );

  /** Closes one Side chat right-pane tab (if still open), so Promote leaves no stray pane. */
  function closeSideChatTab(tabId: string): void {
    for (const pane of rightPanes()) {
      if (pane.tabs.some((candidate) => candidate.id === tabId)) {
        handleCloseRightTab(pane.id, tabId);
        return;
      }
    }
  }
  // Every Side chat tab lives on its own engine thread in this session, with an optional quoted passage.
  // Lifecycle, promotion draft preservation, tab-move store transfer, and cleanup live in side-chat-lifecycle.ts.
  const [sideThreadIds, setSideThreadIds] = createSignal<readonly string[]>([]);
  const sideChatLifecycle = createSideChatLifecycle({
    ipc: chatIpc,
    chatSession,
    closeSideChatTab,
    openSideChatTab: (existingTabId) => openSideChatTab(existingTabId),
    onThreadCreated: async (threadId) => {
      setSideThreadIds((prev) => [...prev.slice(-14), threadId]);
      const rootPath = workspaceSession.activeWorktreePath();
      if (!rootPath) return;
      await chatIpc.setThreadWorktree(threadId, rootPath);
    },
  });

  // Proportional docked 1D horizontal column count (1 Main + up to 2 Right columns = 3 columns max).
  const dockedHorizontalColumnCount = createMemo(() => {
    const rightCount = visibleRightPanes().length;
    if (rightCount === 0 || narrowWindow()) return 1;
    return Math.min(3, 1 + rightCount);
  });

  // Width available to Main Chat + the right split, excluding the open sidebar (the canvas reserves the
  // sidebar's width through its flex-basis, so weights apply to what is left).
  const splitContentWidthPx = (): number | undefined => {
    const rect = splitRowRef?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return undefined;
    const sidebarPx = sidebarOpen() ? leftWidthPx() : 0;
    return Math.max(0, rect.width - sidebarPx);
  };

  const nextColumnWeights = (
    prev: readonly number[],
    count: number,
    ratio: number,
  ): readonly number[] => {
    if (count <= 1) return [1];
    if (count === 2) return normalizeColumnWeights([1 - ratio, ratio]);
    if (prev.length === 3) return prev;
    const base = prev.length === 2 ? prev : [1 - ratio, ratio];
    return addColumnWeight(base, { stageWidthPx: splitContentWidthPx() });
  };
  // Synchronize columnWeights whenever docked horizontal column count or persisted splitRatio changes.
  createEffect(
    () => ({ count: dockedHorizontalColumnCount(), ratio: layout.splitRatio() }),
    ({ count, ratio }) => {
      setColumnWeights((prev) => nextColumnWeights(prev, count, ratio));
    },
  );
  // The stored weights catch up one update after the column count changes; render from weights that
  // already match the count so a reopening split never mounts with stale shares (its slide measures them).
  const liveColumnWeights = createMemo((): readonly number[] => {
    const weights = columnWeights();
    const count = dockedHorizontalColumnCount();
    return weights.length === count
      ? weights
      : nextColumnWeights(weights, count, layout.splitRatio());
  });

  // The splitter value is the chat share so ArrowRight/drag right move the divider right; the store keeps the split share.
  const isSideBySideSplit = (): boolean => visibleRightPanes().length > 0 && !narrowWindow();
  const isSplitExpanded = (): boolean => isSideBySideSplit() && splitExpanded();
  const toggleSplitExpand = (): void => {
    if (isSideBySideSplit()) setSplitExpanded((prev) => !prev);
  };
  // Expanded is a property of the open split: closing every pane ends it, so reopening never starts focused.
  createEffect(
    () => visibleRightPanes().length,
    (count) => {
      if (count === 0) setSplitExpanded(false);
    },
  );
  const chatShare = (): number => {
    const weights = liveColumnWeights();
    if (weights.length > 1) return weights[0] ?? 1 - layout.splitRatio();
    return 1 - layout.splitRatio();
  };
  const rightContainerFlexGrow = (): number => {
    const weights = liveColumnWeights();
    if (weights.length > 1) {
      return weights.slice(1).reduce((sum, w) => sum + w, 0);
    }
    return layout.splitRatio();
  };
  // The sidebar sits inside the canvas, so the canvas reserves its live width as flex-basis: the
  // sidebar takes its own column and Main Chat + the right split share what remains.
  const chatStyle = (): JSX.CSSProperties =>
    isSplitExpanded()
      ? {}
      : {
          'flex-basis': 'var(--ura-sidebar-reveal, 0px)',
          ...(isSideBySideSplit() ? { 'flex-grow': chatShare() } : {}),
        };
  let splitRowRef: HTMLDivElement | undefined;
  const [stageEl, setStageEl] = createSignal<HTMLDivElement | undefined>(undefined);
  // Observed (not measured during render) so the drawer's 65% cap follows window resizes.
  const [stageHeightPx, setStageHeightPx] = createSignal<number | undefined>(undefined);
  createEffect(
    () => stageEl(),
    (el) => {
      if (!el || typeof ResizeObserver === 'undefined') return;
      const syncHeight = (): void => {
        if (isViewportFrozen()) return;
        const h = el.getBoundingClientRect().height;
        if (h > 0) setStageHeightPx(h);
      };
      syncHeight();
      const observer = new ResizeObserver(syncHeight);
      observer.observe(el);
      const offRestore = subscribeViewportRestore(syncHeight);
      return () => {
        observer.disconnect();
        offRestore();
      };
    },
  );
  const mainStageHeightPx = (): number | undefined =>
    stageHeightPx() ?? (splitRowRef?.getBoundingClientRect().height || undefined);
  const chatShareAt = (clientX: number): number => {
    const rect = splitRowRef?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return chatShare();
    const sidebarPx = sidebarOpen() ? leftWidthPx() : 0;
    const contentWidth = Math.max(1, rect.width - sidebarPx);
    return (clientX - rect.left - sidebarPx) / contentWidth;
  };
  const handleToggleTerminalButton = (): void => {
    bottomDrawer.toggleTerminalButton(mainStageHeightPx());
    layout.setTerminalOpen(bottomDrawer.open());
  };
  const unbindShSlashCommand = bindShSlashCommand({
    registry: slashCommandRegistry,
    openTerminalDrawer: () => {
      if (!bottomDrawer.open()) handleToggleTerminalButton();
      const termTab = bottomDrawer.tabs().find((t) => t.kind === 'terminal');
      if (termTab) bottomDrawer.selectTab(termTab.id);
    },
    terminalSessions,
    getDefaultEnvKind: () => {
      const distro = workspaceSession
        .projects()
        .find((p) => p.projectId === workspaceSession.activeProjectId())?.distro;
      return distro ? 'wsl' : 'windows';
    },
    t: (key, params) => i18n.t(key, params),
  });
  onCleanup(unbindShSlashCommand);
  onCleanup(
    bindCompactSlashCommand({
      registry: slashCommandRegistry,
      activeThreadId: chatSession.activeThreadId,
      compact: contextSession.compactThread,
      busy: contextSession.compacting,
      t: (key) => i18n.t(key),
      notify: (tone, message) => {
        spawnToast(tone, message);
      },
    }),
  );
  onCleanup(
    bindAppCustomSlashCommands({
      registry: slashCommandRegistry,
      rpc: appRpc,
      project: chatProject.root,
      typingCommand: () => {
        const first = chatSession.currentDraft().parts[0];
        return first?.kind === 'text' && /^\s*[/\uff0f]/.test(first.text);
      },
      sendPrompt: (prompt) => {
        const replace = () => createOrderedDraft(prompt);
        const key = chatSession.currentDraftKey?.();
        if (key !== undefined && chatSession.updateDraftForKey) {
          chatSession.updateDraftForKey(key, replace);
        } else {
          chatSession.updateDraftForThread?.(chatSession.activeThreadId(), replace);
        }
        return chatSession.sendCurrentDraft();
      },
      t: (key) => i18n.t(key),
    }),
  );
  const [settingsOpen, setSettingsOpen] = createSignal(false);
  const [pendingProviderId, setPendingProviderId] = createSignal<string | null>(null);
  // Unsaved-changes guard for the Settings hub: the host hands us its check, and a pending leave shows the confirm.
  let settingsGuard: IndexLeaveGuardApi | undefined;
  const [pendingLeave, setPendingLeave] = createSignal<{
    readonly proceed: () => void;
    readonly saveAndProceed?: () => Promise<boolean>;
  } | null>(null);
  const [leaveSaving, setLeaveSaving] = createSignal(false);
  const recheckHarnesses = async (): Promise<void> => {
    await providerSession.probeHarnesses();
    await chatSession.refreshHarnesses();
  };
  // An installer or sign-in ran in the terminal, so what Settings knew may be out of date when it opens again.
  let harnessCommandRan = false;
  createEffect(settingsOpen, (open) => {
    if (open && harnessCommandRan) void recheckHarnesses();
  });
  // Installs run in the engine and may finish after Settings closed, so this lives as long as the shell.
  const harnessInstalls = createHarnessInstalls(appRpc, () => {
    void recheckHarnesses()
      // A first install switches the harness's plan on.
      .then(() => providerSession.load())
      .then(() => providerSession.refreshPlanAccess());
  });
  onCleanup(() => harnessInstalls.dispose());
  // Turned on once each, so a refused change can't repeat forever.
  const plansTurnedOn = new Set<string>();
  createEffect(
    () => plansLeftOff(providerSession),
    (plans) => {
      for (const providerId of plans) {
        if (plansTurnedOn.has(providerId)) continue;
        plansTurnedOn.add(providerId);
        void providerSession.setProviderEnabled(providerId, true);
      }
    },
  );
  // The engine asks each harness for its models in the background.
  const stopModelEvents = appRpc.on('harnesses.modelsChanged', () => {
    void providerSession.load();
    void chatSession.refreshHarnesses();
  });
  onCleanup(stopModelEvents);
  onCleanup(
    appRpc.on('harnesses.wslChanged', () => {
      void chatSession.refreshHarnesses();
      void providerSession.refreshPlanAccess();
    }),
  );
  // Windows and every WSL distro have their own harnesses, so the picked one may not exist in the other project.
  createEffect(
    () => distroOf(chatProject.root()),
    () => void chatSession.refreshHarnesses(),
    { defer: true },
  );
  createEffect(
    () => settingsOpen() && settingsTab() === 'harnesses',
    (shown) => {
      if (shown) void harnessInstalls.load();
    },
  );
  // The page on screen loads first; the others follow one by one while the app is idle.
  createEffect(settingsOpen, (open) => (open ? preloadSettingsPages() : undefined));
  /** `distro`: run it inside WSL. Otherwise it is a Windows command, also while a WSL project is open. */
  const runHarnessCommandInTerminal = (command: string, distro?: string): void => {
    const here = distroOf(chatProject.root());
    const place = distro
      ? {
          cwd: workspaceSession.projects().find((item) => item.distro === distro)?.rootPath ?? null,
          distro,
        }
      : here
        ? { cwd: null }
        : undefined;
    harnessCommandRan = true;
    leaveSettings(() => {
      setSettingsOpen(false);
      // A terminal that is already open may be waiting for input, e.g. an earlier sign-in asking for its code. The
      // command would be typed in there as the answer, so it always gets a terminal of its own.
      const others = terminalSessions.sessions().length > 0;
      if (!bottomDrawer.open()) handleToggleTerminalButton();
      void (async () => {
        if (others || place || !terminalSessions.active()) {
          if ((await terminalSessions.create(null, place)) === null) return;
          // Allow newly spawned ConPTY shell prompt to initialize before sending the login command.
          await new Promise((resolve) => setTimeout(resolve, 350));
        }
        terminalSessions.sendInput(`${command}\r`);
      })();
    });
  };
  const openProviderPage = (providerId: string): void => {
    setPendingProviderId(providerId);
    setSettingsTab('providers');
  };
  // Stable entries: ModalHost keys its stack by reference, so a fresh object would remount Settings (and drop the
  // very draft the confirm protects) whenever the confirm opens or closes.
  const [commandPaletteOpen, setCommandPaletteOpen] = createSignal(false);
  const COMMAND_PALETTE_ENTRY = {
    instanceId: 'command-palette',
    modalId: 'command-palette',
  } as const;
  const SETTINGS_MODAL_ENTRY = { instanceId: 'settings', modalId: 'settings-hub' } as const;
  const IMPORT_ENTRY = { instanceId: 'import-chats', modalId: 'import-chats' } as const;
  const GITHUB_ENTRY = { instanceId: 'github-attach', modalId: 'github-attach' } as const;
  const CONFIRM_LEAVE_ENTRY = { instanceId: 'confirm-leave', modalId: 'confirm-gate' } as const;
  // Rewind overwrites files, so every entry point (Timeline pill, Composer `/rewind`) confirms
  // through ModalHost first; ModalHost also parks native WebView2 panes under the backdrop.
  const CONFIRM_REWIND_ENTRY = { instanceId: 'confirm-rewind', modalId: 'confirm-rewind' } as const;
  // Shell watchdog restarting a crashed engine: block the UI (non-dismissible) until it is back.
  const ENGINE_RECONNECTING_ENTRY = {
    instanceId: 'engine-reconnecting',
    modalId: 'engine-reconnecting',
  } as const;
  const PROFILE_BUSY_ENTRY = { instanceId: 'profile-busy', modalId: 'profile-busy' } as const;
  const [engineLink, setEngineLink] = createSignal<EngineLinkStatus>('online');
  const engineReconnecting = () => engineLink() !== 'online';
  // The reconnect dialog blocks the UI: an open command palette closes when it appears.
  createEffect(
    () => engineReconnecting(),
    (reconnecting) => {
      if (reconnecting) setCommandPaletteOpen(false);
    },
  );
  {
    const engineIpc = props.ipc as Partial<EngineIpc>;
    let receivedLiveStatus = false;
    let statusDisposed = false;
    const unsubscribeEngineStatus = engineIpc.subscribeEngineStatus?.((status) => {
      receivedLiveStatus = true;
      setEngineLink(status);
    });
    if (engineIpc.getEngineStatus) {
      void engineIpc
        .getEngineStatus()
        .then((status) => {
          if (!statusDisposed && !receivedLiveStatus) {
            setEngineLink(status);
          }
        })
        .catch(() => undefined);
    }
    onCleanup(() => {
      statusDisposed = true;
      unsubscribeEngineStatus?.();
    });
  }
  const [pendingRewind, setPendingRewind] = createSignal<{
    readonly turnId?: string;
    readonly filePath?: string;
    readonly resolve: (confirmed: boolean) => void;
  } | null>(null);
  const confirmRevertFile = (filePath: string) =>
    new Promise<boolean>((resolve) => {
      if (pendingRewind()) settleRewindConfirm(false);
      setPendingRewind({ filePath, resolve });
    });
  const settleRewindConfirm = (confirmed: boolean): void => {
    const req = pendingRewind();
    setPendingRewind(null);
    req?.resolve(confirmed);
  };
  const PROJECT_REMOVED_KEY = 'usagii.projectRemoved';
  let projectRemovedInMemory = false;
  const removedFlagStore = (): Storage | undefined =>
    typeof window === 'undefined' ? undefined : window.localStorage;
  const projectRemovedFlag = (): boolean => {
    if (projectRemovedInMemory) return true;
    try {
      const store = removedFlagStore();
      return !store || store.getItem(PROJECT_REMOVED_KEY) === '1';
    } catch {
      return true;
    }
  };
  const markProjectRemoved = (): boolean => {
    projectRemovedInMemory = true;
    try {
      const store = removedFlagStore();
      if (!store) return false;
      store.setItem(PROJECT_REMOVED_KEY, '1');
      return true;
    } catch {
      // Storage failed; the in-memory flag keeps this session conservative.
      return false;
    }
  };
  /**
   * Resolves the checkout root and distro that rewinding `threadId` will target, or `null` when
   * the UI cannot prove which checkout the engine has bound to `threadId`. Never reads sidebar
   * `localStorage` metadata (`usagii.threadProjects` / `usagii.threadWorktrees`), which can drift
   * from `thread.worktree.set`.
   */
  const resolveRewindTargetCheckout = (
    threadId: string | null,
  ): { readonly rootPath: string; readonly distro: string | undefined } | null => {
    if (!threadId) return null;
    const confirmed = authoritativeThreadBindings.get(threadId);
    if (confirmed) return confirmed;
    // Without an engine-confirmed `thread.worktree.result` for this thread, only a single-project,
    // single-checkout workspace proves the active root is the rewind target; otherwise keep the
    // confirmation modal so a mismatch can never skip confirmation. A missing (unloaded or failed)
    // git status cannot prove the checkout is the only one, so it also keeps the modal.
    const projects = workspaceSession.projects();
    if (projects.length !== 1) return null;
    // Once a project has been removed, an older session can still be bound to its checkout while
    // one other project remains, so one project no longer proves the target. This flag only ever
    // adds the confirmation, so a stale value is safe.
    if (projectRemovedFlag()) return null;
    const status = workspaceSession.gitStatus();
    if (!status || status.worktrees.length > 1) return null;
    const activeRoot = workspaceSession.activeWorktreePath();
    if (!activeRoot || activeRoot !== projects[0]?.rootPath) return null;
    return { rootPath: activeRoot, distro: projects[0]?.distro ?? undefined };
  };
  /**
   * True only when a fresh `git status` read of the rewind target worktree confirms it is clean.
   * The cached `gitStatus()` / `diffFiles()` may be stale, and a missing, ambiguous, or failed
   * read is unknown, so all of those count as "not clean" and the confirm modal is shown.
   */
  const isWorktreeConfirmedClean = async (): Promise<boolean> => {
    const threadId = chatSession.activeThreadId();
    const target = resolveRewindTargetCheckout(threadId);
    if (!target) return false;
    try {
      const status = await workspaceIpc.getGitStatus(target.rootPath, target.distro);
      if (chatSession.activeThreadId() !== threadId) return false;
      const rechecked = resolveRewindTargetCheckout(threadId);
      if (!rechecked || rechecked.rootPath !== target.rootPath) return false;
      return status.entries.length === 0;
    } catch {
      return false;
    }
  };
  // Rewind request generation. Bumped by every new request and every thread change, so a request
  // whose worktree read was overtaken (a newer request, or switching away, even if back again)
  // resolves as cancelled instead of auto-approving or installing a stale confirm.
  let rewindGeneration = 0;
  const confirmRewind = async (turnId: string): Promise<boolean> => {
    const generation = ++rewindGeneration;
    // A newer request supersedes an unanswered confirm (which resolves as cancelled).
    if (pendingRewind()) settleRewindConfirm(false);
    // Only skip the <ModalHost /> prompt when the worktree is confirmed clean (Issue #4).
    const clean = await isWorktreeConfirmedClean();
    if (generation !== rewindGeneration) return false;
    if (clean) return true;
    return new Promise<boolean>((resolve) => {
      setPendingRewind({ turnId, resolve });
    });
  };
  // The confirm belongs to the thread it was opened from: switching threads cancels it, along
  // with any request still waiting on its worktree read.
  let initializedRewindThread = false;
  createEffect(
    () => chatSession.activeThreadId(),
    () => {
      if (!initializedRewindThread) {
        initializedRewindThread = true;
        return;
      }
      rewindGeneration += 1;
      if (pendingRewind()) settleRewindConfirm(false);
    },
  );
  // Turns with captured pre-edit files: the Timeline offers Rewind only on these. `undefined`
  // (engine without `checkpoint.list`, or a failed read) falls back to offering it on every
  // settled turn. Refreshed when the thread changes or a turn settles (captures happen in turns).
  const [checkpointTurnIds, setCheckpointTurnIds] = createSignal<ReadonlySet<string> | undefined>(
    undefined,
  );
  let checkpointRequest = 0;
  createEffect(
    () =>
      [
        chatSession.activeThreadId(),
        chatSession.activeThread()?.turns.filter((turn) => turn.status !== 'open').length ?? 0,
      ] as const,
    ([threadId]) => {
      const request = ++checkpointRequest;
      if (!threadId || !chatIpc.listCheckpoints) {
        setCheckpointTurnIds(undefined);
        return;
      }
      void chatIpc.listCheckpoints(threadId).then(
        (res) => {
          // Drop replies that a newer request (thread switch, new turn) superseded.
          if (request === checkpointRequest) setCheckpointTurnIds(new Set(res.turnIds));
        },
        () => {
          if (request === checkpointRequest) setCheckpointTurnIds(undefined);
        },
      );
    },
  );
  const leaveSettings = (proceed: () => void): void => {
    if (settingsOpen() && settingsGuard) settingsGuard.requestLeave(proceed);
    else proceed();
  };
  const openSettingsOn = (target: SettingsTab): void => {
    // Open: a guarded jump that also leaves a sub-page of the same section (e.g. Add provider from Providers / X).
    if (settingsOpen() && settingsGuard) settingsGuard.goToSection(target);
    else if (settingsOpen()) setSettingsTab(target);
    else {
      setSettingsTab(target);
      setSettingsOpen(true);
    }
  };
  const [settingsTab, setSettingsTab] = createSignal<SettingsTab>('general');
  // "Create and switch" ends where the new profile signs in.
  createEffect(
    () => profileSession.open()?.id,
    (id) => {
      if (id !== undefined && profileSession.takeOpenProviders()) openSettingsOn('providers');
    },
  );
  const [envKind, setEnvKind] = createSignal<'local' | 'wsl'>('local');

  const isPanePreviewActive = (paneId: 'primary' | 'secondary'): boolean =>
    visibleRightPanes().some((pane) => {
      if (pane.id !== paneId) return false;
      const active = pane.tabs.find((tab) => tab.id === pane.activeTabId) ?? pane.tabs[0];
      return active?.kind === 'preview';
    });

  const isActivePreviewTabVisible = (): boolean =>
    isPanePreviewActive('primary') || isPanePreviewActive('secondary');

  const shouldOpenPrimaryHomepage = createMemo(
    () => browserTabsLoaded() && isPanePreviewActive('primary'),
  );
  createEffect(shouldOpenPrimaryHomepage, (visible) => {
    if (visible && previewIpc.openTab && previewTabSession.tabs().length === 0) {
      void previewTabSession.ensureHomepageTab();
    }
  });

  const shouldOpenSecondaryHomepage = createMemo(
    () => browserTabsLoaded() && isPanePreviewActive('secondary'),
  );
  createEffect(shouldOpenSecondaryHomepage, (visible) => {
    if (visible && previewIpc.openTab && secondaryPreviewTabSession.tabs().length === 0) {
      void secondaryPreviewTabSession.ensureHomepageTab();
    }
  });

  const browserLabeledPanes = createMemo(() =>
    visibleRightPanes().map((pane) => {
      const title = browserTabTitle(
        previewSessionForPane(pane.id).activeTab(),
        i18n.t('shell.view.browser'),
      );
      return {
        ...pane,
        tabs: pane.tabs.map((tab) => (tab.kind === 'preview' ? { ...tab, title } : tab)),
      };
    }),
  );

  const toggleSidePanes = (): void => {
    if (rightPanes().length > 0) {
      setRightPanesCollapsed((prev) => !prev);
    } else {
      setRightPanesCollapsed(false);
      layout.openSplit('new-tab');
    }
  };
  const gitChangesVisible = (): boolean =>
    visibleRightPanes().some((pane) => {
      const active = pane.tabs.find((tab) => tab.id === pane.activeTabId) ?? pane.tabs[0];
      return active?.kind === 'git';
    });
  const showGitChangesPane = (): void => {
    setRightPanesCollapsed(false);
    layout.openSplit('git');
  };

  // Session setters flush synchronously, so they run in the apply phase, never in a tracked callback.
  createEffect(
    () => [isPanePreviewActive('primary'), isPanePreviewActive('secondary')] as const,
    ([primaryActive, secondaryActive]) => {
      if (!primaryActive) {
        previewTabSession.setCovered(true);
      }
      if (!secondaryActive) {
        secondaryPreviewTabSession.setCovered(true);
      }
      if (!primaryActive && !secondaryActive) {
        previewSession.setCoveredByOverlay(true);
      }
    },
  );

  createEffect(
    () => [layout.splitOpen(), layout.splitTab()] as const,
    ([open]) => {
      if (open) {
        setPrimaryActiveTabId(primaryRootTabId());
      } else {
        setPrimaryExtraTabs([]);
        setExtraRightPane(null);
        setRightPanesCollapsed(false);
      }
    },
  );

  // Chords act on the browser that is showing: the first column (in visual order) whose active tab
  // is a browser, so a lone browser in the second pane is not driven through the first pane's session.
  const shortcutPreviewSession = (): PreviewTabSessionInstance => {
    const pane = visibleRightPanes().find(
      (p) => (p.id === 'primary' || p.id === 'secondary') && isPanePreviewActive(p.id),
    );
    return pane ? previewSessionForPane(pane.id) : previewTabSession;
  };
  const browserShortcuts = createBrowserShortcuts({
    session: shortcutPreviewSession,
    actions: {
      focusAddress: () => focusPreviewAddress(),
      openFind: () => setPreviewFindOpen(true),
      closeFind: () => setPreviewFindOpen(false),
      isFindOpen: previewFindOpen,
    },
    layout: {
      toggleLeft: () => layout.toggleLeft(),
      toggleTerminal: () => handleToggleTerminalButton(),
      toggleInspector: toggleSidePanes,
      toggleSplit: () => {
        setRightPanesCollapsed(false);
        layout.toggleSplit();
      },
      toggleSplitExpand,
    },
  });

  // The open session's live title: a blank draft reads "New session"; otherwise the sidebar
  // rename, else the thread list's title (it follows the engine's auto-title after the first
  // message), else the title it was opened with.
  const activeSessionTitle = (): string => {
    const threadId = chatSession.activeThreadId();
    if (threadId === null) return i18n.t('chat.threads.new');
    const listed = chatSession.threads().find((t) => t.threadId === threadId)?.title;
    const title = resolveThreadTitle(threadId, listed || chatSession.activeThread()?.title || '');
    return title.trim() || i18n.t('shell.view.chat');
  };

  const openDrawer = (panel: DrawerPanel): void => layout.openLeftPanel(panel);

  const [creatingProjectThread, setCreatingProjectThread] = createSignal(false);
  const handleCreateProjectThread = async (
    projectId: string,
    worktree: boolean,
  ): Promise<{ threadId: string; branch?: string } | null> => {
    if (creatingProjectThread()) return null;
    const project = workspaceSession.projects().find((p) => p.projectId === projectId);
    if (!project) return null;
    setCreatingProjectThread(true);
    try {
      const checkout = worktree ? await workspaceSession.createProjectWorktree(projectId) : null;
      const rootPath = checkout?.worktreePath ?? project.rootPath;
      const threadId = await chatSession.createAndOpenThread(
        i18n.t(worktree ? 'chat.threads.newWorktree' : 'chat.threads.newTitle'),
      );
      if (!threadId) throw new Error('thread_create_failed');
      // Use the new ID even if the user selects another thread while creation is in flight.
      await chatIpc.setThreadWorktree(threadId, rootPath);
      chatProject.remember(threadId, project.rootPath, rootPath);
      return { threadId, branch: checkout?.branch };
    } catch (error) {
      const key =
        error instanceof AppearanceIpcError && error.code === 'worktree_requires_commit'
          ? 'chat.threads.worktreeRequiresCommit'
          : worktree
            ? 'chat.threads.worktreeCreateFailed'
            : 'chat.threads.projectThreadCreateFailed';
      spawnToast('error', i18n.t(key));
      return null;
    } finally {
      setCreatingProjectThread(false);
    }
  };

  // Delete session: one click, Undo in the toast (createUndoableThreadDelete documents the flow).
  const threadDelete = createUndoableThreadDelete({
    deleteThread: async (threadId, projectId) =>
      (await chatSession.deleteThread?.(threadId, projectId)) ?? false,
    // Straight to the engine, not chatSession.deleteThread: a resent delete that already landed answers
    // not_found, which must not show up as a chat error.
    resendDelete: async (threadId) => chatIpc.deleteThread?.(threadId),
    activeThreadId: () => chatSession.activeThreadId(),
    startNewSession: (projectId) => chatSession.startNewSession(projectId),
    selectThread: (threadId) => void chatSession.selectThread(threadId),
    notifyDeleted: (title, undo) =>
      spawnToast(
        'info',
        title.trim()
          ? i18n.t('chat.threads.deleted', { title: title.trim() })
          : i18n.t('chat.threads.deletedUntitled'),
        i18n.t('chat.threads.deleteUndo'),
        undo,
      ),
    notifyFailed: () => spawnToast('error', i18n.t('chat.threads.deleteFailed')),
    undoWindowMs: TOAST_DURATION_MS,
    store: props.pendingDeleteStore,
  });
  // Deletes an earlier launch left unconfirmed (a crash, a kill, a close too slow) go out now; their
  // rows stay hidden meanwhile. Deferred out of the component body, which must not write state.
  queueMicrotask(() => {
    void threadDelete.resume().then(async (resent) => {
      if (resent.length === 0) return;
      // The launch may have reopened the session that was being deleted: show its draft instead.
      const open = resent.find((entry) => entry.threadId === chatSession.activeThreadId());
      if (open) chatSession.startNewSession(open.projectId);
      await chatSession.refreshThreads();
    });
  });
  // A delete still undoable is carried out when the app closes, as the toast promised: on Tauri's
  // close handshake (the webview dies without disposing this tree) and when the shell unmounts.
  onCleanup(props.appClose?.onBeforeClose(() => threadDelete.flush()) ?? (() => {}));
  onCleanup(() => void threadDelete.flush());
  const handleDeleteThread = (threadId: string, projectId: string | null, title: string): void =>
    threadDelete.request(threadId, projectId, title);
  const handleRemoveProject = async (projectId: string): Promise<void> => {
    markProjectRemoved();
    if (!(await workspaceSession.removeProject?.(projectId))) {
      spawnToast('error', i18n.t('chat.threads.removeProjectFailed'));
      return;
    }
    // The project's new-session draft can't start a turn there any more: the Workspace draft opens
    // instead, and the person is told where their unsent message went (it stays with the project).
    if (chatSession.releaseProjectDraft?.(projectId) === 'kept') {
      spawnToast('info', i18n.t('chat.threads.projectDraftKept'));
    }
  };

  const handleShareProject = (projectId: string, share: ProjectSharing): void => {
    profileSession.shareProject(projectId, share).then(
      () => spawnToast('success', i18n.t(`chat.threads.shared.${share}`)),
      () => spawnToast('error', i18n.t('chat.threads.shareProjectFailed')),
    );
  };
  onCleanup(
    profileSession.onSessionsArrived(() => {
      void importSession.loadHomes();
      void chatSession.refreshThreads();
    }),
  );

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
          pickDirectory={props.pickDirectory}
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
          pickDirectory={props.pickDirectory}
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
            onSelectFile={() => {
              setRightPanesCollapsed(false);
              layout.openSplit('file-explorer');
            }}
            onOpenGit={() => {
              setRightPanesCollapsed(false);
              layout.openSplit('git');
            }}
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
            onOpenFilePreview={(relPath) => {
              void workspaceSession.openExplorerFile(relPath).then((ok) => {
                if (!ok) {
                  spawnToast('error', i18n.t('git.explorer.previewFailed'));
                  return;
                }
                setRightPanesCollapsed(false);
                layout.openSplit('file-explorer');
                setPrimaryActiveTabId(primaryRootTabId());
              });
            }}
            onOpenHistory={() => {
              setRightPanesCollapsed(false);
              layout.openSplit('git-history');
            }}
          />
        </Loading>
      ),
    },
    {
      id: 'automation',
      label: i18n.t('shell.view.automation'),
      order: 5,
      icon: () => <Workflow class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      component: () => <AutomationPanel session={automationSession} locale={i18n.locale()} />,
    },
  ]);

  const previewTabStripLabels = createMemo(() => ({
    tabList: i18n.t('preview.browser.tabList'),
    newTab: i18n.t('preview.browser.newTab'),
    closeTab: (title: string) => i18n.t('preview.browser.closeTab', { title }),
    loading: i18n.t('preview.browser.loading'),
    untitled: i18n.t('shell.view.browser'),
  }));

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
        pickFile={props.pickFile}
        sessionTitle={activeSessionTitle()}
        hideHeader
        clipboardError={clipboardError}
        recap={sessionRecap}
        inspectorOpen={visibleRightPanes().length === 0 || rightPaneRevealing()}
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
        onOpenGit={() => {
          setRightPanesCollapsed(false);
          layout.openSplit('git');
        }}
        onOpenCompactionSummary={openCompactionSummary}
        activeCompactionSummary={visibleCompactionSummaryTarget()}
        onOpenFile={(relPath) => {
          void workspaceSession.openExplorerFile(relPath).then((ok) => {
            if (!ok) {
              spawnToast('error', i18n.t('git.explorer.previewFailed'));
              return;
            }
            setRightPanesCollapsed(false);
            layout.openSplit('file-explorer');
            setPrimaryActiveTabId(primaryRootTabId());
          });
        }}
        inlineShell={inlineShell}
        onOpenTerminal={() => {
          if (!bottomDrawer.open()) handleToggleTerminalButton();
          if (!terminalSessions.active()) void terminalSessions.create();
        }}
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
            pickDirectory={props.pickDirectory}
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
      <SideChatPane
        store={store}
        anchor={sideChatLifecycle.sideChatAnchor(tabId)}
        session={chatSession}
        workspaceSession={workspaceSession}
        pickFile={props.pickFile}
        models={composerModels}
        selection={sideChatLifecycle.sideThreadSelection}
        onPromote={() => void sideChatLifecycle.promoteSideChatThread(tabId)}
        onClear={() => sideChatLifecycle.clearSideChatThread(tabId)}
        onRemoveQuote={() => sideChatLifecycle.removeSideChatQuote(tabId)}
      />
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
                  focusPreviewAddress = api.focusAddress;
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
                  focusPreviewAddress = api.focusAddress;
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
          available: () =>
            terminalDemo || Boolean(props.workspaceIpc) || 'listProjects' in props.ipc,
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
        <SubagentSideChatPane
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
          onStartSubagent={
            subagentDispatchIpc
              ? async (profileId, task) => {
                  const threadId = chatSession.activeThreadId();
                  if (!threadId) {
                    spawnToast('error', i18n.t('slash.spawn.noThread'));
                    return;
                  }
                  const res = await subagentDispatchIpc.dispatchSubagent(threadId, profileId, task);
                  if (res.ok && res.runId) {
                    watchDispatchApprovals(threadId, res.runId);
                    openSubagentSideChat(res.runId);
                  } else if (!res.ok) {
                    spawnToast(
                      'error',
                      res.summary ||
                        i18n.t('chat.error.generic', { code: res.errorCode ?? 'refused' }),
                    );
                  }
                }
              : undefined
          }
        />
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
            onOpenFilePreview={(relPath) => {
              void workspaceSession.openExplorerFile(relPath).then((ok) => {
                if (!ok) {
                  spawnToast('error', i18n.t('git.explorer.previewFailed'));
                  return;
                }
                setRightPanesCollapsed(false);
                layout.openSplit('file-explorer');
                setPrimaryActiveTabId(primaryRootTabId());
              });
            }}
            onOpenHistory={() => {
              setRightPanesCollapsed(false);
              layout.openSplit('git-history');
            }}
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
            onOpenChanges={() => {
              setRightPanesCollapsed(false);
              layout.openSplit('git');
            }}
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
            onOpenGit={() => {
              setRightPanesCollapsed(false);
              layout.openSplit('git');
            }}
            onOpenHistory={() => {
              setRightPanesCollapsed(false);
              layout.openSplit('git-history');
            }}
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
            onOpenGit={() => {
              setRightPanesCollapsed(false);
              layout.openSplit('git');
            }}
            onOpenHistory={() => {
              setRightPanesCollapsed(false);
              layout.openSplit('git-history');
            }}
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
      component: () => {
        const targetPaneId = () =>
          rightPanes().find((p) => p.tabs.some((t) => t.kind === 'new-tab'))?.id ??
          secondaryPaneKey();
        return (
          <PaneLauncher
            title={i18n.t('shell.split.newTabTitle')}
            subtitle={i18n.t('shell.split.newTabSubtitle')}
            items={[
              {
                id: 'preview',
                label: i18n.t('shell.split.browserTab'),
                description: i18n.t('shell.split.launcher.browserDesc'),
                icon: () => <Globe class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
                onSelect: () => handleSpawnRightTab(targetPaneId(), 'preview'),
              },
              {
                id: 'terminal',
                label: i18n.t('git.terminal.toggle'),
                description: i18n.t('shell.split.launcher.terminalDesc'),
                icon: () => (
                  <SquareTerminal class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
                ),
                onSelect: () => handleSpawnRightTab(targetPaneId(), 'terminal'),
              },
              {
                id: 'side-chat',
                label: i18n.t('chat.sideChat.title'),
                description: i18n.t('shell.split.launcher.sideChatDesc'),
                icon: () => (
                  <MessageSquare class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
                ),
                onSelect: () => handleSpawnRightTab(targetPaneId(), 'side-chat'),
              },
              {
                id: 'git',
                label: i18n.t('shell.split.launcher.gitChanges'),
                description: i18n.t('shell.split.launcher.gitDesc'),
                icon: () => <GitBranch class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
                onSelect: () => handleSpawnRightTab(targetPaneId(), 'git'),
              },
              {
                id: 'git-history',
                label: i18n.t('git.tabs.history'),
                description: i18n.t('shell.split.launcher.gitHistoryDesc'),
                icon: () => <History class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
                onSelect: () => handleSpawnRightTab(targetPaneId(), 'git-history'),
              },
            ]}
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
        <TerminalHeaderActions
          sessions={terminalSessions}
          profiles={terminalProfiles}
          t={terminalT}
        />
      ),
      floatingAccessory: () => (
        <TerminalKeyRow sessions={terminalSessions} profiles={terminalProfiles} t={terminalT} />
      ),
    },
  ]);
  // Registration order is navigation order; groups appear in first-seen order. Getters keep text locale-reactive.
  const settingsGroups = {
    app: {
      id: 'app',
      get label() {
        return i18n.t('settings.group.app');
      },
    },
    workspace: {
      id: 'workspace',
      get label() {
        return i18n.t('settings.group.workspace');
      },
    },
    ai: {
      id: 'ai',
      get label() {
        return i18n.t('settings.group.ai');
      },
    },
    extensions: {
      id: 'extensions',
      get label() {
        return i18n.t('settings.group.extensions');
      },
    },
    system: {
      id: 'system',
      get label() {
        return i18n.t('settings.group.system');
      },
    },
  } as const;
  const openInBrowser = (url: string): void => {
    if (/^https?:\/\//i.test(url)) void previewIpc.openExternal?.(url);
  };
  const settingsRegistry = createSettingsRegistry<SettingsTab>([
    {
      id: 'general',
      get label() {
        return i18n.t('shell.settings.general');
      },
      get description() {
        return i18n.t('settings.description.general');
      },
      icon: () => <Configuration class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      group: settingsGroups.app,
      component: () => (
        <GeneralPanel
          session={appearanceSession}
          desktop={props.desktopSettings}
          threadTitles={threadTitleSettings}
        />
      ),
      get entries() {
        return [
          ...(props.desktopSettings
            ? [
                {
                  id: 'general.openAtStartup',
                  label: i18n.t('general.openAtStartup.label'),
                  keywords: [i18n.t('general.desktop.heading')],
                },
                {
                  id: 'general.closeToTray',
                  label: i18n.t('general.closeToTray.label'),
                  keywords: [i18n.t('general.desktop.heading')],
                },
              ]
            : []),
          {
            id: 'general.language',
            label: i18n.t('appearance.language.label'),
            keywords: [i18n.t('appearance.localization.heading')],
          },
          { id: 'general.timeFormat', label: i18n.t('appearance.timeFormat.label') },
          {
            id: 'general.activeTurnSendMode',
            label: i18n.t('appearance.activeTurnSendMode.label'),
            keywords: [
              i18n.t('chat.composer.queueMode.steer'),
              i18n.t('chat.composer.queueMode.queue'),
            ],
          },
          {
            id: 'general.followStreaming',
            label: i18n.t('appearance.followStreaming.label'),
            keywords: [i18n.t('appearance.reading.heading')],
          },
          {
            id: 'general.collapseLongUserMessages',
            label: i18n.t('appearance.collapseLongUserMessages.label'),
          },
          {
            id: 'general.chatDetail',
            label: i18n.t('appearance.chatDetail.label'),
            keywords: [
              i18n.t('appearance.chatDetail.compact'),
              i18n.t('appearance.chatDetail.normal'),
              i18n.t('appearance.chatDetail.verbose'),
            ],
          },
          { id: 'general.showReplyModel', label: i18n.t('appearance.showReplyModel.label') },
          { id: 'general.showReplyTime', label: i18n.t('appearance.showReplyTime.label') },
          { id: 'general.showReplySpeed', label: i18n.t('appearance.showReplySpeed.label') },
          { id: 'general.stickyUserHeader', label: i18n.t('appearance.stickyUserHeader.label') },
          { id: 'general.promptNavigator', label: i18n.t('appearance.promptNavigator.label') },
          {
            id: 'general.inlineAssistantActions',
            label: i18n.t('appearance.inlineAssistantActions.label'),
          },
          { id: 'general.visualResponses', label: i18n.t('appearance.visualResponses.label') },
          ...(threadTitleSettings
            ? [
                {
                  id: 'general.autoThreadTitles',
                  label: i18n.t('appearance.autoThreadTitles.label'),
                },
              ]
            : []),
        ];
      },
    },
    {
      id: 'profiles',
      get label() {
        return i18n.t('profiles.title');
      },
      get description() {
        return i18n.t('profiles.description');
      },
      icon: () => <User class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      group: settingsGroups.app,
      component: () => (
        <ProfilesPage
          session={profileSession}
          startNew={startNewProfile()}
          onConsumedStartNew={() => setStartNewProfile(false)}
        />
      ),
      get entries() {
        return profileSession.list().map((profile) => ({
          id: `profiles.${profile.id}`,
          label: profile.name,
          keywords: ['account', i18n.t('profiles.switch')],
        }));
      },
    },
    {
      id: 'notifications',
      get label() {
        return i18n.t('notifications.title');
      },
      get description() {
        return i18n.t('notifications.description');
      },
      icon: () => <Bell class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      group: settingsGroups.app,
      component: () => <NotificationsPage />,
      get entries() {
        return [
          { id: 'notifications.when', label: i18n.t('notifications.when.label') },
          {
            id: 'notifications.system',
            label: i18n.t('notifications.system.label'),
            keywords: ['Windows', 'macOS'],
          },
          { id: 'notifications.content', label: i18n.t('notifications.content.label') },
          { id: 'notifications.test', label: i18n.t('notifications.test.label') },
          { id: 'notifications.badge', label: i18n.t('notifications.badge.label') },
          { id: 'notifications.flash', label: i18n.t('notifications.flash.label') },
          { id: 'notifications.done', label: i18n.t('notifications.done.label') },
          {
            id: 'notifications.permission',
            label: i18n.t('notifications.events.permission.label'),
          },
          {
            id: 'notifications.question',
            label: i18n.t('notifications.events.question.label'),
          },
          { id: 'notifications.problem', label: i18n.t('notifications.events.problem.label') },
          { id: 'notifications.checks', label: i18n.t('notifications.events.checks.label') },
          { id: 'notifications.limits', label: i18n.t('notifications.events.limits.label') },
          { id: 'notifications.update', label: i18n.t('notifications.events.update.label') },
          { id: 'notifications.doneSound', label: i18n.t('notifications.doneSound.label') },
          {
            id: 'notifications.waitingSound',
            label: i18n.t('notifications.waitingSound.label'),
          },
          { id: 'notifications.volume', label: i18n.t('notifications.volume.label') },
        ];
      },
    },
    {
      id: 'keybindings',
      get label() {
        return i18n.t('shell.settings.keybindings');
      },
      get description() {
        return i18n.t('settings.description.keybindings');
      },
      icon: () => <Keyboard class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      group: settingsGroups.app,
      component: () => <KeybindingsSettingsPanel store={hotkeySettings} locale={i18n.locale()} />,
      get entries() {
        return APP_HOTKEY_IDS.map((id) => ({
          id: `keybindings.${id}`,
          label: i18n.t(APP_HOTKEY_I18N[id]),
          keywords: ['shortcut', 'hotkey', 'keybinding', id],
        }));
      },
    },
    {
      id: 'appearance',
      get label() {
        return i18n.t('shell.view.appearance');
      },
      get description() {
        return i18n.t('settings.description.appearance');
      },
      icon: () => <Palette class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      group: settingsGroups.app,
      component: () => (
        <Show when={resolved()}>
          {(current) => (
            <AppearancePanel
              session={appearanceSession}
              resolved={current()}
              pickFile={props.pickFile}
            />
          )}
        </Show>
      ),
      get entries() {
        return [
          { id: 'appearance.mode', label: i18n.t('appearance.mode.label') },
          // Slot pickers and theme files live on the Browse themes sub-page; search lands on the row that opens it.
          {
            id: 'appearance.theme',
            label: i18n.t('appearance.theme.label'),
            keywords: [
              'theme',
              i18n.t('appearance.lightSlot.label'),
              i18n.t('appearance.darkSlot.label'),
              i18n.t('appearance.themeFiles'),
              i18n.t('appearance.importFile'),
              i18n.t('appearance.rescan'),
              'VS Code',
            ],
          },
          {
            id: 'appearance.interfaceFont',
            label: i18n.t('appearance.interfaceFont.label'),
            keywords: ['Allo', i18n.t('appearance.allo.roundness.label')],
          },
          {
            id: 'appearance.increasedContrast',
            label: i18n.t('appearance.increasedContrast.label'),
          },
          { id: 'appearance.codeTheme', label: i18n.t('appearance.codeTheme.label') },
          { id: 'appearance.codeFont', label: i18n.t('appearance.codeFont.label') },
          {
            id: 'appearance.interfaceFontSize',
            label: i18n.t('appearance.interfaceFontSize.label'),
          },
          { id: 'appearance.chatFontSize', label: i18n.t('appearance.chatFontSize.label') },
          {
            id: 'appearance.interfaceFontWeight',
            label: i18n.t('appearance.interfaceFontWeight.label'),
          },
          { id: 'appearance.terminalFontSize', label: i18n.t('appearance.terminalFontSize.label') },
          { id: 'appearance.spacingDensity', label: i18n.t('appearance.spacingDensity.label') },
          {
            id: 'appearance.chatWidth',
            label: i18n.t('appearance.chatWidth.label'),
            keywords: [i18n.t('appearance.layout.heading')],
          },
          { id: 'appearance.reduceMotion', label: i18n.t('appearance.reduceMotion.label') },
          { id: 'appearance.buttonRipple', label: i18n.t('appearance.buttonRipple.label') },
          { id: 'appearance.highContrast', label: i18n.t('appearance.highContrast.label') },
          {
            id: 'appearance.reduceTransparency',
            label: i18n.t('appearance.reduceTransparency.label'),
          },
        ];
      },
    },
    {
      id: 'browser',
      get label() {
        return i18n.t('shell.view.browser');
      },
      get description() {
        return i18n.t('settings.description.browser');
      },
      icon: () => <Globe class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      group: settingsGroups.workspace,
      component: () => <BrowserPage settings={browserSettings} optionalTools={optionalToolsIpc} />,
      get entries() {
        return [
          { id: 'browser.homepage', label: i18n.t('browser.settings.homepage') },
          { id: 'browser.screenSize', label: i18n.t('browserPage.screenSize.label') },
          { id: 'browser.agentControl', label: i18n.t('browserPage.agentControl.label') },
          { id: 'browser.agentPasswords', label: i18n.t('browserPage.agentPasswords.label') },
          { id: 'browser.agentResize', label: i18n.t('browserPage.agentResize.label') },
          { id: 'browser.background', label: i18n.t('browserPage.background.name') },
          { id: 'browser.playwright', label: i18n.t('browser.settings.playwrightTitle') },
          { id: 'browser.playwrightEnabled', label: i18n.t('browser.settings.playwrightEnable') },
        ];
      },
    },
    {
      id: 'computer',
      get label() {
        return i18n.t('computer.title');
      },
      get description() {
        return i18n.t('computer.description');
      },
      icon: () => <Monitor class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      group: settingsGroups.workspace,
      component: () => <ComputerPage />,
      get entries() {
        return [
          { id: 'computer.enabled', label: i18n.t('computer.on.label') },
          { id: 'computer.control', label: i18n.t('computer.control.label') },
          { id: 'computer.rest', label: i18n.t('computer.rest.label') },
          { id: 'computer.stop', label: i18n.t('computer.stop.keys.label') },
          { id: 'computer.pause', label: i18n.t('computer.pause.label') },
        ];
      },
    },
    {
      id: 'project',
      get label() {
        return i18n.t('shell.settings.project');
      },
      get description() {
        return i18n.t('projectPage.description');
      },
      icon: () => <ProjectFolder class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      group: settingsGroups.workspace,
      component: () => (
        <ProjectPage
          projects={workspaceSession.projects}
          workspace={workspaceSession}
          pickDirectory={props.pickDirectory}
          activeProjectId={workspaceSession.activeProjectId}
          appearance={() => appearanceSession.state().settings}
          newSession={() => ({
            model: chatSession.appModel?.() ?? null,
            permission: chatSession.appPermission?.() ?? 'ask',
          })}
          homepage={browserSettings.homepage}
          context={contextSession}
          providers={providerSession.providers}
          subagents={subagentSettings}
          checks={(root) => createProjectSettings(root, projectSettingsIpc)}
        />
      ),
      get entries() {
        return [
          { id: 'project.model', label: i18n.t('projectPage.model.label') },
          { id: 'project.permission', label: i18n.t('projectPage.permission.label') },
          {
            id: 'project.rules',
            label: i18n.t('projectPage.rules.label'),
            keywords: [i18n.t('projectPage.tab.rules'), 'rules'],
          },
          {
            id: 'project.env',
            label: i18n.t('projectPage.env.label'),
            keywords: ['env', 'dotenv', 'secret'],
          },
          { id: 'project.sendMode', label: i18n.t('projectPage.sendMode.label') },
          { id: 'project.visualResponses', label: i18n.t('projectPage.visualResponses.label') },
          { id: 'project.notifications', label: i18n.t('projectPage.notifications.label') },
          { id: 'project.subagents', label: i18n.t('projectPage.subagents.label') },
          { id: 'project.homepage', label: i18n.t('browserPage.homepage.label') },
          { id: 'project.screenSize', label: i18n.t('browserPage.screenSize.label') },
          { id: 'project.computer', label: i18n.t('projectPage.computer.title') },
          {
            id: 'project.autoVerify.command',
            label: i18n.t('projectPage.command.label'),
            keywords: ['tsc', 'bun test', 'lint', 'verify'],
          },
          {
            id: 'project.autoVerify',
            label: i18n.t('projectPage.checks.label'),
            keywords: ['verify', 'check', 'test'],
          },
          {
            id: 'project.autoVerify.maxRetries',
            label: i18n.t('projectPage.attempts.label'),
            keywords: ['retry', 'self-heal'],
          },
          { id: 'project.autoVerify.timeout', label: i18n.t('projectPage.timeout.label') },
          { id: 'project.reset', label: i18n.t('projectPage.reset.label') },
        ];
      },
    },
    {
      id: 'providers',
      get label() {
        return i18n.t('shell.view.providers');
      },
      get description() {
        return i18n.t('settings.description.providers');
      },
      icon: () => <CloudServer class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      group: settingsGroups.ai,
      component: () => (
        <ProvidersPage
          session={providerSession}
          chat={chatSession}
          initialProviderId={pendingProviderId() ?? undefined}
          onConsumedInitialProvider={() => setPendingProviderId(null)}
          onRunCommand={runHarnessCommandInTerminal}
          installs={harnessInstalls}
        />
      ),
      get entries() {
        return providerSession.providers().map((provider) => ({
          id: `providers.roster.${provider.providerId}`,
          label: i18n.t('settings.search.providerHit', { name: provider.displayName }),
          onPick: () => openProviderPage(provider.providerId),
        }));
      },
    },
    {
      id: 'harnesses',
      get label() {
        return i18n.t('shell.view.harnesses');
      },
      get description() {
        return i18n.t('settings.description.harnesses');
      },
      icon: () => <AiProgramming class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      group: settingsGroups.ai,
      component: () => (
        <HarnessesPage
          session={providerSession}
          chat={chatSession}
          onOpenProvider={openProviderPage}
          onRunCommand={runHarnessCommandInTerminal}
          installs={harnessInstalls}
          onAddCustomHarness={async (custom) => {
            await chatIpc.upsertCustomHarness(custom);
            await recheckHarnesses();
          }}
          onRemoveCustomHarness={async (harnessId) => {
            await chatIpc.removeCustomHarness(harnessId);
            await recheckHarnesses();
          }}
        />
      ),
      get entries() {
        return [
          {
            id: 'harnesses.picker',
            label: i18n.t('settings.search.harnessPicker'),
            keywords: [i18n.t('providers.harnessPicker.heading')],
          },
          ...providerSession.harnesses().map((entry) => ({
            id: harnessInstalled(entry)
              ? `harnesses.roster.${entry.manifest.harnessId}`
              : 'harnesses.install',
            label: i18n.t('settings.search.harnessHit', { name: entry.manifest.displayName }),
          })),
        ];
      },
    },
    {
      id: 'context',
      get label() {
        return i18n.t('shell.settings.context');
      },
      get description() {
        return i18n.t('settings.description.context');
      },
      icon: () => <Layers class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      group: settingsGroups.ai,
      component: () => (
        <ContextPage
          session={contextSession}
          locale={i18n.locale()}
          providers={() => providerSession.providers()}
        />
      ),
      get entries() {
        return [
          { id: 'context.compactBy', label: i18n.t('contextPage.compactBy.label') },
          { id: 'context.compactAt', label: i18n.t('contextPage.compactAt.percent.label') },
          { id: 'context.summaryModel', label: i18n.t('contextPage.summaryModel.label') },
          { id: 'context.switchMode', label: i18n.t('contextPage.switchMode.label') },
          { id: 'context.switchLimit', label: i18n.t('contextPage.switchLimit.label') },
          { id: 'context.savings', label: i18n.t('contextPage.savings.label') },
          { id: 'context.clear', label: i18n.t('contextPage.clear.label') },
        ];
      },
    },
    {
      id: 'agents',
      get label() {
        return i18n.t('agents.title');
      },
      get description() {
        return i18n.t('agents.description');
      },
      icon: () => <Robot class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      group: settingsGroups.ai,
      component: () => (
        <AgentsPage
          subagents={subagentSettings}
          permission={{
            value: () => chatPermission(chatSession.appPermission?.() ?? 'ask'),
            set: (permission) => chatSession.setAppPermission?.(permission),
          }}
        />
      ),
      get entries() {
        return [
          { id: 'agents.default', label: i18n.t('agents.default.label') },
          {
            id: 'agents.permission',
            label: i18n.t('agents.permission.label'),
            keywords: [i18n.t('chat.composer.permission.label')],
          },
          { id: 'agents.list', label: i18n.t('agents.new') },
        ];
      },
    },
    {
      id: 'subagents' as const,
      get label() {
        return i18n.t('shell.settings.subagents');
      },
      get description() {
        return i18n.t('settings.description.subagents');
      },
      icon: () => <Bot class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      group: settingsGroups.ai,
      component: () => <SubagentsPage store={subagentSettings} repo={repoRoles} />,
      get entries() {
        return [
          {
            id: 'subagents.enabled',
            label: i18n.t('subagents.settings.enabled.label'),
            keywords: [
              i18n.t('subagents.settings.enabled.description'),
              'subagent',
              'swarm',
              'parallel',
              'orchestration',
              'enable',
            ],
          },
          {
            id: 'subagents.maxConcurrency',
            label: i18n.t('subagents.settings.maxConcurrency.label'),
            keywords: ['concurrency', 'workers', 'swarm'],
          },
          ...subagentSettings.settings().profiles.map((profile) => ({
            id: `subagents.profile.${profile.id}`,
            label: profile.name,
            keywords: [profile.roleKind ?? profile.id, profile.harnessId, 'profile'],
          })),
        ];
      },
    },
    {
      id: 'usage' as const,
      get label() {
        return i18n.t('shell.settings.usage');
      },
      get description() {
        return i18n.t('usage.description');
      },
      icon: () => <Gauge class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      group: settingsGroups.ai,
      component: () => (
        <UsagePage
          store={usageRailSettings}
          sources={() => usageMeterRegistry.list()}
          onRefresh={accountUsage.refresh}
          tokensSaved={() => contextSession.stats().totalTokensSaved}
          locale={i18n.locale()}
          onOpenProviders={() => openSettingsOn('providers')}
          onOpenContext={() => openSettingsOn('context')}
        />
      ),
      get entries() {
        return [
          {
            id: 'usage.accounts',
            label: i18n.t('usage.accounts.title'),
            keywords: [
              i18n.t('usage.accounts.note'),
              'usage',
              'quota',
              'limit',
              'rail',
              'meter',
              'reorder',
            ],
          },
          {
            id: 'usage.cacheSavings',
            label: i18n.t('usage.savings.label'),
            keywords: [i18n.t('usage.savings.title'), 'cache', 'tokens', 'savings'],
          },
          ...usageMeterRegistry.list().map((source) => ({
            id: `usage.meter.${source.id}`,
            label: source.label,
            keywords: ['usage', source.providerId, source.sourceKind],
          })),
        ];
      },
    },
    {
      id: 'integrations',
      get label() {
        return i18n.t('integrations.title');
      },
      get description() {
        return i18n.t('integrations.description');
      },
      icon: () => <LayoutGrid class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      group: settingsGroups.extensions,
      component: () => <IntegrationsPage openLink={openInBrowser} />,
    },
    {
      id: 'mcp',
      get label() {
        return i18n.t('mcp.title');
      },
      get description() {
        return i18n.t('mcp.description');
      },
      icon: () => <McpServer class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      group: settingsGroups.extensions,
      component: () => <McpPage openLink={openInBrowser} />,
    },
    {
      id: 'skills',
      get label() {
        return i18n.t('skills.title');
      },
      get description() {
        return i18n.t('skills.description');
      },
      icon: () => <BookOpen class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      group: settingsGroups.extensions,
      component: () => <SkillsPage />,
    },
    {
      id: 'commands',
      get label() {
        return i18n.t('commands.title');
      },
      get description() {
        return i18n.t('commands.description');
      },
      icon: () => <Zsh class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      group: settingsGroups.extensions,
      component: () => <CommandsPage />,
    },
    {
      id: 'plugins',
      get label() {
        return i18n.t('plugins.title');
      },
      get description() {
        return i18n.t('plugins.description');
      },
      icon: () => <Puzzle class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      group: settingsGroups.extensions,
      component: () => <PluginsPage pickDirectory={props.pickDirectory} />,
    },
    {
      id: 'recovery',
      get label() {
        return i18n.t('updates.page.title');
      },
      get description() {
        return i18n.t('updates.page.description');
      },
      icon: () => <InstallingUpdates class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      group: settingsGroups.system,
      component: () => (
        <UpdatesPage
          pickDirectory={props.pickDirectory}
          pickFile={props.pickFile}
          locale={i18n.locale()}
          onSettingsReset={reloadSettings}
        />
      ),
      get entries() {
        return [
          { id: 'updates.check', label: i18n.t('updates.check') },
          { id: 'updates.automatic', label: i18n.t('updates.automatic.label') },
          { id: 'updates.install', label: i18n.t('updates.install.label') },
          { id: 'updates.channel', label: i18n.t('updates.channel.label') },
          { id: 'backups.create', label: i18n.t('backups.now.label') },
          { id: 'backups.every', label: i18n.t('backups.every.label') },
          { id: 'backups.keep', label: i18n.t('backups.keep.label') },
          { id: 'backups.folder', label: i18n.t('backups.folder.label') },
          { id: 'backups.file', label: i18n.t('backups.file.button') },
          { id: 'recovery.report', label: i18n.t('recovery.report.label') },
          { id: 'recovery.logs', label: i18n.t('recovery.logs.label') },
          { id: 'recovery.speed', label: i18n.t('recovery.speed.label') },
          { id: 'recovery.reset', label: i18n.t('recovery.reset.label') },
        ];
      },
    },
    {
      id: 'about',
      get label() {
        return i18n.t('about.title');
      },
      get description() {
        return i18n.t('about.description');
      },
      icon: () => <Info class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      group: settingsGroups.system,
      component: () => <AboutPage onOpenUpdates={() => openSettingsOn('recovery')} />,
      get entries() {
        return [
          { id: 'about.version', label: i18n.t('about.entry') },
          { id: 'about.report', label: i18n.t('about.report') },
          { id: 'about.source', label: i18n.t('about.source') },
          { id: 'about.license', label: i18n.t('about.license') },
        ];
      },
    },
  ]);

  const profileBusyText = () => {
    const busy = profileSession.busy();
    return (
      busy &&
      busySwitchText(
        i18n.t,
        busy,
        profileSession.open()?.name ?? '',
        (id) => chatSession.threads().find((thread) => thread.threadId === id)?.title,
      )
    );
  };
  const shellModalRegistry = createModalRegistry([
    {
      id: 'command-palette',
      title: 'Command Palette',
      size: 'palette',
      dismissible: true,
      component: (modalProps) => (
        <Loading fallback={null}>
          <LazyCommandPalette
            modalId={modalProps.modalId}
            onClose={modalProps.onClose}
            payload={{
              rightPaneCount: rightPanes().length,
              maxRightPanes: MAX_RIGHT_PANES,
              splitPanes: shellRightPaneRegistry
                .list()
                .filter((entry) => entry.kind !== 'new-tab')
                .map((entry) => ({
                  id: entry.kind,
                  label: entry.label,
                })),
              onSplitRight: (paneId) => {
                if (rightPanes().length >= MAX_RIGHT_PANES) return;
                setRightPanesCollapsed(false);
                if (rightPanes().length === 0) {
                  layout.openSplit(paneId as SplitPanelId);
                  setPrimaryExtraTabs([]);
                  setPrimaryActiveTabId(primaryRootTabId());
                  return;
                }
                nextPaneTabSeq += 1;
                const tabId = `split-tab-${nextPaneTabSeq}`;
                setExtraRightPane({
                  id: secondaryPaneKey(),
                  activeTabId: tabId,
                  tabs: [{ id: tabId, kind: paneId as RightPaneKind }],
                  flexGrow: 1,
                });
              },
              onToggleBottomTerminal: () => handleToggleTerminalButton(),
              onOpenSettings: () => setSettingsOpen(true),
              onToggleTheme: () => {
                const current = appearanceSession.state().settings;
                void appearanceSession.setSettings({
                  mode: current.mode === 'dark' ? 'light' : 'dark',
                });
              },
              onNewThread: () => {
                void chatSession.createAndOpenThread('New session');
              },
              onNewWorktreeThread: workspaceSession.activeProjectId()
                ? () => {
                    const projectId = workspaceSession.activeProjectId();
                    // Creates the checkout, then a session bound to it, and reports a failure.
                    if (projectId) void handleCreateProjectThread(projectId, true);
                  }
                : undefined,
              // Guarded: with Settings already open, a section holding unsaved edits asks first.
              onSwitchHarnessModel: () => openSettingsOn('providers'),
              // Compaction runs as the context action, never as chat text. Verify has no action
              // of its own yet, so it is not offered.
              onCompactContext: chatSession.activeThreadId()
                ? () => {
                    const threadId = chatSession.activeThreadId();
                    if (threadId) void contextSession.compactThread(threadId);
                  }
                : undefined,
              threads: chatSession
                .threads()
                .slice(0, 12)
                .map((thread) => ({
                  threadId: thread.threadId,
                  title: thread.title,
                })),
              onSelectThread: (threadId) => {
                void chatSession.selectThread(threadId);
              },
              projects: workspaceSession.projects().map((project) => ({
                projectId: project.projectId,
                name: project.name,
                rootPath: project.rootPath,
              })),
              onSelectProject: (projectId) => {
                void workspaceSession.selectProject(projectId);
              },
            }}
          />
        </Loading>
      ),
    },
    {
      id: 'settings-hub',
      get title() {
        return i18n.t('shell.view.settings');
      },
      size: 'xl',
      layout: 'split',
      dismissible: true,
      modal: false,
      component: () => (
        <HarnessModelsContext value={{ session: chatSession, models: composerModels }}>
          <InstructionTagsContext value={instructionTags}>
            <IndexTabsHost<SettingsTab>
              ariaLabel={i18n.t('shell.view.settings')}
              title={i18n.t('shell.view.settings')}
              navToggleLabel={i18n.t('settings.navToggle')}
              tabs={settingsRegistry.list().map((section) => ({
                id: section.id,
                label: section.label,
                description: section.description,
                icon: section.icon,
                group: section.group,
              }))}
              value={settingsTab()}
              pageTool={() => <SettingsScope page={settingsTab()} onSharedAgain={loadSettings} />}
              onChange={(id) => setSettingsTab(id)}
              confirmLeave={(proceed, saveAndProceed) =>
                setPendingLeave({ proceed, saveAndProceed })
              }
              leaveGuardRef={(api) => {
                settingsGuard = api;
              }}
              search={{
                get label() {
                  return i18n.t('settings.search.label');
                },
                get clearLabel() {
                  return i18n.t('settings.search.clear');
                },
                get resultsLabel() {
                  return i18n.t('settings.search.results');
                },
                get emptyLabel() {
                  return i18n.t('settings.search.empty');
                },
                query: (text) => settingsRegistry.search(text),
              }}
            >
              {/* A boundary per page, so a page still loading never holds back the navigation. */}
              <Show when={settingsTab()} keyed>
                {(tab) => (
                  <Loading fallback={<ListSkeleton count={4} />}>
                    <Dynamic component={settingsRegistry.get(tab)?.component} />
                  </Loading>
                )}
              </Show>
            </IndexTabsHost>
          </InstructionTagsContext>
        </HarnessModelsContext>
      ),
    },
    {
      id: 'confirm-gate',
      get title() {
        return pendingLeave()?.saveAndProceed
          ? i18n.t('settings.unsaved.providerTitle')
          : i18n.t('settings.unsaved.title');
      },
      get description() {
        return i18n.t('settings.unsaved.description');
      },
      size: 'sm',
      dismissible: true,
      component: (props) => (
        <div class="flex justify-end gap-2 pt-2">
          <Button
            variant="destructive"
            disabled={leaveSaving()}
            onClick={() => {
              const req = pendingLeave();
              setPendingLeave(null);
              req?.proceed();
            }}
          >
            {i18n.t('settings.unsaved.discard')}
          </Button>
          <Button variant="secondary" disabled={leaveSaving()} onClick={() => props.onClose()}>
            {pendingLeave()?.saveAndProceed
              ? i18n.t('settings.unsaved.stay')
              : i18n.t('settings.unsaved.keep')}
          </Button>
          <Show when={pendingLeave()?.saveAndProceed}>
            {(saveAndProceed) => (
              <Button
                variant="primary"
                disabled={leaveSaving()}
                onClick={() => {
                  if (leaveSaving()) return;
                  setLeaveSaving(true);
                  void saveAndProceed()()
                    .then((ok) => {
                      if (ok) setPendingLeave(null);
                      else props.onClose();
                    })
                    .finally(() => setLeaveSaving(false));
                }}
              >
                {i18n.t('settings.unsaved.saveContinue')}
              </Button>
            )}
          </Show>
        </div>
      ),
    },
    {
      id: 'github-attach',
      get title() {
        return i18n.t('github.title');
      },
      size: 'palette',
      layout: 'bare',
      dismissible: true,
      component: (modalProps) => (
        <Show when={githubAttachRequest()} keyed>
          {(request) => (
            <Loading fallback={<div class="ura-gh" />}>
              <LazyGithubAttach
                chat={request.chat ?? chatPlace()}
                first={request.first}
                onAttach={request.onAttach}
                onClose={modalProps.onClose}
                openUrl={(url) => void previewIpc.openExternal?.(url)}
              />
            </Loading>
          )}
        </Show>
      ),
    },
    {
      id: 'import-chats',
      get title() {
        return i18n.t(importHeading(importSession.state()).title);
      },
      get description() {
        return i18n.t(importHeading(importSession.state()).description);
      },
      size: 'lg',
      layout: 'flush',
      dismissible: true,
      component: (modalProps) => (
        <Loading fallback={<div class="ura-import-wait" />}>
          <LazyImportDialog
            session={importSession}
            canOpen={(folder) => newestImported(folder) !== undefined}
            onOpen={(folder) => {
              const threadId = newestImported(folder);
              modalProps.onClose();
              if (threadId) selectThreadInMain(threadId);
            }}
            onClose={modalProps.onClose}
          />
        </Loading>
      ),
    },
    {
      id: 'confirm-rewind',
      get title() {
        return i18n.t(pendingRewind()?.filePath ? 'git.file.revert' : 'chat.rewind.confirmTitle');
      },
      get description() {
        const file = pendingRewind()?.filePath;
        return file
          ? i18n.t('git.file.confirmRevert', { file })
          : i18n.t('chat.rewind.confirmBody');
      },
      size: 'sm',
      dismissible: true,
      component: (props) => (
        <div class="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={() => props.onClose()}>
            {i18n.t('chat.rewind.cancel')}
          </Button>
          <Button variant="destructive" onClick={() => settleRewindConfirm(true)}>
            {i18n.t(pendingRewind()?.filePath ? 'git.file.revert' : 'chat.rewind.confirmAction')}
          </Button>
        </div>
      ),
    },
    {
      id: 'profile-busy',
      get title() {
        return profileBusyText()?.title ?? '';
      },
      get description() {
        return profileBusyText()?.body ?? '';
      },
      size: 'md',
      dismissible: true,
      component: () => <BusySwitchActions session={profileSession} />,
    },
    {
      id: 'engine-reconnecting',
      get title() {
        return i18n.t(
          engineLink() === 'switching'
            ? 'shell.engine.switchingTitle'
            : 'shell.engine.reconnectingTitle',
        );
      },
      get description() {
        return i18n.t(
          engineLink() === 'switching'
            ? 'shell.engine.switchingBody'
            : 'shell.engine.reconnectingBody',
        );
      },
      size: 'sm',
      dismissible: false,
      component: () => null,
    },
  ]);

  const handleSelectRightTab = (paneId: string, tabId: string): void => {
    if (isPrimaryPane(paneId)) {
      setPrimaryActiveTabId(tabId);
      return;
    }
    setExtraRightPane((prev) =>
      prev && prev.id === paneId ? { ...prev, activeTabId: tabId } : prev,
    );
  };

  const cleanupPreviewIfNoPaneHasPreview = (): void => {
    let anyHasPreview = false;
    for (const paneId of ['primary', 'secondary'] as const) {
      const hasPreview = rightPanes().some(
        (p) => p.id === paneId && p.tabs.some((t) => t.kind === 'preview'),
      );
      if (hasPreview) {
        anyHasPreview = true;
      } else {
        const paneSession = previewSessionForPane(paneId);
        paneSession.setCovered(true);
        for (const tab of [...paneSession.tabs()]) {
          void paneSession.closeTab(tab.tabId);
        }
      }
    }
    if (!anyHasPreview) {
      previewSession.setCoveredByOverlay(true);
    }
  };

  const closeRightPane = (paneId: string, options?: { readonly disposeStore?: boolean }): void => {
    // A tab move closes its source pane without dropping the store it is about to transfer, and
    // `handleCloseRightTab` has already handled the closing tab itself.
    if (options?.disposeStore !== false) {
      for (const tab of rightPanes().find((pane) => pane.id === paneId)?.tabs ?? []) {
        sideChatLifecycle.disposeSideChatStore(tab.id);
      }
    }
    // Keep the split direction while the closing column animates out (a lone column looks the same in
    // either direction); the next split sets it explicitly.
    if (isPrimaryPane(paneId)) {
      const secondary = extraRightPane();
      if (secondary && secondary.tabs.length > 0) {
        const [promoted, ...rest] = secondary.tabs;
        // The survivor keeps its own id so its slot stays put and the closed column is the one removed.
        setPrimaryPaneKey(secondary.id === 'secondary' ? 'secondary' : 'primary');
        setExtraRightPane(null);
        setPrimaryExtraTabs(rest);
        if (promoted) {
          setPrimaryActiveTabId(secondary.activeTabId || promoted.id);
          setPrimaryRootTabId(promoted.id);
          layout.openSplit(promoted.kind as SplitPanelId);
        }
      } else {
        setPrimaryExtraTabs([]);
        setPrimaryActiveTabId('primary-root');
        setPrimaryRootTabId('primary-root');
        layout.closeSplit();
      }

      cleanupPreviewIfNoPaneHasPreview();
      return;
    }
    setExtraRightPane(null);
    cleanupPreviewIfNoPaneHasPreview();
  };

  const handleCloseRightTab = (
    paneId: string,
    tabId: string,
    options?: { readonly disposeStore?: boolean },
  ): void => {
    const closingPane = rightPanes().find((p) => p.id === paneId);
    const closingTab = closingPane?.tabs.find((t) => t.id === tabId);
    if (closingTab?.kind === 'preview') {
      const tid = chatSession.activeThreadId() ?? 'default';
      for (const target of devServerStore.activeTargets()) {
        if (target.kind === 'web' && target.detectedPort !== undefined) {
          devServerStore.recordPreviewDismissed(tid, target.detectedPort);
        }
      }
    }
    if (options?.disposeStore !== false) {
      sideChatLifecycle.disposeSideChatStore(tabId);
    }
    if (isPrimaryPane(paneId)) {
      if (tabId === primaryRootTabId()) {
        const extras = primaryExtraTabs();
        if (extras.length > 0) {
          const [nextRoot, ...rest] = extras;
          setPrimaryExtraTabs(rest);
          if (nextRoot) {
            setPrimaryRootTabId(nextRoot.id);
            setPrimaryActiveTabId(nextRoot.id);
            layout.openSplit(nextRoot.kind as SplitPanelId);
          }
          cleanupPreviewIfNoPaneHasPreview();
        } else {
          closeRightPane(primaryPaneKey(), options);
        }
        return;
      }
      const nextExtras = primaryExtraTabs().filter((t) => t.id !== tabId);
      setPrimaryExtraTabs(nextExtras);
      if (primaryActiveTabId() === tabId) {
        setPrimaryActiveTabId(primaryRootTabId());
      }
      cleanupPreviewIfNoPaneHasPreview();
      return;
    }
    setExtraRightPane((prev) => {
      if (!prev || prev.id !== paneId) return prev;
      const nextTabs = prev.tabs.filter((t) => t.id !== tabId);
      if (nextTabs.length === 0) {
        return null;
      }
      return {
        ...prev,
        tabs: nextTabs,
        activeTabId: prev.activeTabId === tabId ? (nextTabs[0]?.id ?? null) : prev.activeTabId,
      };
    });
    cleanupPreviewIfNoPaneHasPreview();
  };

  /** Spawns (or reuses) a tab of `kind` in `paneId` and returns that tab's id. Read it from here, not from `rightPanes()`: the memo has not recomputed yet. */
  const handleSpawnRightTab = (paneId: string, kind: RightPaneKind): string | undefined => {
    setRightPanesCollapsed(false);
    const targetPane = rightPanes().find((p) => p.id === paneId);
    const onlyTab = targetPane?.tabs.length === 1 ? targetPane.tabs[0] : undefined;
    const paneSession = previewSessionForPane(paneId);
    const hasEmptyPreviewOnly = onlyTab?.kind === 'preview' && paneSession.tabs().length === 0;
    const hasNewTabOnly = onlyTab?.kind === 'new-tab';

    if (kind === 'preview') {
      const existingPreview = targetPane?.tabs.find((t) => t.kind === 'preview');
      if (existingPreview) {
        void paneSession.openTab();
        handleSelectRightTab(paneId, existingPreview.id);
        return existingPreview.id;
      }
      if (hasNewTabOnly && onlyTab) {
        if (isPrimaryPane(paneId)) {
          layout.openSplit('preview');
          setPrimaryExtraTabs([]);
          setPrimaryActiveTabId(primaryRootTabId());
          return primaryRootTabId();
        }
        setExtraRightPane((prev) =>
          prev && prev.id === paneId
            ? { ...prev, tabs: [{ ...onlyTab, kind: 'preview' }], activeTabId: onlyTab.id }
            : prev,
        );
        return onlyTab.id;
      }
    } else if (onlyTab && (hasNewTabOnly || hasEmptyPreviewOnly)) {
      if (isPrimaryPane(paneId)) {
        layout.openSplit(kind as SplitPanelId);
        setPrimaryExtraTabs([]);
        setPrimaryActiveTabId(primaryRootTabId());
        cleanupPreviewIfNoPaneHasPreview();
        return primaryRootTabId();
      }
      setExtraRightPane((prev) =>
        prev && prev.id === paneId
          ? { ...prev, tabs: [{ ...onlyTab, kind }], activeTabId: onlyTab.id }
          : prev,
      );
      cleanupPreviewIfNoPaneHasPreview();
      return onlyTab.id;
    }
    nextPaneTabSeq += 1;
    const newTab: RightPaneTabState = { id: `split-tab-${nextPaneTabSeq}`, kind };
    if (isPrimaryPane(paneId)) {
      setPrimaryExtraTabs((prev) => [...prev, newTab]);
      setPrimaryActiveTabId(newTab.id);
      return newTab.id;
    }
    setExtraRightPane((prev) =>
      prev && prev.id === paneId
        ? { ...prev, tabs: [...prev.tabs, newTab], activeTabId: newTab.id }
        : prev,
    );
    return newTab.id;
  };

  const handleSplitRightPane = (fromPaneId?: string): void => {
    if (rightPanes().length >= MAX_RIGHT_PANES) return;
    setRightPanesCollapsed(false);
    // The first right column is always the persisted split, never a lone `extraRightPane` (which a later split or
    // edge drop would overwrite).
    if (!layout.splitOpen()) {
      layout.openSplit('new-tab');
      setPrimaryExtraTabs([]);
      setPrimaryActiveTabId(primaryRootTabId());
      setActivePaneId(primaryPaneKey());
      return;
    }
    const sourceId = fromPaneId ?? primaryPaneKey();
    const sourcePane = rightPanes().find((p) => p.id === sourceId);
    if (sourcePane && sourcePane.tabs.length > 1) {
      const activeTab =
        sourcePane.tabs.find((t) => t.id === sourcePane.activeTabId) ?? sourcePane.tabs.at(-1);
      if (activeTab) {
        handleCloseRightTab(sourceId, activeTab.id, { disposeStore: false });
        setExtraRightPane({
          id: secondaryPaneKey(),
          activeTabId: activeTab.id,
          tabs: [activeTab],
          flexGrow: 1,
        });

        return;
      }
    }
    nextPaneTabSeq += 1;
    const tabId = `split-tab-${nextPaneTabSeq}`;
    setExtraRightPane({
      id: secondaryPaneKey(),
      activeTabId: tabId,
      tabs: [{ id: tabId, kind: 'new-tab' }],
      flexGrow: 1,
    });
  };

  const activeSubagentRuns = (): readonly SubagentRunState[] =>
    subagentSession.runsForThread(chatSession.activeThreadId());

  const activeSubagentSideChatId = (): string | null => {
    const isPaneVisible = visibleRightPanes().some((pane) => {
      const active = pane.tabs.find((tab) => tab.id === pane.activeTabId) ?? pane.tabs[0];
      return active?.kind === 'subagent-chat';
    });
    return isPaneVisible ? subagentSession.activeSideChatRunId() : null;
  };

  const openSubagentSideChat = (runId: string): void => {
    subagentSession.openSideChat(runId);
    setRightPanesCollapsed(false);
    const placement = resolveSubagentSideChatPlacement(rightPanes());
    if (placement.action === 'select') {
      handleSelectRightTab(placement.paneId, placement.tabId);
    } else if (placement.action === 'spawn-tab') {
      handleSpawnRightTab(placement.paneId, 'subagent-chat');
    } else {
      setPrimaryActiveTabId(primaryRootTabId());
      layout.openSplit('subagent-chat');
    }
  };

  /**
   * The sessions pane's nested subagent rows. Opening another session's run switches Main to that
   * session first; `keepSideChatAcrossSwitch` stops the switch from closing the run again.
   */
  const sidebarSubagents: ThreadSidebarSubagents = {
    runsFor: (threadId) => subagentSession.runsForThread(threadId),
    load: (threadId) => void subagentSession.loadThread(threadId),
    activeRunId: () => activeSubagentSideChatId(),
    open: (threadId, runId) => {
      if (chatSession.activeThreadId() !== threadId) {
        subagentSession.keepSideChatAcrossSwitch(threadId, runId);
        handleSidebarSessionClick(threadId);
      }
      openSubagentSideChat(runId);
    },
  };

  /**
   * Opens a new Side chat tab in the right split (opening the split if closed) and returns its tab
   * id so callers (UI buttons, "By the way…", AI model tools) can address its `SideThreadStore`.
   * With `existingTabId` still open, focuses that tab instead.
   */
  const openSideChatTab = (existingTabId?: string): string => {
    setRightPanesCollapsed(false);
    const panes = rightPanes();
    if (existingTabId) {
      const owner = panes.find((pane) => pane.tabs.some((tab) => tab.id === existingTabId));
      if (owner) {
        handleSelectRightTab(owner.id, existingTabId);
        return existingTabId;
      }
    }
    if (panes.length === 0) {
      const rootId = primaryRootTabId();
      setPrimaryActiveTabId(rootId);
      layout.openSplit('side-chat');
      return rootId;
    }
    const targetPaneId = panes[0]?.id ?? primaryPaneKey();
    // The spawned id, not `rightPanes()`: the memo still holds the pre-spawn panes here.
    return handleSpawnRightTab(targetPaneId, 'side-chat') ?? primaryActiveTabId();
  };

  /** Focuses the Side chat tab whose thread is `threadId`, if one is open; returns its tab id. */
  const focusSideChatTabForThread = (threadId: string): string | null => {
    for (const pane of rightPanes()) {
      for (const tab of pane.tabs) {
        if (
          tab.kind === 'side-chat' &&
          sideChatLifecycle.getSideChatStore(tab.id).threadId() === threadId
        ) {
          setRightPanesCollapsed(false);
          handleSelectRightTab(pane.id, tab.id);
          return tab.id;
        }
      }
    }
    return null;
  };

  // "By the way…" on a passage in Main opens a Side chat tab quoting it (or focuses the tab already
  // quoting that passage); the tab keeps the passage as its own anchor.
  createEffect(
    () => chatSession.sideChat().anchor,
    (anchor) => sideChatLifecycle.syncQuoteAnchor(anchor),
  );

  // AI model MCP tools (`open_side_chat`, `send_side_chat`, `open_subagent_pane`) push
  // `sidechat.pane.action` frames so the shell opens/focuses the matching component-kit pane and
  // adopts the engine thread id.
  onCleanup(
    chatIpc.subscribeSideChatPaneAction?.((payload) => {
      if (payload.action === 'open_subagent_pane') {
        if (payload.runId) {
          openSubagentSideChat(payload.runId);
          return;
        }
        setRightPanesCollapsed(false);
        const placement = resolveSubagentSideChatPlacement(rightPanes());
        if (placement.action === 'select') {
          handleSelectRightTab(placement.paneId, placement.tabId);
        } else if (placement.action === 'spawn-tab') {
          handleSpawnRightTab(placement.paneId, 'subagent-chat');
        } else {
          setPrimaryActiveTabId(primaryRootTabId());
          layout.openSplit('subagent-chat');
        }
        return;
      }
      if (payload.action === 'open_side_chat') {
        const tabId = openSideChatTab();
        const store = sideChatLifecycle.getSideChatStore(tabId);
        // The model's optional `quote` is pinned on top of the new tab like a "By the way…" passage.
        sideChatLifecycle.setSideChatAnchor(
          tabId,
          payload.quote ? createModelQuoteAnchor(payload.quote, payload.threadId ?? tabId) : null,
        );
        if (payload.threadId) {
          void store.adoptThread?.(payload.threadId);
        }
        return;
      }
      if (payload.action === 'send_side_chat' && payload.threadId) {
        const tabId = focusSideChatTabForThread(payload.threadId) ?? openSideChatTab();
        void sideChatLifecycle.getSideChatStore(tabId).adoptThread?.(payload.threadId);
      }
    }) ?? (() => {}),
  );

  const openMockPreviewInRightSplit = (url: string, _title: string): void => {
    setRightPanesCollapsed(false);
    const panes = rightPanes();
    let targetPaneId: 'primary' | 'secondary' = primaryPaneKey();
    let existingTabId: string | null = null;
    for (const pane of panes) {
      const found = pane.tabs.find((t) => t.kind === 'preview');
      if (found) {
        if (pane.id === 'primary' || pane.id === 'secondary') {
          targetPaneId = pane.id;
        }
        existingTabId = found.id;
        break;
      }
    }
    if (existingTabId) {
      handleSelectRightTab(targetPaneId, existingTabId);
    } else if (panes.length > 0) {
      handleSpawnRightTab(primaryPaneKey(), 'preview');
    } else {
      setPrimaryActiveTabId(primaryRootTabId());
      layout.openSplit('preview');
    }
    if (previewIpc.openTab) {
      const paneSession = previewSessionForPane(targetPaneId);
      if (paneSession.tabs().length === 0) {
        void paneSession.openTab(url);
      } else {
        void paneSession.navigate(url);
      }
    } else {
      // Standalone fallback for hosts without native tab previews (noop shell, older fakes).
      void previewSession.navigateTo(url);
    }
  };

  const mockPreviewController = createMockPreviewController({
    ipc: chatIpc,
    getActiveThreadId: () => chatSession.activeThreadId(),
    onOpenInRightSplit: openMockPreviewInRightSplit,
  });

  const devServerStore = useDevServerStore({
    ipc: workspaceIpc,
    getActiveWorktreePath: () => workspaceSession.activeWorktreePath() ?? null,
    getActiveThreadId: () => chatSession.activeThreadId(),
    getActiveDistro: () =>
      workspaceSession.projects().find((p) => p.projectId === workspaceSession.activeProjectId())
        ?.distro ?? undefined,
    onOpenBrowserPreview: (url, opts) => {
      const prevFocused =
        opts.preserveFocus && typeof document !== 'undefined'
          ? (document.activeElement as HTMLElement | null)
          : null;
      openMockPreviewInRightSplit(url, 'Preview');
      if (prevFocused?.isConnected) {
        queueMicrotask(() => {
          if (prevFocused.isConnected) prevFocused.focus?.();
        });
      }
    },
    onPtyLaunched: (ptyId, target) => {
      void terminalSessions.attach(ptyId, {
        label: target.label,
        select: false,
      });
    },
    onFocusTerminal: (ptyId, target) => {
      if (!bottomDrawer.open()) handleToggleTerminalButton();
      const termTab = bottomDrawer.tabs().find((t) => t.kind === 'terminal');
      if (termTab) bottomDrawer.selectTab(termTab.id);
      void terminalSessions.attach(ptyId, {
        ...(target?.label ? { label: target.label } : {}),
        select: true,
      });
    },
    onOpenExternalUrl: (url) => {
      if (/^https?:\/\//i.test(url)) void previewIpc.openExternal?.(url);
    },
  });

  createEffect(
    () =>
      [
        appearanceSession.ready(),
        workspaceSession.activeWorktreePath(),
        workspaceSession.projects().find((p) => p.projectId === workspaceSession.activeProjectId())
          ?.distro ?? null,
      ] as const,
    ([ready, worktreePath]) => {
      if (ready && worktreePath) {
        void devServerStore.refresh(worktreePath);
      }
    },
  );

  // On UI reload the controller starts with baseUrl=null and no server.ready replays, so ask once
  // the engine connection is ready; the controller's subscription still handles later updates.
  createEffect(
    () => appearanceSession.ready(),
    (ready) => {
      if (ready) void mockPreviewController.requestServerBaseUrl();
    },
  );
  const unsubscribeEngineReconnected = (props.ipc as Partial<EngineIpc>).onEngineReconnected?.(
    () => {
      void mockPreviewController.requestServerBaseUrl();
      const wt = workspaceSession.activeWorktreePath();
      if (wt) void devServerStore.refresh(wt);
    },
  );
  onCleanup(() => {
    unsubscribeEngineReconnected?.();
    mockPreviewController.dispose();
    devServerStore.dispose();
  });

  const handleAbortSubagent = (run: SubagentRunState): void => {
    const tid = run.parentThreadId ?? chatSession.activeThreadId();
    if (!tid) return;
    void subagentSession.abortRun(tid, run.runId).then((aborted) => {
      if (!aborted) spawnToast('error', i18n.t('subagents.sideChat.abortFailed'));
    });
  };

  const subagentPromptPort: SubagentPromptPort = {
    activeThreadId: () => chatSession.activeThreadId(),
    isTurnRunning: () =>
      Boolean(chatSession.activeThread()?.turns.some((turn) => turn.status === 'open')),
    currentDraft: () => chatSession.currentDraft(),
    updateCurrentDraft: (updater) => chatSession.updateCurrentDraft(updater),
    ...(chatSession.updateDraftForThread
      ? { updateDraftForThread: chatSession.updateDraftForThread }
      : {}),
    sendCurrentDraft: () => chatSession.sendCurrentDraft(),
    sendMidStream: (mode, prompt) => chatSession.sendMidStream(mode, prompt),
  };

  const handleRetrySubagent = (run: SubagentRunState): void => {
    const label = run.profileName ?? run.profileId;
    void sendSubagentPrompt(
      subagentPromptPort,
      i18n.t('subagents.sideChat.retryPrompt', { name: label }),
    );
  };

  const sessionSubagents = (): readonly InspectorSubagentItem[] => {
    const items: InspectorSubagentItem[] = [];
    for (const run of parallelSession.runs()) {
      for (const candidate of run.candidates) {
        const mappedStatus: InspectorSubagentItem['status'] =
          candidate.status === 'completed'
            ? 'completed'
            : candidate.status === 'failed'
              ? 'failed'
              : candidate.status === 'running'
                ? 'running'
                : 'waiting';
        items.push({
          id: candidate.candidateId,
          name: candidate.label,
          role: candidate.branchName,
          model: candidate.routeId,
          status: mappedStatus,
        });
      }
    }
    return items;
  };

  let initializedAppearance = false;
  createEffect(appearanceSession.state, (state) => {
    if (!initializedAppearance) {
      initializedAppearance = true;
      return;
    }
    controller.update(state);
  });
  let initializedLocale = false;
  createEffect(
    () => appearanceSession.state().settings.locale,
    (nextLocale, prevLocale) => {
      if (!initializedLocale) {
        initializedLocale = true;
        return;
      }
      if (prevLocale !== undefined && nextLocale !== prevLocale) {
        i18n.setLocale(nextLocale);
      }
    },
  );
  let initializedHandoff = false;
  createEffect(chatSession.lastHandoff, (handoff) => {
    if (!initializedHandoff) {
      initializedHandoff = true;
      return;
    }
    if (handoff) void contextSession.refreshStats();
  });
  createEffect(
    () => undefined,
    () => {
      let cancelPreload: (() => void) | undefined;
      if (import.meta.env?.MODE === 'test' || isInstantMotion()) {
        preloadHeavyPaneModules();
      } else if (typeof requestIdleCallback === 'function') {
        const idleId = requestIdleCallback(() => preloadHeavyPaneModules());
        cancelPreload = () => cancelIdleCallback(idleId);
      } else {
        const timerId = setTimeout(preloadHeavyPaneModules, 250);
        cancelPreload = () => clearTimeout(timerId);
      }
      void previewSession.loadStatus();
      void appearanceSession.load().then(() => {
        if (!appearanceSession.ready()) {
          if (appearanceSession.errorOperation() === 'load') {
            spawnToast('error', i18n.t('shell.error.engineAttach'));
          }
          return;
        }
        if (props.locale === undefined) {
          i18n.setLocale(appearanceSession.state().settings.locale);
        }
        void importSession.loadHomes();
        void chatSession.load();
        void threadTitleSettings?.load();
        void workspaceSession.load();
        void parallelSession.load();
        void providerSession.load();
        void automationSession.load();
        void contextSession.load();
        void hotkeySettings.syncFromEngine();
      });
      void secondaryPreviewTabSession.loadTabs();
      void previewTabSession.loadTabs().then(() => setBrowserTabsLoaded(true));

      let disconnectRelay: (() => void) | undefined;
      let relayDisposed = false;
      void connectKeyRelay(previewIpc, browserShortcuts)
        .then((disconnect) => {
          if (relayDisposed) disconnect();
          else disconnectRelay = disconnect;
        })
        .catch(() => undefined);
      return () => {
        cancelPreload?.();
        relayDisposed = true;
        disconnectRelay?.();
      };
    },
  );

  // Leaving the engine attached on unmount is deliberate: the host stops it when the app quits.
  onCleanup(() => {
    controller.dispose();
    appearanceSession.dispose();
    chatSession.dispose();
    workspaceSession.dispose();
    parallelSession.dispose();
    providerSession.dispose();
    automationSession.dispose();
    subagentSession.dispose();
    browserShortcuts.dispose();
    previewTabSession.dispose();
    secondaryPreviewTabSession.dispose();
    sideChatLifecycle.dispose();
  });

  const allVisibleDockedPanes = createMemo<readonly PaneColumnState[]>(() => [
    mainPaneState(),
    ...visibleRightPanes(),
  ]);

  const secondaryOpenSessionIds = createMemo<ReadonlySet<string>>(() =>
    collectSecondaryOpenSessionIds({
      visiblePanes: allVisibleDockedPanes(),
      activePaneId: activePaneId(),
      mainActiveThreadId: chatSession.activeThreadId(),
    }),
  );

  const handleSelectMainTab = (_paneId: string, tabId: string): void => {
    setMainActiveTabId(tabId);
    setActivePaneId('main');
    const tab = mainTabs().find((t) => t.id === tabId);
    if (tab?.kind === 'chat' && typeof tab.meta?.threadId === 'string') {
      void chatSession.selectThread(tab.meta.threadId);
    }
  };

  const resetMainToFreshChatTab = (): void => {
    nextPaneTabSeq += 1;
    const freshId = `main-chat-${nextPaneTabSeq}`;
    setMainTabs([{ id: freshId, kind: 'chat', closable: false, keepAlive: true }]);
    setMainActiveTabId(freshId);
  };

  const handleCloseMainTab = (
    _paneId: string,
    tabId: string,
    options?: { readonly disposeStore?: boolean },
  ): void => {
    if (options?.disposeStore !== false) {
      sideChatLifecycle.disposeSideChatStore(tabId);
    }
    const remaining = mainTabs().filter((t) => t.id !== tabId);
    if (remaining.length === 0) {
      resetMainToFreshChatTab();
      return;
    }
    // Main owns the one live chat session and `+` never offers 'chat', so Main always keeps a chat tab: one that
    // leaves (e.g. detached to a window) is replaced in place.
    if (!remaining.some((t) => t.kind === 'chat')) {
      nextPaneTabSeq += 1;
      const freshId = `main-chat-${nextPaneTabSeq}`;
      const closedIdx = mainTabs().findIndex((t) => t.id === tabId);
      const next = [...remaining];
      next.splice(Math.max(0, closedIdx), 0, {
        id: freshId,
        kind: 'chat',
        closable: false,
        keepAlive: true,
      });
      setMainTabs(next);
      if (mainActiveTabId() === tabId) setMainActiveTabId(freshId);
      return;
    }
    setMainTabs(remaining);
    if (mainActiveTabId() === tabId) {
      setMainActiveTabId(remaining[0]?.id ?? 'main-chat-root');
    }
  };

  const handleSpawnMainTab = (_paneId: string, kind: PaneKind): void => {
    nextPaneTabSeq += 1;
    const id = `main-tab-${nextPaneTabSeq}`;
    setMainTabs((prev) => [...prev, { id, kind, closable: true }]);
    setMainActiveTabId(id);
    setActivePaneId('main');
  };

  const appendTabsToDockedPane = (
    targetPaneId: string,
    incoming: readonly PaneTabState[],
    activateTabId: string | null,
  ): void => {
    if (incoming.length === 0) return;
    if (targetPaneId === 'main') {
      setMainTabs((prev) => [...prev, ...incoming]);
      setMainActiveTabId(activateTabId ?? incoming[0]?.id ?? mainActiveTabId());
      setActivePaneId('main');
      return;
    }
    if (isPrimaryPane(targetPaneId)) {
      setRightPanesCollapsed(false);
      setPrimaryExtraTabs((prev) => [...prev, ...incoming]);
      setPrimaryActiveTabId(activateTabId ?? incoming[0]?.id ?? primaryActiveTabId());
      setActivePaneId(targetPaneId);
      return;
    }
    setExtraRightPane((prev) => {
      if (!prev || prev.id !== targetPaneId) return prev;
      return {
        ...prev,
        tabs: [...prev.tabs, ...incoming],
        activeTabId: activateTabId ?? incoming[0]?.id ?? prev.activeTabId,
      };
    });
    setActivePaneId(targetPaneId);
  };

  const findPaneTab = (paneId: string, tabId: string): PaneTabState | undefined => {
    if (paneId === 'main') return mainTabs().find((t) => t.id === tabId);
    if (paneId === 'bottom') return bottomDrawer.tabs().find((t) => t.id === tabId);
    return rightPanes()
      .find((p) => p.id === paneId)
      ?.tabs.find((t) => t.id === tabId);
  };

  const reorderTabInPane = (paneId: string, tabId: string, insertIndex: number): void => {
    if (paneId === 'main') {
      setMainTabs((prev) => reorderTabList(prev, tabId, insertIndex));
      return;
    }
    if (paneId === 'bottom') {
      bottomDrawer.reorderTab(tabId, insertIndex);
      return;
    }
    if (isPrimaryPane(paneId)) {
      // The root tab is derived from the persisted split tab and always sits first; only the extras move.
      if (tabId === primaryRootTabId()) return;
      setPrimaryExtraTabs((prev) => reorderTabList(prev, tabId, Math.max(0, insertIndex - 1)));
      return;
    }
    setExtraRightPane((prev) =>
      prev && prev.id === paneId
        ? { ...prev, tabs: reorderTabList(prev.tabs, tabId, insertIndex) }
        : prev,
    );
  };

  const removeTabFromSourcePane = (
    sourcePaneId: string,
    tabId: string,
    options?: { readonly disposeStore?: boolean },
  ): PaneTabState | null => {
    if (sourcePaneId === 'main') {
      const found = mainTabs().find((t) => t.id === tabId) ?? null;
      if (found) handleCloseMainTab('main', tabId, options);
      return found;
    }
    if (sourcePaneId === 'bottom') {
      const found = bottomDrawer.tabs().find((t) => t.id === tabId) ?? null;
      if (found) {
        bottomDrawer.closeTab(tabId);
        layout.setTerminalOpen(bottomDrawer.open());
      }
      return found;
    }
    const pane = rightPanes().find((p) => p.id === sourcePaneId);
    const found = pane?.tabs.find((t) => t.id === tabId) ?? null;
    if (found) handleCloseRightTab(sourcePaneId, tabId, options);
    return found;
  };

  const enrichTabMetaForDetach = (paneId: string, tab: PaneTabState): PaneTabState => {
    if (tab.kind === 'chat' || tab.kind === 'side-chat') {
      const threadId =
        typeof tab.meta?.threadId === 'string'
          ? tab.meta.threadId
          : (chatSession.activeThreadId() ?? undefined);
      return threadId ? { ...tab, meta: { ...tab.meta, threadId } } : tab;
    }
    if (tab.kind === 'terminal') {
      const activeTerm = terminalSessions.active();
      const ptyId =
        typeof tab.meta?.ptyId === 'string' ? tab.meta.ptyId : (activeTerm?.id ?? undefined);
      return ptyId ? { ...tab, meta: { ...tab.meta, ptyId } } : tab;
    }
    if (tab.kind === 'browser' || tab.kind === 'preview') {
      const pSession = previewSessionForPane(paneId);
      const activePreview = pSession.activeTab();
      const url = typeof tab.meta?.url === 'string' ? tab.meta.url : activePreview?.url;
      const title =
        typeof tab.meta?.title === 'string' ? tab.meta.title : (activePreview?.title ?? tab.title);
      return {
        ...tab,
        title: title ?? tab.title,
        meta: { ...tab.meta, ...(url ? { url } : {}), ...(title ? { title } : {}) },
      };
    }
    return tab;
  };

  // Detach is offered only with a detached-pane IPC port (`detachEnabled`). The window is spawned first; the
  // tabs leave their pane only once it exists, so a failed or missing spawn never loses a tab.
  const detachEnabled = (): boolean => Boolean(props.detachedPaneIpc);

  const handleDetachTab = (paneId: string, tabId: string): void => {
    const ipc = props.detachedPaneIpc;
    const tab = findPaneTab(paneId, tabId);
    if (!ipc || !tab) return;
    const enriched = enrichTabMetaForDetach(paneId, tab);
    ipc
      .spawnDetachedWindow({
        tabs: serializeTabsForDetach([enriched]),
        activeTabId: enriched.id,
        title: enriched.title,
      })
      .then(
        () => {
          removeTabFromSourcePane(paneId, tabId);
        },
        () => spawnToast('error', i18n.t('shell.split.detachFailed')),
      );
  };

  const handleDetachPane = (paneId: string): void => {
    const ipc = props.detachedPaneIpc;
    if (!ipc) return;
    let sourceTabs: readonly PaneTabState[] = [];
    let sourceActiveId: string | null = null;
    if (paneId === 'main') {
      sourceTabs = mainTabs();
      sourceActiveId = mainActiveTabId();
    } else if (paneId === 'bottom') {
      sourceTabs = bottomDrawer.tabs();
      sourceActiveId = bottomDrawer.activeTabId();
    } else {
      const pane = rightPanes().find((p) => p.id === paneId);
      if (!pane) return;
      sourceTabs = pane.tabs;
      sourceActiveId = pane.activeTabId;
    }
    if (sourceTabs.length === 0) return;
    const enriched = sourceTabs.map((t) => enrichTabMetaForDetach(paneId, t));
    ipc
      .spawnDetachedWindow({
        tabs: serializeTabsForDetach(enriched),
        activeTabId: sourceActiveId ?? enriched[0]?.id ?? null,
        title: enriched[0]?.title,
      })
      .then(
        () => {
          if (paneId === 'main') {
            resetMainToFreshChatTab();
          } else if (paneId === 'bottom') {
            bottomDrawer.removeTabs(new Set(sourceTabs.map((t) => t.id)));
            layout.setTerminalOpen(bottomDrawer.open());
          } else {
            closeRightPane(paneId);
          }
        },
        () => spawnToast('error', i18n.t('shell.split.detachFailed')),
      );
  };

  // Listen for Ack-Before-Close re-attach requests from detached OS windows.
  createEffect(
    () => props.detachedPaneIpc,
    (ipc) => {
      if (!ipc) return;
      let disposed = false;
      let unlisten: (() => void) | undefined;
      // A window whose ack was lost stays open and may retry (possibly with tabs added since): take each of its
      // tabs only once, so a retry adds just the new ones instead of duplicating the rest.
      const appliedTabsByWindow = new Map<string, Set<string>>();
      void ipc
        .listenReattachRequest((req) => {
          if (disposed) return;
          const dockedIds = allVisibleDockedPanes().map((p) => p.id);
          const targetPaneId = resolveReattachTargetPaneId(activePaneId(), dockedIds);
          const applied = appliedTabsByWindow.get(req.windowLabel) ?? new Set<string>();
          appliedTabsByWindow.set(req.windowLabel, applied);
          let activateTabId: string | null = null;
          const incomingTabs: PaneTabState[] = [];
          for (const t of req.tabs as readonly DetachedTabPayload[]) {
            if (applied.has(t.id)) continue;
            applied.add(t.id);
            // Main owns the only live chat session: a returning chat tab re-selects its thread there.
            if (t.kind === 'chat') {
              if (typeof t.meta?.threadId === 'string') selectThreadInMain(t.meta.threadId);
              continue;
            }
            // Fresh ids: the window's ids can collide with tabs created here since it detached.
            nextPaneTabSeq += 1;
            const id = `reattached-tab-${nextPaneTabSeq}`;
            if (t.id === req.activeTabId) activateTabId = id;
            incomingTabs.push({ id, kind: t.kind, title: t.title, meta: t.meta, closable: true });
          }
          appendTabsToDockedPane(targetPaneId, incomingTabs, activateTabId);
          void ipc.acknowledgeReattach({
            requestId: req.requestId,
            windowLabel: req.windowLabel,
            ok: true,
            targetPaneId,
          });
        })
        .then((off) => {
          if (disposed) off();
          else unlisten = off;
        });
      return () => {
        disposed = true;
        unlisten?.();
      };
    },
  );

  // Main's "Split right" moves Main's active tab into a new right column; Main's chat (and pane-bound kinds, whose
  // state would not survive the move) stay, and a launcher column opens instead.
  const handleSplitMainRight = (): void => {
    if (rightPanes().length >= MAX_RIGHT_PANES) return;
    const active = mainTabs().find((t) => t.id === mainActiveTabId());
    if (!active || active.kind === 'chat' || PANE_BOUND_KINDS.has(active.kind)) {
      handleSplitRightPane();
      return;
    }
    const removed = removeTabFromSourcePane('main', active.id, { disposeStore: false });
    if (!removed) return;
    nextPaneTabSeq += 1;
    const movedTab: PaneTabState = { ...removed, id: `moved-tab-${nextPaneTabSeq}` };
    sideChatLifecycle.transferSideChatStore(active.id, movedTab.id);
    placeTabInNewRightColumn(movedTab);
  };

  /** Opens `movedTab` in a new right column: the persisted split when none is open, else the extra column. */
  const placeTabInNewRightColumn = (movedTab: PaneTabState): void => {
    setRightPanesCollapsed(false);
    if (!layout.splitOpen()) {
      if (isSplitPanelId(movedTab.kind)) {
        setPrimaryRootTabId(movedTab.id);
        setPrimaryActiveTabId(movedTab.id);
        layout.openSplit(movedTab.kind);
        setPrimaryExtraTabs([]);
      } else {
        // Kinds that cannot be the persisted root tab (e.g. 'browser') ride along after a launcher root.
        layout.openSplit('new-tab');
        setPrimaryExtraTabs([movedTab]);
        setPrimaryActiveTabId(movedTab.id);
      }
      setActivePaneId(primaryPaneKey());
      return;
    }
    const extra = extraRightPane();
    if (extra) {
      // Unreachable while callers respect MAX_RIGHT_PANES; never drop a tab that already left its source.
      appendTabsToDockedPane(extra.id, [movedTab], movedTab.id);
      return;
    }
    setExtraRightPane({
      id: secondaryPaneKey(),
      activeTabId: movedTab.id,
      tabs: [movedTab],
      flexGrow: 1,
    });
    setActivePaneId(secondaryPaneKey());
  };

  // Main holds the one live chat session, so opening a session (click or drop) always shows it there.
  // Brings Main's chat tab to the front, so a picked or newly started session is what shows.
  const showMainChat = (): void => {
    const chatTab = mainTabs().find((t) => t.kind === 'chat');
    if (chatTab) setMainActiveTabId(chatTab.id);
    setActivePaneId('main');
  };
  const selectThreadInMain = (threadId: string): void => {
    showMainChat();
    void chatSession.selectThread(threadId);
  };
  const handleSidebarSessionClick = (sessionId: string): void => selectThreadInMain(sessionId);

  // Notifications: the engine decides, this tells it which chats are on screen, plays the sound and shows the
  // notices that belong inside the app.
  const reportViewing = (threadIds: readonly string[], locale: ReturnType<typeof i18n.locale>) => {
    void appRpc
      .call('notifications.viewing', { threadIds: [...threadIds], locale })
      .catch(() => undefined);
  };
  const viewing = createMemo(() => {
    const active = chatSession.activeThreadId();
    return { ids: active ? [active, ...sideThreadIds()] : sideThreadIds(), locale: i18n.locale() };
  });
  createEffect(viewing, ({ ids, locale }) => reportViewing(ids, locale));
  onCleanup(
    appRpc.onReconnect(() => {
      const { ids, locale } = untrack(viewing);
      reportViewing(ids, locale);
    }),
  );
  const openNotifiedChat = (threadId: string): void => {
    // A side chat is already on screen in its own pane.
    if (sideThreadIds().includes(threadId)) return;
    leaveSettings(() => {
      setSettingsOpen(false);
      selectThreadInMain(threadId);
    });
  };
  const notificationSettings = appSettings.setting('notifications');
  onCleanup(
    appRpc.on('notifications.show', ({ kind, threadId, title, body, toast, sound }) => {
      const { doneSound, waitingSound, volume } = notificationSettings.value();
      if (sound) playSound(sound === 'done' ? doneSound : waitingSound, volume);
      if (!toast) return;
      const tone =
        kind === 'problem' || kind === 'checks' ? 'error' : kind === 'done' ? 'success' : 'info';
      const shown = threadId !== undefined && threadId === chatSession.activeThreadId();
      if (threadId && !shown) {
        spawnToast(tone, `${title}: ${body}`, i18n.t('notifications.openChat'), () =>
          openNotifiedChat(threadId),
        );
      } else spawnToast(tone, `${title}: ${body}`);
    }),
  );
  onCleanup(appRpc.on('notifications.open', ({ threadId }) => openNotifiedChat(threadId)));

  const workspaceDrag = createWorkspaceDragController({
    dockedRightPaneCount: () => visibleRightPanes().length,
    onDrop: (payload, target) => {
      const plan = planWorkspaceDrop({
        payload,
        target,
        movedKind:
          payload.type === 'tab'
            ? findPaneTab(payload.sourcePaneId, payload.tabId)?.kind
            : undefined,
        rightPaneCount: rightPanes().length,
        maxRightPanes: MAX_RIGHT_PANES,
      });
      if (plan.kind === 'select-thread') {
        selectThreadInMain(plan.threadId);
        return;
      }
      if (plan.kind === 'reject' || payload.type !== 'tab') return;
      if (plan.kind === 'reorder') {
        reorderTabInPane(plan.paneId, payload.tabId, plan.insertIndex);
        return;
      }

      // The plan is valid, so the tab can leave its source now. It takes a fresh id: ids like 'primary-root' or
      // 'terminal-main' carry meaning in their source pane and must not appear twice.
      const removed = removeTabFromSourcePane(payload.sourcePaneId, payload.tabId, {
        disposeStore: false,
      });
      if (!removed) return;
      nextPaneTabSeq += 1;
      const movedTab: PaneTabState = { ...removed, id: `moved-tab-${nextPaneTabSeq}` };
      sideChatLifecycle.transferSideChatStore(payload.tabId, movedTab.id);

      if (plan.destination === 'pane') {
        appendTabsToDockedPane(plan.paneId, [movedTab], movedTab.id);
        return;
      }

      // Checked after the removal: moving a right pane's last tab may have closed that pane.
      placeTabInNewRightColumn(movedTab);
    },
  });
  onCleanup(() => workspaceDrag.dispose());

  const shortcutLabelFor = (id: UsagiiHotkeyId): string | undefined => {
    const overrides = hotkeySettings.customHotkeys();
    const binding = id in overrides ? overrides[id] : appHotkeys[id].hotkey;
    if (binding === null || binding === undefined) return undefined;
    return formatForDisplay(binding);
  };

  const renderTopRightControls = (): JSX.Element => (
    <div class="flex items-center gap-1 shrink-0">
      <DevServerPill store={devServerStore} />
      <InspectorTitlebarButton
        session={chatSession}
        workspaceSession={workspaceSession}
        subagents={sessionSubagents()}
        onOpenGit={() => {
          setRightPanesCollapsed(false);
          layout.openSplit('git');
        }}
        onFocusSubagent={() => openDrawer('threads')}
        subagentRuns={activeSubagentRuns()}
        subagentProfiles={subagentSettings.settings().profiles}
        activeSubagentSideChatId={activeSubagentSideChatId()}
        onOpenSubagentSideChat={openSubagentSideChat}
        onAbortSubagent={handleAbortSubagent}
        onRetrySubagent={handleRetrySubagent}
      />
      <ChromeIconButton
        variant="toolbar"
        pressed={bottomDrawer.open()}
        ariaLabel={i18n.t(
          bottomDrawer.open() ? 'shell.header.terminalClose' : 'shell.header.terminalOpen',
        )}
        title={i18n.t(
          bottomDrawer.open() ? 'shell.header.terminalClose' : 'shell.header.terminalOpen',
        )}
        shortcut={shortcutLabelFor('layout.toggleTerminal')}
        onPointerEnter={preloadHeavyPaneModules}
        onClick={handleToggleTerminalButton}
        icon={() => (
          <Terminal class="stroke-icon ura-shell-toolbar-icon shrink-0" aria-hidden="true" />
        )}
      />
      <ChromeIconButton
        variant="toolbar"
        pressed={gitChangesVisible()}
        ariaLabel={i18n.t('shell.split.launcher.gitChanges')}
        title={i18n.t('shell.split.launcher.gitChanges')}
        onPointerEnter={preloadHeavyPaneModules}
        onClick={showGitChangesPane}
        icon={() => (
          <GitCompare class="stroke-icon ura-shell-toolbar-icon shrink-0" aria-hidden="true" />
        )}
      />
      <ChromeIconButton
        variant="toolbar"
        pressed={visibleRightPanes().length > 0}
        ariaLabel={i18n.t(
          visibleRightPanes().length > 0 ? 'shell.split.paneClose' : 'shell.split.paneOpen',
        )}
        title={i18n.t(
          visibleRightPanes().length > 0 ? 'shell.split.paneClose' : 'shell.split.paneOpen',
        )}
        shortcut={shortcutLabelFor('layout.toggleInspector')}
        onPointerEnter={preloadHeavyPaneModules}
        onClick={toggleSidePanes}
        icon={() => (
          <PanelRight class="stroke-icon ura-shell-toolbar-icon shrink-0" aria-hidden="true" />
        )}
      />
    </div>
  );

  return (
    <AppRpcContext value={appRpc}>
      <ProfileSessionContext value={profileSession}>
        <AppSettingsContext value={appSettings}>
          <PrimitiveI18nProvider i18n={i18n}>
            <ChatDetailContext value={() => appearanceSession.state().settings}>
              <HotkeysProvider
                appHotkeys={appHotkeys}
                customHotkeys={hotkeySettings.customHotkeys()}
                onCustomHotkeysChange={(next) => {
                  hotkeySettings.saveOverrides(next);
                }}
              >
                <AppShellHotkeys
                  engineReconnecting={engineReconnecting}
                  onToggleCommandPalette={() => setCommandPaletteOpen((open) => !open)}
                  onOpenSettings={() => setSettingsOpen(true)}
                  onNewThread={() => {
                    void chatSession.createAndOpenThread('New session');
                  }}
                  onToggleSidebar={() => layout.toggleLeft()}
                  onToggleTerminal={() => handleToggleTerminalButton()}
                  onToggleInspector={toggleSidePanes}
                  onToggleSplit={() => {
                    setRightPanesCollapsed(false);
                    layout.toggleSplit();
                  }}
                  onToggleSplitExpand={toggleSplitExpand}
                  isBrowserActive={() =>
                    visibleRightPanes().length > 0 && isActivePreviewTabVisible()
                  }
                  ownsNewTabKey={(target) =>
                    target instanceof Element &&
                    Boolean(target.closest('[data-split-tab="preview"]'))
                  }
                  isRelayedKey={browserShortcuts.isRelaying}
                  previewSession={shortcutPreviewSession}
                  onBrowserFocusAddress={() => focusPreviewAddress()}
                  onBrowserOpenFind={() => setPreviewFindOpen(true)}
                  onBrowserCloseFind={() => setPreviewFindOpen(false)}
                  isBrowserFindOpen={previewFindOpen}
                />
                <WorkspaceShell
                  canvasClass="rounded-panel"
                  drawerRevealPx={sidebarOpen() ? leftWidthPx() : 0}
                  stageRef={(el) => {
                    splitRowRef = el;
                    setStageEl(el);
                  }}
                  topBar={
                    <ShellTitleBar
                      brand={<AppLogo label={i18n.t('shell.appTitle')} />}
                      leading={
                        <ChromeIconButton
                          variant="toolbar"
                          pressed={sidebarOpen()}
                          quietPressed
                          ariaLabel={i18n.t(
                            sidebarOpen() ? 'shell.sidebar.close' : 'shell.sidebar.open',
                          )}
                          title={i18n.t(
                            sidebarOpen() ? 'shell.sidebar.close' : 'shell.sidebar.open',
                          )}
                          shortcut={shortcutLabelFor('layout.toggleSidebar')}
                          onClick={() => layout.setLeftOpen(!sidebarOpen())}
                          icon={() => (
                            <PanelLeft
                              class="stroke-icon ura-shell-toolbar-icon shrink-0"
                              aria-hidden="true"
                            />
                          )}
                        />
                      }
                      trailing={renderTopRightControls()}
                      windowControls={
                        <WindowControls
                          labels={{
                            minimize: i18n.t('shell.window.minimize'),
                            maximize: i18n.t('shell.window.maximize'),
                            restore: i18n.t('shell.window.restore'),
                            close: i18n.t('shell.window.close'),
                          }}
                        />
                      }
                    />
                  }
                  mainDataChatPane
                  splitFocused={isSplitExpanded()}
                  splitOpen={visibleRightPanes().length > 0}
                  resizing={resizing()}
                  mainStyle={chatStyle()}
                  rail={
                    <ActivityRail
                      ariaLabel={i18n.t('shell.navLabel')}
                      registry={shellDrawerRegistry}
                      activeDrawerId={drawerPanel() === 'archive' ? 'threads' : drawerPanel()}
                      drawerOpen={sidebarOpen()}
                      onSelectDrawer={(id) => {
                        const drawerMap: Partial<Record<string, DrawerPanel>> = {
                          threads: 'threads',
                          explorer: 'explorer',
                          git: 'git',
                          automation: 'automation',
                        };
                        const target = Object.hasOwn(drawerMap, id) ? drawerMap[id] : undefined;
                        if (target) {
                          openDrawer(target);
                        }
                      }}
                      bottomSlot={
                        <>
                          <UsageLimitRings
                            meters={railUsageMeters}
                            onCustomize={() => openSettingsOn('usage')}
                          />
                          <ProfileSwitcher
                            session={profileSession}
                            onNew={() => {
                              setStartNewProfile(true);
                              openSettingsOn('profiles');
                            }}
                            onManage={() => openSettingsOn('profiles')}
                          />
                          <ChromeIconButton
                            variant="nav"
                            pressed={settingsOpen()}
                            ariaLabel={i18n.t('shell.view.settings')}
                            title={i18n.t('shell.view.settings')}
                            onClick={() => {
                              if (settingsOpen()) leaveSettings(() => setSettingsOpen(false));
                              else openSettingsOn('general');
                            }}
                            icon={() => (
                              <Settings class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
                            )}
                          />
                        </>
                      }
                    />
                  }
                  drawer={
                    <SecondaryDrawerHost
                      open={sidebarOpen()}
                      activeDrawerId={drawerPanel()}
                      registry={shellDrawerRegistry}
                      widthPx={leftWidthPx()}
                      hideCloseButton
                      closeLabel={i18n.t(
                        sidebarOpen() ? 'shell.sidebar.close' : 'shell.sidebar.open',
                      )}
                      closeTitle={i18n.t(
                        sidebarOpen() ? 'shell.sidebar.close' : 'shell.sidebar.open',
                      )}
                      closeIcon={() => (
                        <PanelLeft class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
                      )}
                      resizeLabel={i18n.t('shell.layout.resizeLeft')}
                      headerActions={
                        <>
                          <Show when={drawerPanel() === 'explorer'}>
                            <ExplorerHeaderActions session={workspaceSession} />
                          </Show>
                          <Show when={drawerPanel() === 'git'}>
                            <ChromeIconButton
                              variant="toolbar"
                              ariaLabel={i18n.t('shell.split.open')}
                              title={i18n.t('shell.split.open')}
                              onClick={() => {
                                if (drawerPanel() === 'git') {
                                  setRightPanesCollapsed(false);
                                  layout.promoteLeftToSplit('git');
                                }
                              }}
                              icon={() => (
                                <Columns2 class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
                              )}
                            />
                          </Show>
                        </>
                      }
                      onClose={() => layout.setLeftOpen(false)}
                      onResizeWidth={(next, commit) => layout.setLeftWidthPx(next, commit)}
                      onResetWidth={() => layout.resetLeftWidth()}
                      onDragStateChange={setResizing}
                    />
                  }
                  main={
                    <>
                      <ProfileNotes session={profileSession} />
                      <PaneContainer
                        pane={mainPaneState()}
                        registry={shellPaneRegistry}
                        policy={{
                          ...PRIMARY_PANE_POLICY,
                          canSplit: visibleRightPanes().length < MAX_RIGHT_PANES,
                        }}
                        focused={activePaneId() === 'main'}
                        ariaLabel={i18n.t('shell.view.chat')}
                        closeTabLabel={i18n.t('primitive.close')}
                        moreLabel={i18n.t('shell.split.more')}
                        addLabel={i18n.t('shell.split.newTabChip')}
                        detachTabLabel={i18n.t('shell.split.detachTab')}
                        detachPaneLabel={i18n.t('shell.split.detachPane')}
                        resolveSpawnEntries={(_pane, _tab, defaults) =>
                          defaults.filter(
                            (entry) =>
                              !SPAWN_MENU_HIDDEN_KINDS.has(entry.kind) &&
                              !MAIN_PANE_UNSUPPORTED_KINDS.has(entry.kind),
                          )
                        }
                        onSelectTab={handleSelectMainTab}
                        onCloseTab={handleCloseMainTab}
                        onSpawnTab={handleSpawnMainTab}
                        onSplitRight={handleSplitMainRight}
                        onDetachTab={detachEnabled() ? handleDetachTab : undefined}
                        onDetachPane={detachEnabled() ? handleDetachPane : undefined}
                        onFocusPane={setActivePaneId}
                        onTabPointerDown={(paneId, tabId, event) =>
                          workspaceDrag.startPointerDrag(
                            { type: 'tab', tabId, sourcePaneId: paneId },
                            event,
                          )
                        }
                      />

                      <BottomDrawerHost
                        open={bottomDrawer.open()}
                        tabs={bottomDrawer.tabs()}
                        activeTabId={bottomDrawer.activeTabId()}
                        heightPx={bottomDrawer.heightPx()}
                        minHeightPx={TERMINAL_HEIGHT_MIN_PX}
                        maxHeightPx={(() => {
                          const h = mainStageHeightPx();
                          return h
                            ? Math.max(TERMINAL_HEIGHT_MIN_PX, Math.round(h * 0.65))
                            : TERMINAL_HEIGHT_MAX_PX;
                        })()}
                        registry={shellBottomPaneRegistry}
                        focused={activePaneId() === 'bottom'}
                        contentInert={resizing()}
                        ariaLabel={i18n.t('git.terminal.toggle')}
                        resizeLabel={i18n.t('shell.layout.resizeTerminal')}
                        closeTabLabel={i18n.t('primitive.close')}
                        addLabel={i18n.t('shell.split.newTabChip')}
                        onSelectTab={(tabId) => {
                          bottomDrawer.selectTab(tabId);
                          setActivePaneId('bottom');
                        }}
                        onCloseTab={(tabId) => {
                          bottomDrawer.closeTab(tabId);
                          layout.setTerminalOpen(bottomDrawer.open());
                        }}
                        onSpawnTab={(kind) => {
                          bottomDrawer.spawnTab(kind);
                          setActivePaneId('bottom');
                        }}
                        onFocusPane={setActivePaneId}
                        onTabPointerDown={(paneId, tabId, event) =>
                          workspaceDrag.startPointerDrag(
                            { type: 'tab', tabId, sourcePaneId: paneId },
                            event,
                          )
                        }
                        onResizeHeight={(next, commit) =>
                          bottomDrawer.resizeHeight(next, commit, mainStageHeightPx())
                        }
                        onResetHeight={() => bottomDrawer.resetHeight()}
                        onDragStateChange={setResizing}
                      />
                    </>
                  }
                  rightSplit={
                    <RightSplitHost
                      panes={browserLabeledPanes()}
                      registry={shellRightPaneRegistry}
                      activePaneId={activePaneId()}
                      contentInert={resizing()}
                      overlay={narrowWindow()}
                      expanded={isSplitExpanded()}
                      containerFlexGrow={rightContainerFlexGrow()}
                      onRevealActiveChange={setRightPaneRevealing}
                      paneAriaLabel={i18n.t('shell.split.label')}
                      paneClass="rounded-panel border border-solid border-border-subtle bg-bg-canvas"
                      hideSingleTabKind={
                        previewTabSession.tabs().length > 0 ||
                        secondaryPreviewTabSession.tabs().length > 0
                          ? 'preview'
                          : undefined
                      }
                      closeTabLabel={i18n.t('primitive.close')}
                      moreLabel={i18n.t('shell.split.more')}
                      addLabel={i18n.t('shell.split.newTabChip')}
                      closePaneLabel={i18n.t('shell.split.closePane')}
                      primarySplitter={{
                        ariaLabel: i18n.t('shell.layout.resizeSplit'),
                        value: chatShare(),
                        min: CHAT_SHARE_MIN,
                        max: CHAT_SHARE_MAX,
                        step: 0.02,
                        shiftStep: 0.1,
                        onChange: (next, commit) => {
                          const weights = resizeMainColumn(
                            liveColumnWeights(),
                            next,
                            splitContentWidthPx(),
                          );
                          setColumnWeights(weights);
                          layout.setSplitRatio(1 - (weights[0] ?? next), commit);
                        },
                        onReset: () => {
                          setColumnWeights((prev) => normalizeColumnWeights(prev.map(() => 1)));
                          layout.resetSplitRatio();
                        },
                        resolvePointerValue: (clientX) => chatShareAt(clientX),
                      }}
                      onSelectTab={(paneId, tabId) => {
                        setActivePaneId(paneId);
                        handleSelectRightTab(paneId, tabId);
                      }}
                      onCloseTab={handleCloseRightTab}
                      onClosePane={closeRightPane}
                      onSpawnTab={handleSpawnRightTab}
                      onSplitRight={(fromPaneId) => handleSplitRightPane(fromPaneId)}
                      detachTabLabel={i18n.t('shell.split.detachTab')}
                      detachPaneLabel={i18n.t('shell.split.detachPane')}
                      onDetachTab={detachEnabled() ? handleDetachTab : undefined}
                      onDetachPane={detachEnabled() ? handleDetachPane : undefined}
                      onFocusPane={setActivePaneId}
                      onTabPointerDown={(paneId, tabId, event) =>
                        workspaceDrag.startPointerDrag(
                          { type: 'tab', tabId, sourcePaneId: paneId },
                          event,
                        )
                      }
                      resolveSpawnEntries={(_pane, activeTab, defaults) => {
                        const visibleDefaults = defaults.filter(
                          (entry) => !SPAWN_MENU_HIDDEN_KINDS.has(entry.kind),
                        );
                        if (activeTab?.kind === 'preview') {
                          return visibleDefaults.map((entry) =>
                            entry.kind === 'preview'
                              ? {
                                  ...entry,
                                  label: i18n.t('shell.split.browserTab'),
                                  disabled: false,
                                }
                              : entry,
                          );
                        }
                        return visibleDefaults;
                      }}
                      renderPaneLeading={(pane, activeTab) => {
                        const paneSession = previewSessionForPane(pane.id);
                        if (
                          activeTab?.kind !== 'preview' ||
                          pane.tabs.length !== 1 ||
                          paneSession.tabs().length === 0
                        ) {
                          return undefined;
                        }
                        return (
                          <BrowserTabStrip
                            session={paneSession}
                            labels={previewTabStripLabels()}
                            embedded
                            hideNewTabButton
                          />
                        );
                      }}
                      onResizePane={(paneId, flexGrow) => {
                        setExtraRightPane((prev) =>
                          prev && prev.id === paneId ? { ...prev, flexGrow } : prev,
                        );
                      }}
                      onResetPaneSize={(paneId) => {
                        setExtraRightPane((prev) =>
                          prev && prev.id === paneId ? { ...prev, flexGrow: 1 } : prev,
                        );
                      }}
                      onDragStateChange={setResizing}
                      renderPaneTrailing={(pane, activeTab) => {
                        const isPrimary = isPrimaryPane(pane.id);
                        const activeKind = activeTab?.kind;
                        const canDockLeft = isPrimary && activeKind === 'git';
                        const canExpand = isPrimary && !narrowWindow();

                        return (
                          <>
                            <Show when={canDockLeft}>
                              <button
                                type="button"
                                aria-label={i18n.t('shell.split.dockLeft')}
                                title={i18n.t('shell.split.dockLeft')}
                                onClick={() => layout.dockSplitToLeft()}
                                class="ura-pane-bar-btn inline-flex items-center justify-center rounded-pill border-0 bg-transparent text-fg-secondary hover:text-fg-primary hover:bg-element-fill-hover transition-colors duration-fast cursor-pointer shrink-0 focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring"
                              >
                                <PanelLeft
                                  class="stroke-icon w-4 h-4 shrink-0"
                                  aria-hidden="true"
                                />
                              </button>
                            </Show>
                            <Show when={canExpand}>
                              <button
                                type="button"
                                aria-label={
                                  splitExpanded()
                                    ? i18n.t('shell.split.collapse')
                                    : i18n.t('shell.split.expand')
                                }
                                aria-pressed={splitExpanded() ? 'true' : 'false'}
                                title={
                                  splitExpanded()
                                    ? i18n.t('shell.split.collapse')
                                    : i18n.t('shell.split.expand')
                                }
                                data-shortcut={shortcutLabelFor('layout.toggleSplitExpand')}
                                onClick={() => toggleSplitExpand()}
                                class="ura-pane-bar-btn inline-flex items-center justify-center rounded-pill border-0 bg-transparent text-fg-secondary hover:text-fg-primary hover:bg-element-fill-hover aria-pressed:bg-element-fill-selected aria-pressed:text-fg-primary transition-colors duration-fast cursor-pointer shrink-0 focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring"
                              >
                                <Show
                                  when={splitExpanded()}
                                  fallback={
                                    <ExpandPane
                                      class="stroke-icon w-4 h-4 shrink-0"
                                      aria-hidden="true"
                                    />
                                  }
                                >
                                  <CollapsePane
                                    class="stroke-icon w-4 h-4 shrink-0"
                                    aria-hidden="true"
                                  />
                                </Show>
                              </button>
                            </Show>
                          </>
                        );
                      }}
                    />
                  }
                  overlays={
                    <>
                      <ModalHost
                        stack={[
                          ...(commandPaletteOpen() ? [COMMAND_PALETTE_ENTRY] : []),
                          ...(settingsOpen() ? [SETTINGS_MODAL_ENTRY] : []),
                          ...(importOpen() ? [IMPORT_ENTRY] : []),
                          ...(githubAttachRequest() ? [GITHUB_ENTRY] : []),
                          ...(settingsOpen() && pendingLeave() !== null
                            ? [CONFIRM_LEAVE_ENTRY]
                            : []),
                          ...(pendingRewind() !== null ? [CONFIRM_REWIND_ENTRY] : []),
                          ...(profileSession.busy() ? [PROFILE_BUSY_ENTRY] : []),
                          ...(engineReconnecting() ? [ENGINE_RECONNECTING_ENTRY] : []),
                        ]}
                        registry={shellModalRegistry}
                        closeLabel={i18n.t('primitive.close')}
                        onClose={(instanceId) => {
                          if (instanceId === 'command-palette') setCommandPaletteOpen(false);
                          else if (instanceId === 'import-chats') setImportOpen(false);
                          else if (instanceId === 'github-attach') closeGithubAttach();
                          else if (instanceId === 'confirm-rewind') settleRewindConfirm(false);
                          else if (instanceId === 'profile-busy') profileSession.closeBusy();
                          else if (instanceId === 'confirm-leave') setPendingLeave(null);
                          else leaveSettings(() => setSettingsOpen(false));
                        }}
                      />
                      <GlassToastHost />
                      <GlobalGlassTooltip />
                      <WorkspaceDragOverlay state={workspaceDrag.state()} />
                    </>
                  }
                />
              </HotkeysProvider>
            </ChatDetailContext>
          </PrimitiveI18nProvider>
        </AppSettingsContext>
      </ProfileSessionContext>
    </AppRpcContext>
  );
}
