/**
 * Lazy-loaded non-boot shell views and idle preloader.
 *
 * Keeps heavy pane, drawer, and modal modules out of the initial chat paint chunk while letting
 * the shell (and test environments) warm them once idle or on hover/open.
 *
 * @consumers `AppShell.tsx`, `createShellSessions.ts`, `registerShellPanes.tsx`,
 * `registerShellModals.tsx`, `ShellTitlebar.tsx`
 */
import { lazy } from 'solid-js';
import { GeneralPanel } from '../../pages/settings/lazy-pages';

export const loadFileExplorerPane = () => import('../../features/explorer/FileExplorerPane');
export const loadExplorerHeaderActions = () =>
  import('../../features/explorer/ExplorerHeaderActions');
export const loadTerminalView = () => import('../../features/terminal/TerminalView');
export const loadTerminalChrome = () => import('../../features/terminal/TerminalChrome');
export const loadBrowserPreviewPanel = () => import('../../pages/BrowserPreviewPanel');
export const loadBrowserTabStrip = () => import('../../features/browser/BrowserTabStrip');
export const loadGitWorkspace = () => import('../../pages/GitWorkspace');
export const loadAutomationPanel = () => import('../../pages/AutomationPanel');
export const loadSideChatPane = () => import('../chat/SideChatPane');
export const loadSubagentSideChatPane = () =>
  import('../../features/subagents/SubagentSideChatPane');
export const loadSettingsScope = () => import('../../features/profiles/SettingsScope');

export const LazyFileExplorerPane = lazy(() =>
  loadFileExplorerPane().then((m) => ({ default: m.FileExplorerPane })),
);
export const LazyExplorerHeaderActions = lazy(() =>
  loadExplorerHeaderActions().then((m) => ({ default: m.ExplorerHeaderActions })),
);
export const LazyTerminalView = lazy(() =>
  loadTerminalView().then((m) => ({ default: m.TerminalView })),
);
export const LazyTerminalHeaderActions = lazy(() =>
  loadTerminalChrome().then((m) => ({ default: m.TerminalHeaderActions })),
);
export const LazyTerminalKeyRow = lazy(() =>
  loadTerminalChrome().then((m) => ({ default: m.TerminalKeyRow })),
);
export const LazyBrowserPreviewPanel = lazy(() =>
  loadBrowserPreviewPanel().then((m) => ({ default: m.BrowserPreviewPanel })),
);
export const LazyBrowserTabStrip = lazy(() =>
  loadBrowserTabStrip().then((m) => ({ default: m.BrowserTabStrip })),
);
export const LazyGitWorkspace = lazy(() =>
  loadGitWorkspace().then((m) => ({ default: m.GitWorkspace })),
);
export const LazyAutomationPanel = lazy(() =>
  loadAutomationPanel().then((m) => ({ default: m.AutomationPanel })),
);
export const LazySideChatPane = lazy(() =>
  loadSideChatPane().then((m) => ({ default: m.SideChatPane })),
);
export const LazySubagentSideChatPane = lazy(() =>
  loadSubagentSideChatPane().then((m) => ({ default: m.SubagentSideChatPane })),
);
export const LazySettingsScope = lazy(() =>
  loadSettingsScope().then((m) => ({ default: m.SettingsScope })),
);
export const LazyGithubAttach = lazy(() =>
  import('../../features/github/GithubAttachWindow').then((m) => ({
    default: m.GithubAttachWindow,
  })),
);
export const LazyImportDialog = lazy(() =>
  import('../../features/import/ImportDialog').then((m) => ({ default: m.ImportDialog })),
);
export const LazyCommandPalette = lazy(() =>
  import('../../features/command-palette/CommandPalette').then((m) => ({
    default: m.CommandPalette,
  })),
);

export function preloadHeavyPaneModules(): void {
  void loadFileExplorerPane();
  void loadExplorerHeaderActions();
  void loadTerminalView();
  void loadTerminalChrome();
  void loadBrowserPreviewPanel();
  void loadBrowserTabStrip();
  void loadGitWorkspace();
  void loadAutomationPanel();
  void loadSideChatPane();
  void loadSubagentSideChatPane();
  void loadSettingsScope();
  // The page Settings opens on, so it is there at once; the others follow when Settings opens.
  void GeneralPanel.preload();
}
