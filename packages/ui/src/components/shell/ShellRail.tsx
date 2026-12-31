/**
 * Main shell activity rail chrome view.
 *
 * Wraps `<ActivityRail />` with drawer selection wiring and the bottom utility slot
 * (`<UsageLimitRings />`, `<ProfileSwitcher />`, and Settings toggle button).
 *
 * @consumers `AppShell.tsx`
 */
import type { JSX } from '@solidjs/web';
import { ProfileSwitcher } from '../../features/profiles/ProfileSwitcher';
import { UsageLimitRings } from '../../features/usage/UsageLimitRings';
import type { createI18n } from '../../i18n/catalog';
import type { createProfileSession } from '../../lib/profile-session';
import { ActivityRail, ChromeIconButton } from '../../primitives';
import { Settings } from '../../primitives/icon';
import type { DrawerRegistry, ProviderUsageMeterEntry } from '../../registries';
import type { DrawerPanel } from './createShellLayout';

export interface ShellRailProps {
  readonly i18n: ReturnType<typeof createI18n>;
  readonly drawerRegistry: DrawerRegistry;
  readonly drawerPanel: DrawerPanel;
  readonly drawerOpen: boolean;
  readonly onOpenDrawer: (panel: DrawerPanel) => void;
  readonly railUsageMeters: () => readonly ProviderUsageMeterEntry[];
  readonly profileSession: ReturnType<typeof createProfileSession>;
  readonly settingsOpen: boolean;
  readonly onOpenUsageSettings: () => void;
  readonly onNewProfile: () => void;
  readonly onManageProfiles: () => void;
  readonly onToggleSettings: () => void;
}

const DRAWER_MAP: Partial<Record<string, DrawerPanel>> = {
  threads: 'threads',
  explorer: 'explorer',
  git: 'git',
  automation: 'automation',
  devservers: 'devservers',
};

export function ShellRail(props: ShellRailProps): JSX.Element {
  return (
    <ActivityRail
      ariaLabel={props.i18n.t('shell.navLabel')}
      registry={props.drawerRegistry}
      activeDrawerId={props.drawerPanel === 'archive' ? 'threads' : props.drawerPanel}
      drawerOpen={props.drawerOpen}
      onSelectDrawer={(id) => {
        const target = Object.hasOwn(DRAWER_MAP, id) ? DRAWER_MAP[id] : undefined;
        if (target) {
          props.onOpenDrawer(target);
        }
      }}
      bottomSlot={
        <>
          <UsageLimitRings
            meters={props.railUsageMeters}
            onCustomize={() => props.onOpenUsageSettings()}
          />
          <ProfileSwitcher
            session={props.profileSession}
            onNew={() => props.onNewProfile()}
            onManage={() => props.onManageProfiles()}
          />
          <ChromeIconButton
            variant="nav"
            pressed={props.settingsOpen}
            ariaLabel={props.i18n.t('shell.view.settings')}
            title={props.i18n.t('shell.view.settings')}
            onClick={() => props.onToggleSettings()}
            icon={() => <Settings class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
          />
        </>
      }
    />
  );
}
