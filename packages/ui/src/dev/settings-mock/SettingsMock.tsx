/**
 * Settings redesign mock, served by the UI Vite dev server at `?dev=settings`. Renders the real `ModalShell` +
 * `IndexTabsHost` with the real tokens and primitives over mock state, so the look matches the app exactly.
 * Dev-only; never bundled into production (gated by `import.meta.env.DEV` in `index.tsx`).
 */
import { createEffect, createMemo, createSignal, Match, Show, Switch } from 'solid-js';
import { Button } from '../../components/primitives';
import { PrimitiveI18nProvider } from '../../components/primitives/shared';
import { createI18n } from '../../i18n/catalog';
import { createHotkeySettings } from '../../lib/hotkey-settings';
import { KeybindingsSettingsPanel } from '../../pages/KeybindingsSettingsPanel';
import { HotkeysProvider } from '../../primitives/hotkeys';
import {
  Bell,
  Bot,
  Gauge,
  Globe,
  Keyboard,
  Layers,
  LayoutGrid,
  Lock,
  Monitor,
  Palette,
  Plug,
  ProjectFolder,
  Puzzle,
  type Settings,
  Settings05,
  ShieldCheck,
  Sparkles,
  SquareTerminal,
  Terminal,
  Workflow,
  Wrench,
} from '../../primitives/icon';
import { ModalShell } from '../../primitives/modal/ModalShell';
import { type IndexTab, IndexTabsHost } from '../../primitives/tabs';
import { appHotkeys } from '../../registries/appHotkeys';
import { AgentsPage } from './AgentsPage';
import { AppearancePage } from './AppearancePage';
import { createAgentMock } from './agent-mock';
import { BrowserPage, createBrowserMock } from './BrowserPage';
import { CommandsPage, createCommandMock } from './CommandsPage';
import { ComputerPage, createComputerMock } from './ComputerPage';
import { ContextPage, contextTokensSaved, createContextMock } from './ContextPage';
import { GeneralPage } from './GeneralPage';
import { HarnessesPage } from './HarnessesPage';
import { createHarnessMock } from './harness-mock';
import { IntegrationsPage } from './IntegrationsPage';
import type { ResolvedMode } from './LivePreview';
import { McpPage } from './McpPage';
import { createIntegrationsMock, createMcpMock } from './mcp-mock';
import { createMockSettings, MOCK_PARAMS, themeById } from './mock-state';
import { createNotificationMock, NotificationsPage } from './NotificationsPage';
import { createPasswordMock, PasswordsPage } from './PasswordsPage';
import { createPluginMock, PluginsPage } from './PluginsPage';
import { createProjectMock, ProjectPage } from './ProjectPage';
import { ProvidersPage } from './ProvidersPage';
import { createProviderMock } from './provider-mock';
import { createRecoveryMock, RecoveryPage } from './RecoveryPage';
import { createSkillMock, SkillsPage } from './SkillsPage';
import { SubagentsPage } from './SubagentsPage';
import { createSubagentMock } from './subagent-mock';
import { createUsageMock, UsagePage } from './UsagePage';

const ic = (Glyph: typeof Settings) => () => (
  <Glyph class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
);

const G = {
  app: { id: 'app', label: 'App' },
  workspace: { id: 'workspace', label: 'Workspace' },
  ai: { id: 'ai', label: 'AI & orchestration' },
  extensions: { id: 'extensions', label: 'Extensions' },
  system: { id: 'system', label: 'System' },
};

