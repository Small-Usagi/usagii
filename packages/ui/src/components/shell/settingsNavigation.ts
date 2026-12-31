import type { Accessor } from 'solid-js';
import { onProjectSettingsRequest } from '../../lib/project-settings-request';
import type { IndexLeaveGuardApi } from '../../primitives';
import type { SettingsTab } from './settings-tabs';

/** Moves between Settings pages, and out of Settings, without dropping unsaved text. */
export function createSettingsNavigation(state: {
  readonly settingsOpen: Accessor<boolean>;
  readonly setSettingsOpen: (open: boolean) => void;
  readonly setSettingsTab: (tab: SettingsTab) => void;
}) {
  const { settingsOpen, setSettingsOpen, setSettingsTab } = state;
  // Unsaved-changes guard for the Settings hub: the host hands us its check, and a pending leave shows the confirm.
  let settingsGuard: IndexLeaveGuardApi | undefined;
  const setSettingsGuard = (api: IndexLeaveGuardApi | undefined): void => {
    settingsGuard = api;
  };
  const leaveSettings = (proceed: () => void): void => {
    if (settingsOpen() && settingsGuard) settingsGuard.requestLeave(proceed);
    else proceed();
  };
  const openSettingsOn = (target: SettingsTab, entryId?: string): void => {
    if (settingsOpen() && settingsGuard) settingsGuard.goToSection(target, entryId);
    else if (settingsOpen()) setSettingsTab(target);
    else {
      setSettingsTab(target);
      setSettingsOpen(true);
    }
  };
  onProjectSettingsRequest((pick) =>
    leaveSettings(() => {
      pick();
      setSettingsTab('project');
      setSettingsOpen(true);
    }),
  );

  return { setSettingsGuard, leaveSettings, openSettingsOn };
}
