/**
 * Main shell titlebar chrome view.
 *
 * Wraps `<ShellTitleBar />` with the brand logo, sidebar toggle, `<DevServerPill />`,
 * `<InspectorTitlebarButton />`, terminal/git/split-pane toolbar toggles, and `<WindowControls />`.
 *
 * @consumers `AppShell.tsx`
 */
import type { JSX } from '@solidjs/web';
import type { SubagentProfile, SubagentRunState } from '@usagii/shared';
import { Show } from 'solid-js';
import { DevServerPill } from '../../features/devserver/DevServerPill';
import type { DevServerStore } from '../../features/devserver/useDevServerStore';
import {
  type InspectorSubagentItem,
  InspectorTitlebarButton,
  useInspectorNarrow,
} from '../../features/inspector';
import { UpdateTitlebarButton } from '../../features/updates/UpdateTitlebarButton';
import type { createI18n } from '../../i18n/catalog';
import type { createChatSession } from '../../lib/chat-session';
import type { createWorkspaceSession } from '../../lib/workspace-session';
import { AppLogo, ChromeIconButton, ShellTitleBar, WindowControls } from '../../primitives';
import { ListTree, PanelLeft, PanelRight, Terminal } from '../../primitives/icon';
import type { UsagiiHotkeyId } from '../../registries/appHotkeys';
import { preloadHeavyPaneModules } from './lazyShellViews';

export interface ShellTitlebarProps {
  readonly i18n: ReturnType<typeof createI18n>;
  readonly sidebarOpen: boolean;
  readonly onToggleSidebar: () => void;
  readonly terminalOpen: boolean;
  readonly onToggleTerminal: () => void;
  readonly inspectorOpen: boolean;
  readonly onToggleInspector: () => void;
  readonly rightPanesVisible: boolean;
  readonly onToggleSidePanes: () => void;
  readonly shortcutLabelFor: (id: UsagiiHotkeyId) => string | undefined;
  readonly devServerStore: DevServerStore;
  readonly chatSession: ReturnType<typeof createChatSession>;
  readonly workspaceSession: ReturnType<typeof createWorkspaceSession>;
  readonly subagents: readonly InspectorSubagentItem[];
  readonly onOpenGit: () => void;
  readonly onFocusSubagent: () => void;
  readonly subagentRuns: readonly SubagentRunState[];
  readonly subagentProfiles: readonly SubagentProfile[];
  readonly activeSubagentSideChatId: string | null;
  readonly onOpenSubagentSideChat: (runId: string) => void;
  readonly onAbortSubagent: (run: SubagentRunState) => void;
  readonly onRetrySubagent: (run: SubagentRunState) => void;
  readonly onOpenUpdates: () => void;
}

export function ShellTitlebar(props: ShellTitlebarProps): JSX.Element {
  const narrowInspector = useInspectorNarrow();

  return (
    <ShellTitleBar
      brand={<AppLogo label={props.i18n.t('shell.appTitle')} />}
      leading={
        <ChromeIconButton
          variant="toolbar"
          pressed={props.sidebarOpen}
          quietPressed
          ariaLabel={props.i18n.t(props.sidebarOpen ? 'shell.sidebar.close' : 'shell.sidebar.open')}
          title={props.i18n.t(props.sidebarOpen ? 'shell.sidebar.close' : 'shell.sidebar.open')}
          shortcut={props.shortcutLabelFor('layout.toggleSidebar')}
          onClick={() => props.onToggleSidebar()}
          icon={() => (
            <PanelLeft class="stroke-icon ura-shell-toolbar-icon shrink-0" aria-hidden="true" />
          )}
        />
      }
      trailing={
        <div class="flex items-center gap-1 shrink-0">
          <DevServerPill store={props.devServerStore} />
          <UpdateTitlebarButton onOpen={() => props.onOpenUpdates()} />
          <ChromeIconButton
            variant="toolbar"
            pressed={props.terminalOpen}
            ariaLabel={props.i18n.t(
              props.terminalOpen ? 'shell.header.terminalClose' : 'shell.header.terminalOpen',
            )}
            title={props.i18n.t(
              props.terminalOpen ? 'shell.header.terminalClose' : 'shell.header.terminalOpen',
            )}
            shortcut={props.shortcutLabelFor('layout.toggleTerminal')}
            onPointerEnter={preloadHeavyPaneModules}
            onClick={() => props.onToggleTerminal()}
            icon={() => (
              <Terminal class="stroke-icon ura-shell-toolbar-icon shrink-0" aria-hidden="true" />
            )}
          />
          <Show
            when={!narrowInspector()}
            fallback={
              <InspectorTitlebarButton
                session={props.chatSession}
                workspaceSession={props.workspaceSession}
                subagents={props.subagents}
                onOpenGit={() => props.onOpenGit()}
                onFocusSubagent={() => props.onFocusSubagent()}
                subagentRuns={props.subagentRuns}
                subagentProfiles={props.subagentProfiles}
                activeSubagentSideChatId={props.activeSubagentSideChatId}
                onOpenSubagentSideChat={(runId) => props.onOpenSubagentSideChat(runId)}
                onAbortSubagent={(run) => props.onAbortSubagent(run)}
                onRetrySubagent={(run) => props.onRetrySubagent(run)}
              />
            }
          >
            <ChromeIconButton
              variant="toolbar"
              pressed={props.inspectorOpen}
              ariaLabel={props.i18n.t(
                props.inspectorOpen ? 'shell.header.inspectorClose' : 'shell.header.inspectorOpen',
              )}
              title={props.i18n.t(
                props.inspectorOpen ? 'shell.header.inspectorClose' : 'shell.header.inspectorOpen',
              )}
              onClick={() => props.onToggleInspector()}
              icon={() => (
                <ListTree class="stroke-icon ura-shell-toolbar-icon shrink-0" aria-hidden="true" />
              )}
            />
          </Show>
          <ChromeIconButton
            variant="toolbar"
            pressed={props.rightPanesVisible}
            ariaLabel={props.i18n.t(
              props.rightPanesVisible ? 'shell.split.paneClose' : 'shell.split.paneOpen',
            )}
            title={props.i18n.t(
              props.rightPanesVisible ? 'shell.split.paneClose' : 'shell.split.paneOpen',
            )}
            shortcut={props.shortcutLabelFor('layout.toggleInspector')}
            onPointerEnter={preloadHeavyPaneModules}
            onClick={() => props.onToggleSidePanes()}
            icon={() => (
              <PanelRight class="stroke-icon ura-shell-toolbar-icon shrink-0" aria-hidden="true" />
            )}
          />
        </div>
      }
      windowControls={
        <WindowControls
          labels={{
            minimize: props.i18n.t('shell.window.minimize'),
            maximize: props.i18n.t('shell.window.maximize'),
            restore: props.i18n.t('shell.window.restore'),
            close: props.i18n.t('shell.window.close'),
          }}
        />
      }
    />
  );
}
