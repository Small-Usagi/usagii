import type { JSX } from '@solidjs/web';
import { createMemo, Loading, Show } from 'solid-js';
import { ChatDetailContext } from './components/chat/chat-detail';
import { PrimitiveI18nProvider } from './components/primitives';
import { GlobalGlassTooltip } from './components/primitives/shared';
import { AppShellHotkeys } from './components/shell/AppShellHotkeys';
import {
  CHAT_SHARE_MAX,
  CHAT_SHARE_MIN,
  createShellLayout,
  type ShellLayout,
} from './components/shell/createShellLayout';
import { createShellSessions } from './components/shell/createShellSessions';
import { LazyBrowserTabStrip, LazyExplorerHeaderActions } from './components/shell/lazyShellViews';
import {
  registerShellModals,
  type ShellModalsController,
} from './components/shell/registerShellModals';
import { registerShellPanes } from './components/shell/registerShellPanes';
import {
  registerShellSettings,
  type ShellSettingsController,
} from './components/shell/registerShellSettings';
import { ShellRail } from './components/shell/ShellRail';
import { ShellTitlebar } from './components/shell/ShellTitlebar';
import { ProfileNotes } from './features/profiles/ProfileSwitcher';
import type { SupportedLocale } from './i18n/types';
import type { AhpClientPort } from './lib/ahp-client';
import type { AppCloseHooks } from './lib/app-close';
import { type AppRpc, AppRpcContext } from './lib/app-rpc';
import { AppSettingsContext } from './lib/app-settings';
import type { DesktopSettingsPort } from './lib/desktop-settings';
import type { DetachedPaneIpcPort } from './lib/detached-pane';
import type {
  AutomationSessionIpc,
  ChatSessionIpc,
  ContextSessionIpc,
  OptionalToolsSessionIpc,
  ParallelSessionIpc,
  ProviderSessionIpc,
  QualificationSessionIpc,
  WorkspaceSessionIpc,
} from './lib/engine-ipc';
import type { DirectoryPickerFn, FilePickerFn } from './lib/file-picker';
import type { ShellIpcInput } from './lib/noop-ipc';
import type { PreviewIpcPort } from './lib/preview-ipc';
import { ProfileSessionContext } from './lib/profile-session';
import type { PendingThreadDeleteStore } from './lib/undoable-thread-delete';
import {
  type LayoutStoragePort,
  TERMINAL_HEIGHT_MAX_PX,
  TERMINAL_HEIGHT_MIN_PX,
} from './lib/workspace-layout';
import { MAIN_PANE_UNSUPPORTED_KINDS, SPAWN_MENU_HIDDEN_KINDS } from './lib/workspace-panes';
import {
  BottomDrawerHost,
  ChromeIconButton,
  GlassToastHost,
  MAX_RIGHT_PANES,
  ModalHost,
  PaneContainer,
  PRIMARY_PANE_POLICY,
  RightSplitHost,
  SecondaryDrawerHost,
  WorkspaceDragOverlay,
  WorkspaceShell,
} from './primitives';
import { HotkeysProvider } from './primitives/hotkeys';
import { CollapsePane, Columns2, ExpandPane, PanelLeft } from './primitives/icon';
import { appHotkeys } from './registries/appHotkeys';
import type { MediaQueryPort } from './theme/media-queries';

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

