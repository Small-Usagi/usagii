/**
 * Shell modal registry and modal stack controller.
 *
 * Registers every shell-level modal (`command-palette`, `settings-hub`, `confirm-gate`,
 * `github-attach`, `import-chats`, `confirm-rewind`, `run-commands`, `profile-busy`,
 * `engine-reconnecting`)
 * with stable reference-keyed stack entries for `<ModalHost />`.
 *
 * @consumers `AppShell.tsx`
 */
import { Dynamic } from '@solidjs/web';
import { createSignal, Loading, Show } from 'solid-js';
import { CommandApprovalDialog } from '../../features/composer/CommandApprovalDialog';
import { InstructionTagsContext } from '../../features/composer/instruction-tags';
import { BusySwitchActions, busySwitchText } from '../../features/profiles/ProfileSwitcher';
import { answerCommandApproval, commandApproval } from '../../lib/command-runner';
import { closeGithubAttach, githubAttachRequest } from '../../lib/github-attach';
import { importHeading } from '../../lib/import-session';
import { HarnessModelsContext } from '../../pages/settings/shared/harness-models-context';
import { ListSkeleton } from '../../pages/settings/shared/Skeletons';
import { IndexTabsHost, MAX_RIGHT_PANES } from '../../primitives';
import { Button } from '../../primitives/controls/Button';
import { createModalRegistry, type RightPaneRegistry } from '../../registries';
import { RewindDialog, rewindPromptLine } from '../chat/rewind/RewindDialog';
import type { ShellLayout } from './createShellLayout';
import type { ShellSessions } from './createShellSessions';
import {
  LazyCommandPalette,
  LazyGithubAttach,
  LazyImportDialog,
  LazySettingsScope,
} from './lazyShellViews';
import type { ShellSettingsController } from './registerShellSettings';
import type { SettingsTab } from './settings-tabs';

// Stable entries: ModalHost keys its stack by reference, so a fresh object would remount Settings (and drop the
// very draft the confirm protects) whenever the confirm opens or closes.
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
const RUN_COMMANDS_ENTRY = { instanceId: 'run-commands', modalId: 'run-commands' } as const;
// Shell watchdog restarting a crashed engine: block the UI (non-dismissible) until it is back.
const ENGINE_RECONNECTING_ENTRY = {
  instanceId: 'engine-reconnecting',
  modalId: 'engine-reconnecting',
} as const;
/** The answer to "revert this file?": only its presence counts. */
const REVERT_FILE = { scope: 'code', restorePrompt: false, messages: 0 } as const;
const PROFILE_BUSY_ENTRY = { instanceId: 'profile-busy', modalId: 'profile-busy' } as const;

export interface RegisterShellModalsArgs {
  readonly sessions: ShellSessions;
  readonly shellLayout: ShellLayout;
  readonly settings: ShellSettingsController;
  readonly rightPaneRegistry: RightPaneRegistry;
}

