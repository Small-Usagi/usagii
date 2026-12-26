/**
 * Shell session, IPC, theme, notification, and lifecycle wiring controller.
 *
 * Composes all engine/IPC-backed sessions (`chatSession`, `workspaceSession`, `appearanceSession`,
 * `providerSession`, `devServerStore`, `inlineShell`, `sessionRecap`, `clipboardError`,
 * `profileSession`, `subagentSession`, `terminalSessions`, `previewTabSession`, etc.) and
 * centralizes their boot loading and `onCleanup` disposal in one place.
 *
 * @consumers `AppShell.tsx`, `createShellLayout.ts`, `registerShellPanes.tsx`,
 * `registerShellSettings.tsx`, `registerShellModals.tsx`
 */
import {
  agentMenu,
  type ChatPlace,
  isSubagentProfileEnabled,
  type ProjectSharing,
  type SubagentRunState,
  startAgent,
  TERMINAL_PROFILE_IDS,
} from '@usagii/shared';
import { createEffect, createMemo, createSignal, onCleanup, untrack } from 'solid-js';
import { registerDefaultChatInlineBlocks } from '../../features/chat/ChatInlineBlocks';
import { bindComposerMentionProviders } from '../../features/composer/bind-mention-providers';
import type { InstructionTagSources } from '../../features/composer/instruction-tags';
import { useDevServerStore } from '../../features/devserver/useDevServerStore';
import { registerGenUiInlineBlocks } from '../../features/genui';
import type { InspectorSubagentItem } from '../../features/inspector';
import { createDemoTerminalIpc } from '../../features/terminal/demoTerminalIpc';
import { createTerminalSessions } from '../../features/terminal/terminalSessions';
import { registerJitInstallBlock } from '../../features/tools/JitInstallCard';
import { resolveRailUsageMeters } from '../../features/usage/railMeters';
import { createI18n } from '../../i18n/catalog';
import type { SupportedLocale } from '../../i18n/types';
import { connectAccountUsage } from '../../lib/account-usage';
import { type AhpClientPort, createAhpClient } from '../../lib/ahp-client';
import type { AppCloseHooks } from '../../lib/app-close';
import { type AppRpc, createAppRpc } from '../../lib/app-rpc';
import { createAppSettings } from '../../lib/app-settings';
import { createAppearanceSession } from '../../lib/appearance-session';
import { createAutomationSession } from '../../lib/automation-session';
import { createBrowserAnnotator, readAnnotationTheme } from '../../lib/browser-annotator';
import { createBrowserControl } from '../../lib/browser-control';
import { defaultBrowserDevice } from '../../lib/browser-default-device';
import { createBrowserSettings } from '../../lib/browser-settings';
import { createChatProject, followChatProject } from '../../lib/chat-project';
import { createChatSession, type NewSessionCheckout } from '../../lib/chat-session';
import { createClipboardErrorWatcher } from '../../lib/clipboard-error-watcher';
import { createContextSession } from '../../lib/context-session';
import { createDraftTarget } from '../../lib/draft-target';
import {
  AppearanceIpcError,
  type AutomationSessionIpc,
  type ChatSessionIpc,
  type ContextSessionIpc,
  type DailyDriverIpc,
  type EngineIpc,
  type EngineLinkStatus,
  type OptionalToolsSessionIpc,
  type ParallelSessionIpc,
  type ProjectSettingsIpc,
  type ProviderSessionIpc,
  type QualificationSessionIpc,
  type SubagentDispatchIpc,
  type ThreadTitleSettingsIpc,
  type WorkspaceSessionIpc,
} from '../../lib/engine-ipc';
import { createHarnessInstalls } from '../../lib/harness-installs';
import { createHotkeySettings, type HotkeySettingsIpcPort } from '../../lib/hotkey-settings';
import { createImportSession } from '../../lib/import-session';
import { createInlineShellSession } from '../../lib/inline-shell-session';
import { createMockPreviewController } from '../../lib/mock-preview-controller';
import { planAccessIn } from '../../lib/model-catalog';
import { createRpcDraftStorage } from '../../lib/new-session-drafts';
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
} from '../../lib/noop-ipc';
import { playSound } from '../../lib/notification-sounds';
import { insertAnnotationAt } from '../../lib/ordered-draft';
import { createParallelSession } from '../../lib/parallel-session';
import { createPreviewHistory } from '../../lib/preview-history';
import type { PreviewIpcPort } from '../../lib/preview-ipc';
import { createPreviewSession } from '../../lib/preview-session';
import { createPreviewTabOwnership, createPreviewTabSession } from '../../lib/preview-tab-session';
import { createProfileSession } from '../../lib/profile-session';
import { createProviderSession } from '../../lib/provider-session';
import { createSessionRecap } from '../../lib/session-recap';
import { bindSpawnSlashCommands } from '../../lib/spawn-slash-commands';
import { type SubagentPromptPort, sendSubagentPrompt } from '../../lib/subagent-prompt';
import { createSubagentSession, type SubagentSessionIpcPort } from '../../lib/subagent-session';
import { createSubagentSettings, type SubagentSettingsIpcPort } from '../../lib/subagent-settings';
import { createThreadTitleSettings } from '../../lib/thread-title-settings';
import { resolveThreadTitle } from '../../lib/thread-titles';
import {
  createUndoableThreadDelete,
  type PendingThreadDeleteStore,
} from '../../lib/undoable-thread-delete';
import {
  createUsageRailSettings,
  type UsageRailSettingsIpcPort,
} from '../../lib/usage-rail-settings';
import { syncNativeWindowBackground } from '../../lib/window-background';
import { createWorkspaceSession } from '../../lib/workspace-session';
import { plansLeftOff } from '../../pages/settings/providers/provider-data';
import type { RepoRoles } from '../../pages/settings/subagents/ImportRolesPage';
import { formatForDisplay } from '../../primitives/hotkeys';
import { isInstantMotion } from '../../primitives/motion';
import {
  inlineBlockRegistry,
  mentionProviderRegistry,
  slashCommandRegistry,
  usageMeterRegistry,
} from '../../registries';
import { appHotkeys, type UsagiiHotkeyId } from '../../registries/appHotkeys';
import { createTerminalProfileRegistry } from '../../registries/terminalProfileRegistry';
import { startThemeController } from '../../theme/apply-theme';
import type { MediaQueryPort, ResolvedAppearance } from '../../theme/media-queries';
import { readStoredMap } from '../chat/ThreadSidebar';
import { spawnToast, TOAST_DURATION_MS } from '../primitives/shared';
import { preloadHeavyPaneModules } from './lazyShellViews';

