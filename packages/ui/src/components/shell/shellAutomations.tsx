import type { JSX } from '@solidjs/web';
import { createSignal, Loading, lazy, onCleanup } from 'solid-js';
import {
  type AutomationsHost,
  createAutomationsStore,
} from '../../features/automations/useAutomationsStore';
import { withoutSyncFlush } from '../../lib/sync-signal';
import { HarnessModelsContext } from '../../pages/settings/shared/harness-models-context';
import { AiScheduling } from '../../primitives/icon';
import { readStoredMap } from '../chat/sidebar/sidebar-prefs';
import type { ShellLayout } from './createShellLayout';
import type { ShellSessions } from './createShellSessions';
import type { ShellPaneRegistries } from './registerShellPanes';

const loadDrawer = () => import('../../features/automations/AutomationsDrawer');
const loadBuilder = () => import('../../features/automations/AutomationBuilder');
const LazyDrawer = lazy(() => loadDrawer().then((m) => ({ default: m.AutomationsDrawer })));
const LazyBuilder = lazy(() => loadBuilder().then((m) => ({ default: m.AutomationBuilder })));

export interface ShellAutomations extends AutomationsHost {
  readonly detailOpen: () => boolean;
  readonly renderDetail: () => JSX.Element;
}

/**
 * @feature registerShellAutomations
 * @invariants
 * - Registers the `automation` drawer in `shellDrawerRegistry` and exposes the extending detail wing
 *   (`detailOpen` / `renderDetail`) for `<SecondaryDrawerHost />`, keeping `RightSplitHost` free for live workspace panes.
 * - Side sessions and archived ones are never offered as a target.
 * @consumers `AppShell.tsx`
 */
export function registerShellAutomations(
  sessions: ShellSessions,
  shellLayout: ShellLayout,
  panes: ShellPaneRegistries,
): ShellAutomations {
  const { i18n, appRpc, chatSession, composerModels, workspaceSession } = sessions;
  const store = createAutomationsStore(appRpc);
  onCleanup(store.dispose);
  const models = { session: chatSession, models: composerModels };
  const [builderOpen, setBuilderOpen] = createSignal(false);

  // In the shell's body, where a forced flush would run the effects of others inside this scope.
  withoutSyncFlush(() => {
    panes.shellDrawerRegistry.register({
      id: 'automation',
      get label() {
        return i18n.t('shell.view.automation');
      },
      order: 4,
      icon: () => <AiScheduling class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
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
      if (!shellLayout.sidebarOpen() || shellLayout.drawerPanel() !== 'automation') {
        shellLayout.openDrawer('automation');
      }
      setBuilderOpen(true);
    },
    closeBuilder: () => {
      setBuilderOpen(false);
    },
    detailOpen: () =>
      shellLayout.sidebarOpen() &&
      shellLayout.drawerPanel() === 'automation' &&
      builderOpen() &&
      store.editor() !== null,
    renderDetail: () => (
      <HarnessModelsContext value={models}>
        <Loading fallback={null}>
          <LazyBuilder />
        </Loading>
      </HarnessModelsContext>
    ),
  };
}