/** Owns the single theme controller, appearance, chat, workspace, providers and preview sessions for every view. */
export function AppShell(props: AppShellProps): JSX.Element {
  let shellLayoutRef: ShellLayout | undefined;
  let settingsRef: ShellSettingsController | undefined;
  let modalsRef: ShellModalsController | undefined;

  const sessions = createShellSessions(props, {
    isPanePreviewActive: (paneId) => shellLayoutRef?.isPanePreviewActive(paneId) ?? false,
    onTerminalEmpty: () => shellLayoutRef?.layout.setTerminalOpen(false),
    onOpenSettings: (tab) => settingsRef?.openSettingsOn(tab),
    onOpenBrowserPreview: (url, title) => shellLayoutRef?.openMockPreviewInRightSplit(url, title),
    onFocusTerminal: (ptyId, label) => shellLayoutRef?.focusTerminalPty(ptyId, label),
    onOpenNotifiedChat: (threadId) => shellLayoutRef?.openNotifiedChat(threadId),
    onEngineReconnectingChange: (reconnecting) => {
      if (reconnecting) modalsRef?.setCommandPaletteOpen(false);
    },
    sideThreadIds: () => shellLayoutRef?.sideThreadIds() ?? [],
  });

  const shellLayout = createShellLayout({
    props,
    sessions,
    leaveSettingsAndClose: (then) => {
      settingsRef?.leaveSettings(() => {
        settingsRef?.setSettingsOpen(false);
        then();
      });
    },
  });
  shellLayoutRef = shellLayout;

  const settings = registerShellSettings({
    pickFile: props.pickFile,
    pickDirectory: props.pickDirectory,
    desktopSettings: props.desktopSettings,
    sessions,
    openTerminalForCommand: shellLayout.openTerminalForCommand,
  });
  settingsRef = settings;

  const panes = registerShellPanes({
    ipc: props.ipc,
    workspaceIpc: props.workspaceIpc,
    pickFile: props.pickFile,
    pickDirectory: props.pickDirectory,
    sessions,
    shellLayout,
  });

  const modals = registerShellModals({
    sessions,
    shellLayout,
    settings,
    rightPaneRegistry: panes.shellRightPaneRegistry,
  });
  modalsRef = modals;

  const { i18n } = sessions;
  const { layout, bottomDrawer, workspaceDrag } = shellLayout;

  const previewTabStripLabels = createMemo(() => ({
    tabList: i18n.t('preview.browser.tabList'),
    newTab: i18n.t('preview.browser.newTab'),
    closeTab: (title: string) => i18n.t('preview.browser.closeTab', { title }),
    loading: i18n.t('preview.browser.loading'),
    untitled: i18n.t('shell.view.browser'),
  }));

  return (
    <AppRpcContext value={sessions.appRpc}>
      <ProfileSessionContext value={sessions.profileSession}>
        <AppSettingsContext value={sessions.appSettings}>
          <PrimitiveI18nProvider i18n={i18n}>
            <ChatDetailContext value={() => sessions.appearanceSession.state().settings}>
              <HotkeysProvider
                appHotkeys={appHotkeys}
                customHotkeys={sessions.hotkeySettings.customHotkeys()}
                onCustomHotkeysChange={(next) => {
                  sessions.hotkeySettings.saveOverrides(next);
                }}
              >
                <AppShellHotkeys
                  engineReconnecting={sessions.engineReconnecting}
                  onToggleCommandPalette={() => modals.setCommandPaletteOpen((open) => !open)}
                  onOpenSettings={() => settings.setSettingsOpen(true)}
                  onNewThread={() => {
                    void sessions.chatSession.createAndOpenThread('New session');
                  }}
                  onToggleSidebar={() => layout.toggleLeft()}
                  onToggleTerminal={() => shellLayout.handleToggleTerminalButton()}
                  onToggleInspector={shellLayout.toggleSidePanes}
                  onToggleSplit={() => {
                    shellLayout.setRightPanesCollapsed(false);
                    layout.toggleSplit();
                  }}
                  onToggleSplitExpand={shellLayout.toggleSplitExpand}
                  isBrowserActive={() =>
                    shellLayout.visibleRightPanes().length > 0 &&
                    shellLayout.isActivePreviewTabVisible()
                  }
                  ownsNewTabKey={(target) =>
                    target instanceof Element &&
                    Boolean(target.closest('[data-split-tab="preview"]'))
                  }
                  isRelayedKey={shellLayout.browserShortcuts.isRelaying}
                  previewSession={shellLayout.shortcutPreviewSession}
                  onBrowserFocusAddress={sessions.focusPreviewAddress}
                  onBrowserOpenFind={() => sessions.setPreviewFindOpen(true)}
                  onBrowserCloseFind={() => sessions.setPreviewFindOpen(false)}
                  isBrowserFindOpen={sessions.previewFindOpen}
                />
                <WorkspaceShell
                  canvasClass="rounded-panel"
                  drawerRevealPx={shellLayout.sidebarOpen() ? shellLayout.leftWidthPx() : 0}
                  stageRef={shellLayout.stageRef}
                  topBar={
                    <ShellTitlebar
                      i18n={i18n}
                      sidebarOpen={shellLayout.sidebarOpen()}
                      onToggleSidebar={() => layout.setLeftOpen(!shellLayout.sidebarOpen())}
                      terminalOpen={bottomDrawer.open()}
                      onToggleTerminal={shellLayout.handleToggleTerminalButton}
                      gitChangesVisible={shellLayout.gitChangesVisible()}
                      onShowGitChanges={shellLayout.showGitChangesPane}
                      rightPanesVisible={shellLayout.visibleRightPanes().length > 0}
                      onToggleSidePanes={shellLayout.toggleSidePanes}
                      shortcutLabelFor={sessions.shortcutLabelFor}
                      devServerStore={sessions.devServerStore}
                      chatSession={sessions.chatSession}
                      workspaceSession={sessions.workspaceSession}
                      subagents={sessions.sessionSubagents()}
                      onOpenGit={() => shellLayout.openSplitPane('git')}
                      onFocusSubagent={() => shellLayout.openDrawer('threads')}
                      subagentRuns={sessions.activeSubagentRuns()}
                      subagentProfiles={sessions.subagentSettings.settings().profiles}
                      activeSubagentSideChatId={shellLayout.activeSubagentSideChatId()}
                      onOpenSubagentSideChat={shellLayout.openSubagentSideChat}
                      onAbortSubagent={sessions.handleAbortSubagent}
                      onRetrySubagent={sessions.handleRetrySubagent}
                      onOpenUpdates={() => settings.openSettingsOn('recovery')}
                    />
                  }
                  mainDataChatPane
                  splitFocused={shellLayout.isSplitExpanded()}
                  splitOpen={shellLayout.visibleRightPanes().length > 0}
                  resizing={shellLayout.resizing()}
                  mainStyle={shellLayout.chatStyle()}
                  rail={
                    <ShellRail
                      i18n={i18n}
                      drawerRegistry={panes.shellDrawerRegistry}
                      drawerPanel={shellLayout.drawerPanel()}
                      drawerOpen={shellLayout.sidebarOpen()}
                      onOpenDrawer={shellLayout.openDrawer}
                      railUsageMeters={sessions.railUsageMeters}
                      profileSession={sessions.profileSession}
                      settingsOpen={settings.settingsOpen()}
                      onOpenUsageSettings={() => settings.openSettingsOn('usage')}
                      onNewProfile={() => {
                        settings.setStartNewProfile(true);
                        settings.openSettingsOn('profiles');
                      }}
                      onManageProfiles={() => settings.openSettingsOn('profiles')}
                      onToggleSettings={() => {
                        if (settings.settingsOpen()) {
                          settings.leaveSettings(() => settings.setSettingsOpen(false));
                        } else {
                          settings.openSettingsOn('general');
                        }
                      }}
                    />
                  }
                  drawer={
                    <SecondaryDrawerHost
                      open={shellLayout.sidebarOpen()}
                      activeDrawerId={shellLayout.drawerPanel()}
                      registry={panes.shellDrawerRegistry}
                      widthPx={shellLayout.leftWidthPx()}
                      hideCloseButton
                      closeLabel={i18n.t(
                        shellLayout.sidebarOpen() ? 'shell.sidebar.close' : 'shell.sidebar.open',
                      )}
                      closeTitle={i18n.t(
                        shellLayout.sidebarOpen() ? 'shell.sidebar.close' : 'shell.sidebar.open',
                      )}
                      closeIcon={() => (
                        <PanelLeft class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
                      )}
                      resizeLabel={i18n.t('shell.layout.resizeLeft')}
                      headerActions={
                        <>
                          <Show when={shellLayout.drawerPanel() === 'explorer'}>
                            <Loading fallback={null}>
                              <LazyExplorerHeaderActions session={sessions.workspaceSession} />
                            </Loading>
                          </Show>
                          <Show when={shellLayout.drawerPanel() === 'git'}>
                            <ChromeIconButton
                              variant="toolbar"
                              ariaLabel={i18n.t('shell.split.open')}
                              title={i18n.t('shell.split.open')}
                              onClick={() => {
                                if (shellLayout.drawerPanel() === 'git') {
                                  shellLayout.setRightPanesCollapsed(false);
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
                      onDragStateChange={shellLayout.setResizing}
                    />
                  }
                  main={
                    <>
                      <ProfileNotes session={sessions.profileSession} />
                      <PaneContainer
                        pane={shellLayout.mainPaneState()}
                        registry={panes.shellPaneRegistry}
                        policy={{
                          ...PRIMARY_PANE_POLICY,
                          canSplit: shellLayout.visibleRightPanes().length < MAX_RIGHT_PANES,
                        }}
                        focused={shellLayout.activePaneId() === 'main'}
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
                        onSelectTab={shellLayout.handleSelectMainTab}
                        onCloseTab={shellLayout.handleCloseMainTab}
                        onSpawnTab={shellLayout.handleSpawnMainTab}
                        onSplitRight={shellLayout.handleSplitMainRight}
                        onDetachTab={
                          shellLayout.detachEnabled() ? shellLayout.handleDetachTab : undefined
                        }
                        onDetachPane={
                          shellLayout.detachEnabled() ? shellLayout.handleDetachPane : undefined
                        }
                        onFocusPane={shellLayout.setActivePaneId}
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
                          const h = shellLayout.mainStageHeightPx();
                          return h
                            ? Math.max(TERMINAL_HEIGHT_MIN_PX, Math.round(h * 0.65))
                            : TERMINAL_HEIGHT_MAX_PX;
                        })()}
                        registry={panes.shellBottomPaneRegistry}
                        focused={shellLayout.activePaneId() === 'bottom'}
                        contentInert={shellLayout.resizing()}
                        ariaLabel={i18n.t('git.terminal.toggle')}
                        resizeLabel={i18n.t('shell.layout.resizeTerminal')}
                        closeTabLabel={i18n.t('primitive.close')}
                        addLabel={i18n.t('shell.split.newTabChip')}
                        onSelectTab={(tabId) => {
                          bottomDrawer.selectTab(tabId);
                          shellLayout.setActivePaneId('bottom');
                        }}
                        onCloseTab={(tabId) => {
                          bottomDrawer.closeTab(tabId);
                          layout.setTerminalOpen(bottomDrawer.open());
                        }}
                        onSpawnTab={(kind) => {
                          bottomDrawer.spawnTab(kind);
                          shellLayout.setActivePaneId('bottom');
                        }}
                        onFocusPane={shellLayout.setActivePaneId}
                        onTabPointerDown={(paneId, tabId, event) =>
                          workspaceDrag.startPointerDrag(
                            { type: 'tab', tabId, sourcePaneId: paneId },
                            event,
                          )
                        }
                        onResizeHeight={(next, commit) =>
                          bottomDrawer.resizeHeight(next, commit, shellLayout.mainStageHeightPx())
                        }
                        onResetHeight={() => bottomDrawer.resetHeight()}
                        onDragStateChange={shellLayout.setResizing}
                      />
                    </>
                  }
                  rightSplit={
                    <RightSplitHost
                      panes={shellLayout.browserLabeledPanes()}
                      registry={panes.shellRightPaneRegistry}
                      activePaneId={shellLayout.activePaneId()}
                      contentInert={shellLayout.resizing()}
                      overlay={shellLayout.narrowWindow()}
                      expanded={shellLayout.isSplitExpanded()}
                      containerFlexGrow={shellLayout.rightContainerFlexGrow()}
                      onRevealActiveChange={shellLayout.setRightPaneRevealing}
                      paneAriaLabel={i18n.t('shell.split.label')}
                      paneClass="rounded-panel border border-solid border-border-subtle bg-bg-canvas"
                      hideSingleTabKind={
                        sessions.previewTabSession.tabs().length > 0 ||
                        sessions.secondaryPreviewTabSession.tabs().length > 0
                          ? 'preview'
                          : undefined
                      }
                      closeTabLabel={i18n.t('primitive.close')}
                      moreLabel={i18n.t('shell.split.more')}
                      addLabel={i18n.t('shell.split.newTabChip')}
                      closePaneLabel={i18n.t('shell.split.closePane')}
                      primarySplitter={{
                        ariaLabel: i18n.t('shell.layout.resizeSplit'),
                        value: shellLayout.chatShare(),
                        min: CHAT_SHARE_MIN,
                        max: CHAT_SHARE_MAX,
                        step: 0.02,
                        shiftStep: 0.1,
                        onChange: shellLayout.setMainColumnShare,
                        onReset: shellLayout.resetColumnShare,
                        resolvePointerValue: shellLayout.chatShareAt,
                      }}
                      onSelectTab={(paneId, tabId) => {
                        shellLayout.setActivePaneId(paneId);
                        shellLayout.handleSelectRightTab(paneId, tabId);
                      }}
                      onCloseTab={shellLayout.handleCloseRightTab}
                      onClosePane={shellLayout.closeRightPane}
                      onSpawnTab={shellLayout.handleSpawnRightTab}
                      onSplitRight={(fromPaneId) => shellLayout.handleSplitRightPane(fromPaneId)}
                      detachTabLabel={i18n.t('shell.split.detachTab')}
                      detachPaneLabel={i18n.t('shell.split.detachPane')}
                      onDetachTab={
                        shellLayout.detachEnabled() ? shellLayout.handleDetachTab : undefined
                      }
                      onDetachPane={
                        shellLayout.detachEnabled() ? shellLayout.handleDetachPane : undefined
                      }
                      onFocusPane={shellLayout.setActivePaneId}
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
                        const paneSession = sessions.previewSessionForPane(pane.id);
                        if (
                          activeTab?.kind !== 'preview' ||
                          pane.tabs.length !== 1 ||
                          paneSession.tabs().length === 0
                        ) {
                          return undefined;
                        }
                        return (
                          <Loading fallback={null}>
                            <LazyBrowserTabStrip
                              session={paneSession}
                              labels={previewTabStripLabels()}
                              embedded
                              hideNewTabButton
                            />
                          </Loading>
                        );
                      }}
                      onResizePane={shellLayout.resizeExtraRightPane}
                      onResetPaneSize={shellLayout.resetExtraRightPaneSize}
                      onDragStateChange={shellLayout.setResizing}
                      renderPaneTrailing={(pane, activeTab) => {
                        const isPrimary = shellLayout.isPrimaryPane(pane.id);
                        const activeKind = activeTab?.kind;
                        const canDockLeft = isPrimary && activeKind === 'git';
                        const canExpand = isPrimary && !shellLayout.narrowWindow();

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
                                  shellLayout.splitExpanded()
                                    ? i18n.t('shell.split.collapse')
                                    : i18n.t('shell.split.expand')
                                }
                                aria-pressed={shellLayout.splitExpanded() ? 'true' : 'false'}
                                title={
                                  shellLayout.splitExpanded()
                                    ? i18n.t('shell.split.collapse')
                                    : i18n.t('shell.split.expand')
                                }
                                data-shortcut={sessions.shortcutLabelFor(
                                  'layout.toggleSplitExpand',
                                )}
                                onClick={() => shellLayout.toggleSplitExpand()}
                                class="ura-pane-bar-btn inline-flex items-center justify-center rounded-pill border-0 bg-transparent text-fg-secondary hover:text-fg-primary hover:bg-element-fill-hover aria-pressed:bg-element-fill-selected aria-pressed:text-fg-primary transition-colors duration-fast cursor-pointer shrink-0 focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring"
                              >
                                <Show
                                  when={shellLayout.splitExpanded()}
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
                        stack={modals.modalStack()}
                        registry={modals.shellModalRegistry}
                        closeLabel={i18n.t('primitive.close')}
                        onClose={modals.handleCloseModal}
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