/** `/spawn:` approval polling cadence, and how long to poll before the run is first seen. */
const DISPATCH_APPROVAL_POLL_MS = 1_000;
const DISPATCH_APPROVAL_UNSEEN_WATCH_MS = 130_000;

export interface ShellSessionsProps {
  readonly ipc: ShellIpcInput;
  readonly chatIpc?: ChatSessionIpc;
  readonly ahpPort?: AhpClientPort;
  readonly workspaceIpc?: WorkspaceSessionIpc;
  readonly providerIpc?: ProviderSessionIpc;
  readonly parallelIpc?: ParallelSessionIpc;
  readonly automationIpc?: AutomationSessionIpc;
  readonly qualificationIpc?: QualificationSessionIpc;
  readonly contextIpc?: ContextSessionIpc;
  readonly optionalToolsIpc?: OptionalToolsSessionIpc;
  readonly previewIpc?: PreviewIpcPort;
  readonly mediaPort: MediaQueryPort;
  readonly themeRoot: HTMLElement;
  readonly locale: SupportedLocale;
  readonly appRpc?: AppRpc;
  readonly appClose?: AppCloseHooks;
  readonly pendingDeleteStore?: PendingThreadDeleteStore;
}

export interface ShellSessionCallbacks {
  readonly isPanePreviewActive: (paneId: 'primary' | 'secondary') => boolean;
  readonly onTerminalEmpty: () => void;
  readonly onOpenSettings: (tab: 'providers' | 'harnesses') => void;
  readonly onOpenBrowserPreview: (url: string, title: string) => void;
  readonly onFocusTerminal: (ptyId: string, label?: string) => void;
  readonly onOpenNotifiedChat: (threadId: string) => void;
  readonly onEngineReconnectingChange: (reconnecting: boolean) => void;
}

export type PreviewTabSessionInstance = ReturnType<typeof createPreviewTabSession>;

