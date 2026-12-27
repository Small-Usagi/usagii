import { Loading, lazy, onCleanup } from 'solid-js';
import {
  type AutomationsHost,
  createAutomationsStore,
} from '../../features/automations/useAutomationsStore';
import { withoutSyncFlush } from '../../lib/sync-signal';
import { HarnessModelsContext } from '../../pages/settings/shared/HarnessModelField';
import { Workflow } from '../../primitives/icon';
import { readStoredMap } from '../chat/ThreadSidebar';
import type { ShellLayout } from './createShellLayout';
import type { ShellSessions } from './createShellSessions';
import type { ShellPaneRegistries } from './registerShellPanes';

const BUILDER = 'automation-builder';
const loadDrawer = () => import('../../features/automations/AutomationsDrawer');
const loadBuilder = () => import('../../features/automations/AutomationBuilder');
const LazyDrawer = lazy(() => loadDrawer().then((m) => ({ default: m.AutomationsDrawer })));
const LazyBuilder = lazy(() => loadBuilder().then((m) => ({ default: m.AutomationBuilder })));

/**
 * @feature registerShellAutomations
 * @invariants
 * - Adds the `automation` drawer and the `automation-builder` pane, and returns what both and the chat cards read
 *   through `AutomationsContext`.
 * - Side sessions and archived ones are never offered as a target.
 * @consumers `AppShell.tsx`
 */
export function registerShellAutomations(
  sessions: ShellSessions,
  shellLayout: ShellLayout,
  panes: ShellPaneRegistries,
): AutomationsHost {
  const { i18n, appRpc, chatSession, composerModels, workspaceSession } = sessions;
  const store = createAutomationsStore(appRpc);
  onCleanup(store.dispose);
  const models = { session: chatSession, models: composerModels };
  const findBuilder = (): { paneId: string; tabId: string } | null => {
    for (const pane of shellLayout.rightPanes()) {
      const tab = pane.tabs.find((entry) => entry.kind === BUILDER);
      if (tab) return { paneId: pane.id, tabId: tab.id };
    }
    return null;
  };

  // In the shell's body, where a forced flush would run the effects of others inside this scope.
  withoutSyncFlush(() => {
    panes.shellDrawerRegistry.register({
      id: 'automation',
      get label() {
        return i18n.t('shell.view.automation');
      },
      order: 4,
      icon: () => <Workflow class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      onPreload: () => {
        void loadDrawer();
        void loadBuilder();
      },
      component: () => (
        <Loading fallback={null}>
          <LazyDrawer />
        </Loading>
      ),
    });
    panes.shellPaneRegistry.register({
      kind: BUILDER,
      get label() {
        const editor = store.editor();
        return editor?.form.name || i18n.t('shell.view.automation');
      },
      icon: () => <Workflow class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      allowMultiple: false,
      component: () => (
        <HarnessModelsContext value={models}>
          <Loading fallback={null}>
            <LazyBuilder />
          </Loading>
        </HarnessModelsContext>
      ),
    });
  });

  return {
    store,
    models,
    projects: () =>
      workspaceSession.projects().map(({ projectId, name }) => ({ id: projectId, name })),
    currentProject: () => workspaceSession.activeProjectId(),
    sessionsOf: (projectId) => {
      const homes = readStoredMap('usagii.threadProjects');
      return chatSession
        .threads()
        .filter((thread) => !thread.archived && homes[thread.threadId] === projectId)
        .map(({ threadId, title, updatedAt }) => ({ id: threadId, name: title, updatedAt }))
        .toSorted((a, b) => b.updatedAt - a.updatedAt);
    },
    openSession: shellLayout.openNotifiedChat,
    showBuilder: () => {
      shellLayout.setRightPanesCollapsed(false);
      const open = findBuilder();
      const first = shellLayout.rightPanes()[0];
      // Beside what is open there already, never in its place.
      if (open) shellLayout.handleSelectRightTab(open.paneId, open.tabId);
      else if (first) shellLayout.handleSpawnRightTab(first.id, BUILDER);
      else shellLayout.openSplitPane(BUILDER);
    },
    closeBuilder: () => {
      const open = findBuilder();
      if (open) shellLayout.handleCloseRightTab(open.paneId, open.tabId);
    },
  };
}