const TABS: readonly IndexTab[] = [
  {
    id: 'general',
    label: 'General',
    description: 'Startup, language, and how the chat reads and responds.',
    icon: ic(Settings05),
    group: G.app,
  },
  {
    id: 'notifications',
    label: 'Notifications',
    description: 'When Usagii gets your attention, and how.',
    icon: ic(Bell),
    group: G.app,
  },
  {
    id: 'keybindings',
    label: 'Keybindings',
    description: 'Click a shortcut, then press the new keys.',
    icon: ic(Keyboard),
    group: G.app,
  },
  {
    id: 'appearance',
    label: 'Appearance',
    description: 'Theme, fonts, layout, and accessibility options.',
    icon: ic(Palette),
    group: G.app,
  },
  {
    id: 'browser',
    label: 'Browser',
    description: 'The browser pane beside your chat, and the tools agents test with.',
    icon: ic(Globe),
    group: G.workspace,
  },
  {
    id: 'computer',
    label: 'Computer use',
    description: 'Let agents see and use other apps on this computer.',
    icon: ic(Monitor),
    group: G.workspace,
  },
  {
    id: 'passwords',
    label: 'Passwords',
    description: 'Let agents sign in to websites without seeing your password.',
    icon: ic(Lock),
    group: G.workspace,
  },
  {
    id: 'project',
    label: 'Project',
    description: 'Settings for one project. Anything you leave alone follows your app settings.',
    icon: ic(ProjectFolder),
    group: G.workspace,
  },
  {
    id: 'providers',
    label: 'Model providers',
    description: 'Where your models come from: subscriptions, API keys and your own servers.',
    icon: ic(Plug),
    group: G.ai,
  },
  {
    id: 'harnesses',
    label: 'Harnesses',
    description: 'The agent programs you work with.',
    icon: ic(Terminal),
    group: G.ai,
  },
  {
    id: 'context',
    label: 'Context & Cache',
    description: 'How much of a chat is sent to the model, and what that saves.',
    icon: ic(Layers),
    group: G.ai,
  },
  {
    id: 'agents',
    label: 'Agents',
    description: 'Who you work with. Pick one under the message box.',
    icon: ic(Bot),
    group: G.ai,
  },
  {
    id: 'subagents',
    label: 'Subagents',
    description: 'Helpers the main agent can hand smaller tasks to.',
    icon: ic(Workflow),
    group: G.ai,
  },
  {
    id: 'usage',
    label: 'Usage',
    description: 'What is left of your plans and credit, for accounts that report it.',
    icon: ic(Gauge),
    group: G.ai,
  },
  {
    id: 'integrations',
    label: 'Integrations',
    description: 'Sign in to services you use, so your agents can work with them.',
    icon: ic(LayoutGrid),
    group: G.extensions,
  },
  {
    id: 'mcp',
    label: 'MCP servers',
    description: 'Give your agents more tools with servers you add yourself.',
    icon: ic(Wrench),
    group: G.extensions,
  },
  {
    id: 'skills',
    label: 'Skills',
    description: 'Know-how your agents can use in any chat.',
    icon: ic(Sparkles),
    group: G.extensions,
  },
  {
    id: 'commands',
    label: 'Commands',
    description: 'Prompts you use often, sent with a slash.',
    icon: ic(SquareTerminal),
    group: G.extensions,
  },
  {
    id: 'plugins',
    label: 'Plugins',
    description: 'Add new abilities to Usagii itself.',
    icon: ic(Puzzle),
    group: G.extensions,
  },
  {
    id: 'qualification',
    label: 'Updates & Backup',
    description: 'Keep Usagii up to date, and your chats and settings safe.',
    icon: ic(ShieldCheck),
    group: G.system,
  },
];

const PALETTE_VARS = [
  ['--ura-bg-subtle', 'shell'],
  ['--ura-bg-canvas', 'canvas'],
  ['--ura-bg-surface', 'surface'],
  ['--ura-border-subtle', 'border'],
  ['--ura-fg-primary', 'fg'],
  ['--ura-fg-muted', 'fgMuted'],
  ['--ura-accent-solid', 'accent'],
  ['--ura-accent-on-solid', 'accentFg'],
] as const;