export function createShellSessions(props: ShellSessionsProps, callbacks: ShellSessionCallbacks) {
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
    draftStorage: createRpcDraftStorage(appRpc),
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
    () => [chatSession.currentDraftKey?.(), chatSession.newSessionProjectId?.() ?? null] as const,
    () => draftTarget.reset(),
  );
  // Unsent new sessions: the last words typed are written before the app closes, and whatever could
  // not be read or written while the engine was away goes through once it is back.
  onCleanup(props.appClose?.onBeforeClose(() => chatSession.syncDrafts?.()) ?? (() => {}));
  onCleanup(appRpc.onReconnect(() => void chatSession.syncDrafts?.()));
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
    onAddProvider: () => callbacks.onOpenSettings('providers'),
    onOpenProviders: () => callbacks.onOpenSettings('providers'),
    onOpenHarnesses: () => callbacks.onOpenSettings('harnesses'),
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
    onEmpty: () => callbacks.onTerminalEmpty(),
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
      if (callbacks.isPanePreviewActive('secondary')) {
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
      if (callbacks.isPanePreviewActive('primary')) {
        void previewTabSession.resyncVisibility();
      }
    },
  });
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
  let focusPreviewAddressFn = (): void => undefined;
  const focusPreviewAddress = (): void => focusPreviewAddressFn();
  const setFocusPreviewAddress = (fn: () => void): void => {
    focusPreviewAddressFn = fn;
  };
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

  const recheckHarnesses = async (): Promise<void> => {
    await providerSession.probeHarnesses();
    await chatSession.refreshHarnesses();
  };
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

  const [engineLink, setEngineLink] = createSignal<EngineLinkStatus>('online');
  const engineReconnecting = () => engineLink() !== 'online';
  createEffect(
    () => engineReconnecting(),
    (reconnecting) => {
      callbacks.onEngineReconnectingChange(reconnecting);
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
  const settleRewindConfirm = (confirmed: boolean): void => {
    const req = pendingRewind();
    setPendingRewind(null);
    req?.resolve(confirmed);
  };
  const confirmRevertFile = (filePath: string) =>
    new Promise<boolean>((resolve) => {
      if (pendingRewind()) settleRewindConfirm(false);
      setPendingRewind({ filePath, resolve });
    });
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
    notifyDeleted: (title, undo, closed) => {
      spawnToast(
        'info',
        title.trim()
          ? i18n.t('chat.threads.deleted', { title: title.trim() })
          : i18n.t('chat.threads.deletedUntitled'),
        i18n.t('chat.threads.deleteUndo'),
        undo,
        closed,
      );
      return true;
    },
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
    // The project's new-session drafts can't start a turn there any more: a blank Workspace draft opens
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

  const mockPreviewController = createMockPreviewController({
    ipc: chatIpc,
    getActiveThreadId: () => chatSession.activeThreadId(),
    onOpenInRightSplit: (url, title) => callbacks.onOpenBrowserPreview(url, title),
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
      callbacks.onOpenBrowserPreview(url, 'Preview');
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
      callbacks.onFocusTerminal(ptyId, target?.label);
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

  const activeSubagentRuns = (): readonly SubagentRunState[] =>
    subagentSession.runsForThread(chatSession.activeThreadId());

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

  // Notifications: the engine decides, this tells it which chats are on screen, plays the sound and shows the
  // notices that belong inside the app.
  const reportViewing = (threadIds: readonly string[], locale: ReturnType<typeof i18n.locale>) => {
    void appRpc
      .call('notifications.viewing', { threadIds: [...threadIds], locale })
      .catch(() => undefined);
  };
  // Side chat threads open in their own panes (the layout records them). Owned here so the viewing
  // report below tracks them from its first run.
  const [sideThreadIds, setSideThreadIds] = createSignal<readonly string[]>([]);
  const viewing = createMemo(() => {
    const active = chatSession.activeThreadId();
    const sides = sideThreadIds();
    return { ids: active ? [active, ...sides] : sides, locale: i18n.locale() };
  });
  createEffect(viewing, ({ ids, locale }) => reportViewing(ids, locale));
  onCleanup(
    appRpc.onReconnect(() => {
      const { ids, locale } = untrack(viewing);
      reportViewing(ids, locale);
    }),
  );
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
          callbacks.onOpenNotifiedChat(threadId),
        );
      } else spawnToast(tone, `${title}: ${body}`);
    }),
  );
  onCleanup(
    appRpc.on('notifications.open', ({ threadId }) => callbacks.onOpenNotifiedChat(threadId)),
  );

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

      return () => {
        cancelPreload?.();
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
    previewTabSession.dispose();
    secondaryPreviewTabSession.dispose();
  });

  const shortcutLabelFor = (id: UsagiiHotkeyId): string | undefined => {
    const overrides = hotkeySettings.customHotkeys();
    const binding = id in overrides ? overrides[id] : appHotkeys[id].hotkey;
    if (binding === null || binding === undefined) return undefined;
    return formatForDisplay(binding);
  };

  return {
    i18n,
    appRpc,
    appSettings,
    appearanceSession,
    chatIpc,
    chatSession,
    chatProject,
    distroOf,
    draftTarget,
    inlineShell,
    workspaceIpc,
    workspaceSession,
    importOpen,
    setImportOpen,
    importSession,
    newestImported,
    openImport,
    parallelSession,
    providerSession,
    composerModels,
    automationSession,
    contextSession,
    optionalToolsIpc,
    previewIpc,
    previewSession,
    terminalProfiles,
    terminalDemo,
    terminalSessions,
    terminalT,
    browserSettings,
    subagentSettings,
    usageRailSettings,
    hotkeySettings,
    projectSettingsIpc,
    threadTitleSettings,
    reloadSettings,
    loadSettings,
    clipboardError,
    sessionRecap,
    profileSession,
    accountUsage,
    railUsageMeters,
    subagentSession,
    subagentDispatchIpc,
    watchDispatchApprovals,
    repoRoles,
    chatPlace,
    instructionTags,
    previewTabSession,
    secondaryPreviewTabSession,
    previewSessionForPane,
    browserTabsLoaded,
    previewHistory,
    browserControl,
    browserAnnotator,
    previewFindOpen,
    setPreviewFindOpen,
    focusPreviewAddress,
    setFocusPreviewAddress,
    sideThreadIds,
    setSideThreadIds,
    resolved,
    recheckHarnesses,
    harnessInstalls,
    engineLink,
    engineReconnecting,
    pendingRewind,
    confirmRevertFile,
    settleRewindConfirm,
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
    devServerStore,
    activeSubagentRuns,
    handleAbortSubagent,
    handleRetrySubagent,
    sessionSubagents,
    shortcutLabelFor,
  };
}

export type ShellSessions = ReturnType<typeof createShellSessions>;