export function registerShellModals(args: RegisterShellModalsArgs) {
  const { sessions, shellLayout, settings, rightPaneRegistry } = args;
  const {
    i18n,
    appRpc,
    appearanceSession,
    chatSession,
    workspaceSession,
    importOpen,
    setImportOpen,
    importSession,
    newestImported,
    composerModels,
    contextSession,
    previewIpc,
    loadSettings,
    profileSession,
    chatPlace,
    instructionTags,
    engineLink,
    engineReconnecting,
    pendingRewind,
    settleRewindConfirm,
    handleCreateProjectThread,
  } = sessions;

  const { rightPanes, splitRightFromPalette, handleToggleTerminalButton, selectThreadInMain } =
    shellLayout;

  const {
    settingsOpen,
    setSettingsOpen,
    settingsTab,
    setSettingsTab,
    pendingLeave,
    setPendingLeave,
    leaveSaving,
    setLeaveSaving,
    setSettingsGuard,
    leaveSettings,
    openSettingsOn,
    settingsRegistry,
  } = settings;

  const [commandPaletteOpen, setCommandPaletteOpen] = createSignal(false);

  const revertedFile = (): string | undefined => {
    const asked = pendingRewind();
    return asked && 'filePath' in asked ? asked.filePath : undefined;
  };
  const rewindQuestion = () => {
    const asked = pendingRewind();
    return asked && 'turnId' in asked ? asked : null;
  };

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
              splitPanes: rightPaneRegistry
                .list()
                .filter((entry) => entry.kind !== 'new-tab')
                .map((entry) => ({
                  id: entry.kind,
                  label: entry.label,
                })),
              onSplitRight: splitRightFromPalette,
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
              onCompactContext:
                chatSession.activeThreadId() &&
                (sessions.appSettings.setting('commands').value().enabled.compact ?? true)
                  ? () => {
                      const threadId = chatSession.activeThreadId();
                      if (threadId) void contextSession.compactThread(threadId);
                    }
                  : undefined,
              onStopAll: () =>
                void appRpc.call('computer.stopEverything', {}).catch(() => undefined),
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
              pageTool={() => (
                <Loading fallback={null}>
                  <LazySettingsScope page={settingsTab()} onSharedAgain={loadSettings} />
                </Loading>
              )}
              onChange={(id) => setSettingsTab(id)}
              confirmLeave={(proceed, saveAndProceed) =>
                setPendingLeave({ proceed, saveAndProceed })
              }
              leaveGuardRef={setSettingsGuard}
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
      component: (modalProps) => (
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
          <Button variant="secondary" disabled={leaveSaving()} onClick={() => modalProps.onClose()}>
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
                      else modalProps.onClose();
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
        return i18n.t(revertedFile() ? 'git.file.revert' : 'chat.rewind.confirmTitle');
      },
      get description() {
        const file = revertedFile();
        if (file) return i18n.t('git.file.confirmRevert', { file });
        const line = rewindPromptLine(rewindQuestion()?.prompt ?? '');
        return line ? `“${line}”` : undefined;
      },
      size: 'sm',
      dismissible: true,
      component: (modalProps) => (
        <Show
          when={rewindQuestion()}
          fallback={
            <div class="flex justify-end gap-2 pt-2">
              <Button variant="secondary" onClick={() => modalProps.onClose()}>
                {i18n.t('chat.rewind.cancel')}
              </Button>
              <Button variant="destructive" onClick={() => settleRewindConfirm(REVERT_FILE)}>
                {i18n.t('git.file.revert')}
              </Button>
            </div>
          }
        >
          {(question) => <RewindDialog question={question()} onAnswer={settleRewindConfirm} />}
        </Show>
      ),
    },
    {
      id: 'run-commands',
      get title() {
        return i18n.t('slash.run.title');
      },
      get description() {
        return i18n.t('slash.run.description', { name: commandApproval()?.name ?? '' });
      },
      size: 'md',
      dismissible: true,
      component: () => (
        <CommandApprovalDialog
          commands={commandApproval()?.commands ?? []}
          onAnswer={answerCommandApproval}
        />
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

  const modalStack = () => [
    ...(commandPaletteOpen() ? [COMMAND_PALETTE_ENTRY] : []),
    ...(settingsOpen() ? [SETTINGS_MODAL_ENTRY] : []),
    ...(importOpen() ? [IMPORT_ENTRY] : []),
    ...(githubAttachRequest() ? [GITHUB_ENTRY] : []),
    ...(settingsOpen() && pendingLeave() !== null ? [CONFIRM_LEAVE_ENTRY] : []),
    ...(pendingRewind() !== null ? [CONFIRM_REWIND_ENTRY] : []),
    ...(commandApproval() ? [RUN_COMMANDS_ENTRY] : []),
    ...(profileSession.busy() ? [PROFILE_BUSY_ENTRY] : []),
    ...(engineReconnecting() ? [ENGINE_RECONNECTING_ENTRY] : []),
  ];

  const handleCloseModal = (instanceId: string): void => {
    if (instanceId === 'command-palette') setCommandPaletteOpen(false);
    else if (instanceId === 'import-chats') setImportOpen(false);
    else if (instanceId === 'github-attach') closeGithubAttach();
    else if (instanceId === 'confirm-rewind') settleRewindConfirm(null);
    else if (instanceId === 'run-commands') answerCommandApproval(false);
    else if (instanceId === 'profile-busy') profileSession.closeBusy();
    else if (instanceId === 'confirm-leave') setPendingLeave(null);
    else leaveSettings(() => setSettingsOpen(false));
  };

  return {
    commandPaletteOpen,
    setCommandPaletteOpen,
    shellModalRegistry,
    modalStack,
    handleCloseModal,
  };
}

export type ShellModalsController = ReturnType<typeof registerShellModals>;
