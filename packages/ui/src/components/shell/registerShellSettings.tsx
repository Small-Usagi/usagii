/**
 * Settings hub state, unsaved-changes leave guard, and `SettingsRegistry` builder.
 *
 * Registers all 21 lazy-loaded Settings pages under their semantic groups, manages active section
 * navigation, and coordinates the leave guard and idle settings-page preloading.
 *
 * @consumers `AppShell.tsx`, `registerShellModals.tsx`
 */
import { chatPermission } from '@usagii/shared';
import { createEffect, createSignal, Show } from 'solid-js';
import type { DesktopSettingsPort } from '../../lib/desktop-settings';
import type { DirectoryPickerFn, FilePickerFn } from '../../lib/file-picker';
import { createProjectSettings } from '../../lib/project-settings';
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
} from '../../pages/settings/lazy-pages';
import { harnessInstalled } from '../../pages/settings/providers/provider-data';
import type { IndexLeaveGuardApi } from '../../primitives';
import {
  AiProgramming,
  Bell,
  BookOpen,
  Bot,
  CloudServer,
  Configuration,
  Gauge,
  Globe,
  Info,
  InstallingUpdates,
  Keyboard,
  Layers,
  LayoutGrid,
  McpServer,
  Monitor,
  Palette,
  ProjectFolder,
  Puzzle,
  Robot,
  User,
  Zsh,
} from '../../primitives/icon';
import { createSettingsRegistry, usageMeterRegistry } from '../../registries';
import { APP_HOTKEY_I18N, APP_HOTKEY_IDS } from '../../registries/appHotkeys';
import type { ShellSessions } from './createShellSessions';

export type SettingsTab =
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

export interface PendingSettingsLeave {
  readonly proceed: () => void;
  readonly saveAndProceed?: () => Promise<boolean>;
}

export interface RegisterShellSettingsArgs {
  readonly pickFile: FilePickerFn;
  readonly pickDirectory?: DirectoryPickerFn;
  readonly desktopSettings?: DesktopSettingsPort;
  readonly sessions: ShellSessions;
  readonly openTerminalForCommand: (command: string, distro?: string) => void;
}

export function registerShellSettings(args: RegisterShellSettingsArgs) {
  const { sessions } = args;
  const {
    i18n,
    appearanceSession,
    chatIpc,
    chatSession,
    workspaceSession,
    providerSession,
    contextSession,
    optionalToolsIpc,
    previewIpc,
    browserSettings,
    subagentSettings,
    usageRailSettings,
    hotkeySettings,
    projectSettingsIpc,
    threadTitleSettings,
    reloadSettings,
    profileSession,
    accountUsage,
    repoRoles,
    resolved,
    recheckHarnesses,
    harnessInstalls,
  } = sessions;

  const [settingsOpen, setSettingsOpen] = createSignal(false);
  const [settingsTab, setSettingsTab] = createSignal<SettingsTab>('general');
  const [pendingProviderId, setPendingProviderId] = createSignal<string | null>(null);
  const [startNewProfile, setStartNewProfile] = createSignal(false);
  // Unsaved-changes guard for the Settings hub: the host hands us its check, and a pending leave shows the confirm.
  let settingsGuard: IndexLeaveGuardApi | undefined;
  const setSettingsGuard = (api: IndexLeaveGuardApi | undefined): void => {
    settingsGuard = api;
  };
  const [pendingLeave, setPendingLeave] = createSignal<PendingSettingsLeave | null>(null);
  const [leaveSaving, setLeaveSaving] = createSignal(false);

  // An installer or sign-in ran in the terminal, so what Settings knew may be out of date when it opens again.
  let harnessCommandRan = false;
  createEffect(settingsOpen, (open) => {
    if (open && harnessCommandRan) void recheckHarnesses();
  });
  createEffect(
    () => settingsOpen() && settingsTab() === 'harnesses',
    (shown) => {
      if (shown) void harnessInstalls.load();
    },
  );
  // The page on screen loads first; the others follow one by one while the app is idle.
  createEffect(settingsOpen, (open) => (open ? preloadSettingsPages() : undefined));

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
  const openProviderPage = (providerId: string): void => {
    setPendingProviderId(providerId);
    setSettingsTab('providers');
  };
  const runHarnessCommandInTerminal = (command: string, distro?: string): void => {
    harnessCommandRan = true;
    leaveSettings(() => {
      setSettingsOpen(false);
      args.openTerminalForCommand(command, distro);
    });
  };

  // "Create and switch" ends where the new profile signs in.
  createEffect(
    () => profileSession.open()?.id,
    (id) => {
      if (id !== undefined && profileSession.takeOpenProviders()) openSettingsOn('providers');
    },
  );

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
          desktop={args.desktopSettings}
          threadTitles={threadTitleSettings}
        />
      ),
      get entries() {
        return [
          ...(args.desktopSettings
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
              pickFile={args.pickFile}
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
          pickDirectory={args.pickDirectory}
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
      component: () => <PluginsPage pickDirectory={args.pickDirectory} />,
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
          pickDirectory={args.pickDirectory}
          pickFile={args.pickFile}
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

  return {
    settingsOpen,
    setSettingsOpen,
    settingsTab,
    setSettingsTab,
    startNewProfile,
    setStartNewProfile,
    pendingLeave,
    setPendingLeave,
    leaveSaving,
    setLeaveSaving,
    setSettingsGuard,
    leaveSettings,
    openSettingsOn,
    settingsRegistry,
  };
}

export type ShellSettingsController = ReturnType<typeof registerShellSettings>;
