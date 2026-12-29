import { COMPUTER_ABORT_HOTKEY_ID, computerAbortKeys } from '@usagii/shared';
import type { HostBridge } from '../app/host';
import type { ProjectOverridesService } from '../app/project-overrides';
import type { AppSettingsService } from '../app/settings';
import {
  type AsyncHotkeySettingsStore,
  createWorkerHotkeySettingsStore,
} from '../db/hotkey-settings-store';
import type { SqliteWorkerClient } from '../db/worker-client';
import type { McpRelayServer } from '../mcp/relay';
import type { ComputerHost } from './control';
import { pinComputerRule } from './policy';
import { ComputerUseService } from './service';
import { withStopKeys } from './stop-keys';

/** Computer use with the app's settings and shortcuts, and the shortcuts' store that keeps the stop shortcut working. */
export function createComputerUse(deps: {
  readonly appSettings: AppSettingsService;
  readonly projectOverrides: Pick<ProjectOverridesService, 'owner'>;
  readonly host: HostBridge;
  readonly worker: SqliteWorkerClient;
  readonly mcpRelay: McpRelayServer;
}): {
  readonly computerUse: ComputerUseService;
  readonly hotkeySettingsStore: AsyncHotkeySettingsStore;
} {
  const host: ComputerHost = (kind, args, options) => deps.host.request(kind, args, options);
  const project = async (root: string | null) =>
    root ? await deps.projectOverrides.owner(root) : null;
  const hotkeySettingsStore = withStopKeys(createWorkerHotkeySettingsStore(deps.worker), host);
  return {
    hotkeySettingsStore,
    computerUse: new ComputerUseService({
      settings: async (root) => deps.appSettings.get('computer', await project(root)),
      pin: async (root, program) => pinComputerRule(deps.appSettings, await project(root), program),
      stopKeys: async () => {
        const { settings } = await hotkeySettingsStore.getSettings();
        return computerAbortKeys(settings.overrides[COMPUTER_ABORT_HOTKEY_ID]);
      },
      onGoOn: (listener) =>
        deps.host.onNotice('computer.go_on', ({ lease }) => {
          if (typeof lease === 'number') listener(lease);
        }),
      host,
      relay: deps.mcpRelay,
    }),
  };
}
