import { lazy } from 'solid-js';

/**
 * Settings pages as separate modules, so opening the app or Settings never waits for pages nobody looks at yet.
 * Each one loads when it is first shown, or earlier through {@link preloadSettingsPages}.
 */
export const AppearancePanel = lazy(() =>
  import('../AppearancePanel').then((m) => ({ default: m.AppearancePanel })),
);
export const GeneralPanel = lazy(() =>
  import('../GeneralPanel').then((m) => ({ default: m.GeneralPanel })),
);
export const AboutPage = lazy(() => import('./AboutPage').then((m) => ({ default: m.AboutPage })));
export const AgentsPage = lazy(() =>
  import('./AgentsPage').then((m) => ({ default: m.AgentsPage })),
);
export const BrowserPage = lazy(() =>
  import('./BrowserPage').then((m) => ({ default: m.BrowserPage })),
);
export const CommandsPage = lazy(() =>
  import('./CommandsPage').then((m) => ({ default: m.CommandsPage })),
);
export const ComputerPage = lazy(() =>
  import('./ComputerPage').then((m) => ({ default: m.ComputerPage })),
);
export const ContextPage = lazy(() =>
  import('./ContextPage').then((m) => ({ default: m.ContextPage })),
);
export const HarnessesPage = lazy(() =>
  import('./HarnessesPage').then((m) => ({ default: m.HarnessesPage })),
);
export const IntegrationsPage = lazy(() =>
  import('./IntegrationsPage').then((m) => ({ default: m.IntegrationsPage })),
);
export const McpPage = lazy(() => import('./McpPage').then((m) => ({ default: m.McpPage })));
export const NotificationsPage = lazy(() =>
  import('./NotificationsPage').then((m) => ({ default: m.NotificationsPage })),
);
export const PluginsPage = lazy(() =>
  import('./PluginsPage').then((m) => ({ default: m.PluginsPage })),
);
export const ProfilesPage = lazy(() =>
  import('./ProfilesPage').then((m) => ({ default: m.ProfilesPage })),
);
export const ProjectPage = lazy(() =>
  import('./ProjectPage').then((m) => ({ default: m.ProjectPage })),
);
export const ProvidersPage = lazy(() =>
  import('./ProvidersPage').then((m) => ({ default: m.ProvidersPage })),
);
export const SkillsPage = lazy(() =>
  import('./SkillsPage').then((m) => ({ default: m.SkillsPage })),
);
export const SubagentsPage = lazy(() =>
  import('./SubagentsPage').then((m) => ({ default: m.SubagentsPage })),
);
export const UpdatesPage = lazy(() =>
  import('./UpdatesPage').then((m) => ({ default: m.UpdatesPage })),
);
export const UsagePage = lazy(() => import('./UsagePage').then((m) => ({ default: m.UsagePage })));
export const KeybindingsSettingsPanel = lazy(() =>
  import('../KeybindingsSettingsPanel').then((m) => ({ default: m.KeybindingsSettingsPanel })),
);

/** In the order of the navigation. */
const PAGES = [
  GeneralPanel,
  ProfilesPage,
  NotificationsPage,
  KeybindingsSettingsPanel,
  AppearancePanel,
  BrowserPage,
  ComputerPage,
  ProjectPage,
  ProvidersPage,
  HarnessesPage,
  ContextPage,
  AgentsPage,
  SubagentsPage,
  UsagePage,
  IntegrationsPage,
  McpPage,
  SkillsPage,
  CommandsPage,
  PluginsPage,
  UpdatesPage,
  AboutPage,
];

const whenIdle = (): Promise<void> =>
  new Promise((resolve) => {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(() => resolve());
    else setTimeout(resolve, 50);
  });

/** Loads every Settings page, one per idle moment. Returns a stop function; pages already loaded cost nothing. */
export function preloadSettingsPages(): () => void {
  let stopped = false;
  void (async () => {
    for (const page of PAGES) {
      await whenIdle();
      if (stopped) return;
      // A page that fails to load is tried again when it is opened.
      await page.preload().catch(() => {});
    }
  })();
  return () => {
    stopped = true;
  };
}
