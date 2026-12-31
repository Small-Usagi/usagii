import type { JSX } from '@solidjs/web';
import { Loading, lazy, Match, Switch } from 'solid-js';
import { ChromeIconButton } from '../../primitives';
import { Columns2 } from '../../primitives/icon';
import type { ShellLayout } from './createShellLayout';
import type { ShellSessions } from './createShellSessions';
import { LazyExplorerHeaderActions } from './lazyShellViews';

const LazyAutomationsActions = lazy(() =>
  import('../../features/automations/AutomationsDrawer').then((m) => ({
    default: m.AutomationsHeaderActions,
  })),
);

const LazyDevServersActions = lazy(() =>
  import('../../features/devserver/DevServersDrawer').then((m) => ({
    default: m.DevServersHeaderActions,
  })),
);

/** The buttons in the left drawer's header, by the open drawer. */
export function ShellDrawerActions(props: {
  readonly sessions: ShellSessions;
  readonly shellLayout: ShellLayout;
}): JSX.Element {
  const label = (): string => props.sessions.i18n.t('shell.split.open');
  return (
    <Switch>
      <Match when={props.shellLayout.drawerPanel() === 'explorer'}>
        <Loading fallback={null}>
          <LazyExplorerHeaderActions session={props.sessions.workspaceSession} />
        </Loading>
      </Match>
      <Match when={props.shellLayout.drawerPanel() === 'automation'}>
        <Loading fallback={null}>
          <LazyAutomationsActions />
        </Loading>
      </Match>
      <Match when={props.shellLayout.drawerPanel() === 'devservers'}>
        <Loading fallback={null}>
          <LazyDevServersActions />
        </Loading>
      </Match>
      <Match when={props.shellLayout.drawerPanel() === 'git'}>
        <ChromeIconButton
          variant="toolbar"
          ariaLabel={label()}
          title={label()}
          onClick={() => {
            if (props.shellLayout.drawerPanel() === 'git') {
              props.shellLayout.setRightPanesCollapsed(false);
              props.shellLayout.layout.promoteLeftToSplit('git');
            }
          }}
          icon={() => <Columns2 class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
        />
      </Match>
    </Switch>
  );
}
