import type { JSX } from '@solidjs/web';
import type { Profile, SettingsGroup } from '@usagii/shared';
import { createMemo, createSignal, onCleanup, Show } from 'solid-js';
import type { CatalogKey } from '../../i18n/types';
import { useProfiles } from '../../lib/profile-session';
import { Select } from '../../primitives/controls/Select';
import { usePrimitiveTranslate } from '../../primitives/shared';
import { ProfileMark } from './ProfileTile';

/** The group each settings page belongs to. General and Appearance are saved as one. */
const PAGE_GROUPS: Readonly<Record<string, SettingsGroup>> = {
  general: 'general',
  appearance: 'general',
  notifications: 'notifications',
  keybindings: 'keybindings',
  browser: 'browser',
  context: 'context',
  agents: 'agents',
  subagents: 'subagents',
  skills: 'skills',
};
/** Never shared: what agents may reach, and everything that signs in. The text is the tooltip. */
const SEPARATE_PAGES: Readonly<Record<string, CatalogKey>> = {
  computer: 'profiles.hereSettings',
  integrations: 'profiles.hereSettings',
  mcp: 'profiles.hereSettings',
  plugins: 'profiles.hereSettings',
  providers: 'profiles.here',
  harnesses: 'profiles.here',
};

/** Heads the list; two pages need to say more than "Applies to". */
const HEADINGS: Partial<Record<SettingsGroup, CatalogKey>> = {
  general: 'profiles.scope.general',
  agents: 'profiles.scope.agents',
};

export interface SettingsScopeProps {
  /** Id of the settings page it stands on. */
  readonly page: string;
  /** The shared values came back; what the window remembers has to be loaded again. */
  readonly onSharedAgain: () => void;
}

/**
 * @feature SettingsScope
 * @invariants
 * - At the end of a settings page's tab row (or first heading) once there is more than one profile: a dropdown with "All profiles" and the
 *   open profile, or only the profile's name where settings are never shared. Nothing on pages where neither is true.
 * - The dropdown shows the choice at once and takes it back if the engine refuses. The last choice wins.
 * @consumers `AppShell` (`IndexTabsHost` `pageTool`), `packages/ui/test/profiles.test.tsx`
 */
export function SettingsScope(props: SettingsScopeProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const profiles = useProfiles();
  /** What the user just chose per settings group, until the engine has answered. */
  const [wanted, setWanted] = createSignal<Partial<Record<SettingsGroup, boolean>>>({});
  const [failedOn, setFailedOn] = createSignal<string>();
  let isAlive = true;
  onCleanup(() => {
    isAlive = false;
  });
  const open = createMemo(() => (profiles?.several() ? profiles.open() : undefined));
  const group = (): SettingsGroup | undefined => PAGE_GROUPS[props.page];
  const own = (): boolean | undefined => {
    const current = group();
    if (!current) return undefined;
    const saved = profiles?.ownSettings(current);
    return saved === undefined ? undefined : (wanted()[current] ?? saved);
  };

  /** Per-group last choice and in-flight flag: a choice meanwhile is sent right after it. */
  const targets = new Map<SettingsGroup, boolean>();
  const sending = new Set<SettingsGroup>();
  const change = async (next: boolean): Promise<void> => {
    const current = group();
    if (!current || !profiles) return;
    const page = props.page;
    targets.set(current, next);
    setWanted((prev) => ({ ...prev, [current]: next }));
    setFailedOn(undefined);
    if (sending.has(current)) return;
    sending.add(current);
    try {
      let sent: boolean;
      do {
        sent = targets.get(current) ?? next;
        await profiles.setOwnSettings(current, sent);
      } while (sent !== targets.get(current));
      if (!sent) props.onSharedAgain();
    } catch {
      if (isAlive) setFailedOn(page);
    } finally {
      sending.delete(current);
      if (isAlive) {
        setWanted((prev) => {
          const { [current]: _drop, ...rest } = prev;
          return rest;
        });
      }
    }
  };
  const heading = (): string => {
    const current = group();
    return t((current && HEADINGS[current]) ?? 'profiles.scope.label');
  };
  const options = (profile: Profile) => [
    {
      value: 'all' as const,
      label: t('profiles.scope.all'),
      icon: () => <ProfileMark profiles={profiles?.list() ?? []} />,
      group: heading(),
    },
    {
      value: 'own' as const,
      label: profile.name,
      icon: () => <ProfileMark profiles={[profile]} />,
      group: heading(),
    },
  ];

  return (
    <Show when={open()}>
      {(profile) => (
        <>
          <Show when={failedOn() === props.page}>
            <span class="ura-profile-scope-error" role="alert">
              {t('profiles.scope.failed')}
            </span>
          </Show>
          <Show when={own() !== undefined}>
            <div class="ura-profile-scope">
              <Select
                label={heading()}
                hideLabel
                leading={<ProfileMark profiles={own() ? [profile()] : (profiles?.list() ?? [])} />}
                align="end"
                value={own() ? 'own' : 'all'}
                options={options(profile())}
                onChange={(next) => void change(next === 'own')}
              />
            </div>
          </Show>
          <Show when={SEPARATE_PAGES[props.page]}>
            {(text) => (
              <span
                class="ura-profile-scope-fixed"
                data-tooltip={t(text(), { name: profile().name })}
              >
                <ProfileMark profiles={[profile()]} />
                <span>{t('profiles.scope.separate', { name: profile().name })}</span>
              </span>
            )}
          </Show>
        </>
      )}
    </Show>
  );
}
