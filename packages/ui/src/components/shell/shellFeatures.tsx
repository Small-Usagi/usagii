import type { JSX } from '@solidjs/web';
import { AutomationsContext } from '../../features/automations/useAutomationsStore';
import { DevServersContext, type DevServersHost } from '../../features/devserver/host';
import type { ShellLayout } from './createShellLayout';
import type { ShellSessions } from './createShellSessions';
import type { ShellPaneRegistries } from './registerShellPanes';
import { registerShellAutomations, type ShellAutomations } from './shellAutomations';
import { registerShellDevServers } from './shellDevServers';

export interface ShellFeatures {
  readonly automations: ShellAutomations;
  readonly devServers: DevServersHost;
}

/** Registers the features that have both a left drawer and views elsewhere in the shell. */
export function registerShellFeatures(
  sessions: ShellSessions,
  shellLayout: ShellLayout,
  panes: ShellPaneRegistries,
): ShellFeatures {
  return {
    automations: registerShellAutomations(sessions, shellLayout, panes),
    devServers: registerShellDevServers(sessions, shellLayout, panes),
  };
}

/** Hands those features to every view inside. */
export function ShellFeaturesProvider(props: {
  readonly value: ShellFeatures;
  readonly children: JSX.Element;
}): JSX.Element {
  return (
    <AutomationsContext value={props.value.automations}>
      <DevServersContext value={props.value.devServers}>{props.children}</DevServersContext>
    </AutomationsContext>
  );
}