export function SettingsMock() {
  const i18n = createI18n('en');
  const api = createMockSettings();
  const s = api.state;
  const hotkeySettings = createHotkeySettings();
  const browser = createBrowserMock();
  const project = createProjectMock();
  const providers = createProviderMock();
  const harnesses = createHarnessMock(providers);
  const context = createContextMock();
  const agents = createAgentMock();
  const subagents = createSubagentMock();
  const usage = createUsageMock(providers);
  const mcp = createMcpMock();
  const integrations = createIntegrationsMock();
  const notifications = createNotificationMock();
  const recovery = createRecoveryMock();
  const computer = createComputerMock();
  const passwords = createPasswordMock();
  const plugins = createPluginMock();
  const skills = createSkillMock();
  const commands = createCommandMock();
  const toolSources = () => [...integrations.toolSources(), ...mcp.toolSources()];
  const [linkedProvider, setLinkedProvider] = createSignal<string>();
  const [open, setOpen] = createSignal(true);
  const [tab, setTab] = createSignal(MOCK_PARAMS.get('tab') ?? 'appearance');
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  const [systemDark, setSystemDark] = createSignal(media.matches);

  createEffect(
    () => media,
    (query) => {
      const onChange = (event: MediaQueryListEvent) => setSystemDark(event.matches);
      query.addEventListener('change', onChange);
      return () => query.removeEventListener('change', onChange);
    },
  );

  const resolved = createMemo((): ResolvedMode => {
    if (s.highContrastOn) return 'hc';
    if (s.mode === 'system') return systemDark() ? 'dark' : 'light';
    return s.mode;
  });

  // Apply the mock state to the document the way the theme controller would.
  createEffect(
    () => ({
      mode: resolved(),
      slot: resolved() === 'dark' ? s.darkSlot : s.lightSlot,
      increased: s.increasedContrast && !s.highContrastOn,
      reduceMotion: s.reduceMotion === 'on',
      reduceTransparency: s.reduceTransparency,
      ripple: s.buttonRipple,
    }),
    (next) => {
      const root = document.documentElement;
      root.setAttribute('data-mode', next.mode);
      root.setAttribute('data-increased-contrast', String(next.increased));
      root.setAttribute('data-reduced-motion', String(next.reduceMotion));
      root.setAttribute('data-reduced-transparency', String(next.reduceTransparency));
      root.setAttribute('data-button-ripple', String(next.ripple));
      const theme = themeById(next.slot);
      for (const [cssVar, key] of PALETTE_VARS) {
        if (next.mode === 'hc' || theme.builtin) root.style.removeProperty(cssVar);
        else root.style.setProperty(cssVar, theme.palette[key]);
      }
    },
  );

  return (
    <PrimitiveI18nProvider i18n={i18n}>
      <div class="ura-set-stage">
        <Show when={!open()}>
          <div class="ura-set-reopen">
            <Button variant="primary" onClick={() => setOpen(true)}>
              Open Settings
            </Button>
          </div>
        </Show>
        <ModalShell
          open={open()}
          title="Settings"
          size="xl"
          layout="split"
          dismissible
          modal={false}
          closeLabel="Close"
          onClose={() => setOpen(false)}
        >
          <IndexTabsHost
            ariaLabel="Settings"
            title="Settings"
            navToggleLabel="Sections"
            tabs={TABS}
            value={tab()}
            onChange={(next) => {
              setLinkedProvider(undefined);
              setTab(next);
            }}
            search={{
              label: 'Search settings',
              clearLabel: 'Clear search',
              resultsLabel: 'Results',
              emptyLabel: 'No matching settings',
              query: () => [],
            }}
          >
            <Switch
              fallback={
                <p class="ura-set-gallery-note">This section has not been redesigned yet.</p>
              }
            >
              <Match when={tab() === 'appearance'}>
                <AppearancePage api={api} mode={resolved()} systemDark={systemDark()} />
              </Match>
              <Match when={tab() === 'keybindings'}>
                <HotkeysProvider
                  appHotkeys={appHotkeys}
                  customHotkeys={hotkeySettings.customHotkeys()}
                  onCustomHotkeysChange={(next) => hotkeySettings.saveOverrides(next)}
                >
                  <KeybindingsSettingsPanel store={hotkeySettings} locale="en" />
                </HotkeysProvider>
              </Match>
              <Match when={tab() === 'browser'}>
                <BrowserPage api={browser} />
              </Match>
              <Match when={tab() === 'project'}>
                <ProjectPage
                  api={project}
                  app={api}
                  browser={browser}
                  providers={providers}
                  harnesses={harnesses}
                  context={context}
                  agents={agents}
                  subagents={subagents}
                  mcp={mcp}
                  integrations={integrations}
                  notifications={notifications}
                  computer={computer}
                  plugins={plugins}
                  skills={skills}
                />
              </Match>
              <Match when={tab() === 'providers'}>
                <ProvidersPage api={providers} initialId={linkedProvider()} />
              </Match>
              <Match when={tab() === 'harnesses'}>
                <HarnessesPage
                  api={harnesses}
                  onOpenProvider={(id) => {
                    setLinkedProvider(id);
                    setTab('providers');
                  }}
                />
              </Match>
              <Match when={tab() === 'context'}>
                <ContextPage api={context} providers={providers} harnesses={harnesses} />
              </Match>
              <Match when={tab() === 'agents'}>
                <AgentsPage
                  api={agents}
                  harnesses={harnesses}
                  subagents={subagents}
                  servers={toolSources()}
                />
              </Match>
              <Match when={tab() === 'subagents'}>
                <SubagentsPage api={subagents} harnesses={harnesses} servers={toolSources()} />
              </Match>
              <Match when={tab() === 'integrations'}>
                <IntegrationsPage api={integrations} />
              </Match>
              <Match when={tab() === 'mcp'}>
                <McpPage api={mcp} />
              </Match>
              <Match when={tab() === 'usage'}>
                <UsagePage api={usage} tokensSaved={contextTokensSaved(context)} onOpen={setTab} />
              </Match>
              <Match when={tab() === 'notifications'}>
                <NotificationsPage api={notifications} />
              </Match>
              <Match when={tab() === 'qualification'}>
                <RecoveryPage
                  api={recovery}
                  onResetSettings={() => {
                    api.reset();
                    notifications.reset();
                  }}
                />
              </Match>
              <Match when={tab() === 'computer'}>
                <ComputerPage api={computer} />
              </Match>
              <Match when={tab() === 'passwords'}>
                <PasswordsPage api={passwords} />
              </Match>
              <Match when={tab() === 'plugins'}>
                <PluginsPage api={plugins} />
              </Match>
              <Match when={tab() === 'commands'}>
                <CommandsPage api={commands} />
              </Match>
              <Match when={tab() === 'skills'}>
                <SkillsPage api={skills} />
              </Match>
              <Match when={tab() === 'general'}>
                <GeneralPage api={api} />
              </Match>
            </Switch>
          </IndexTabsHost>
        </ModalShell>
      </div>
    </PrimitiveI18nProvider>
  );
}
