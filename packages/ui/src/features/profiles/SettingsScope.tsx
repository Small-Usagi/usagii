import type { JSX } from '@solidjs/web';
import type { SettingsGroup } from '@usagii/shared';
import { createMemo, createSignal, onCleanup, Show } from 'solid-js';
import { Switch, usePrimitiveTranslate } from '../../components/primitives';
import type { CatalogKey } from '../../i18n/types';
import { useProfiles } from '../../lib/profile-session';
import { PropertyGroup, PropertyRow } from '../../primitives/form';
import { ProfileTile } from './ProfileTile';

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
/** What agents may reach is decided in each profile. */
const SEPARATE_PAGES: ReadonlySet<string> = new Set(['computer', 'integrations', 'mcp', 'plugins']);

const NOTES: Partial<Record<SettingsGroup, CatalogKey>> = {
  general: 'profiles.only.general',
  agents: 'profiles.only.agents',
};

export interface SettingsScopeProps {
  /** Id of the settings page it stands on. */
  readonly page: string;
  /** The shared values came back; what the window remembers has to be loaded again. */
  readonly onSharedAgain: () => void;
}

/**
 * @primitive SettingsScope
 * @invariants
 * - First thing on a settings page once there is more than one profile: a switch to keep the page's settings to the
 *   open profile, or a line that says they always are. Nothing on pages where neither is true.
 * - The switch shows the choice at once and takes it back if the engine refuses. The last click wins.
 * @consumers `AppShell` (above every settings page), `packages/ui/test/profiles.test.tsx`
 */
export function SettingsScope(props: SettingsScopeProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const profiles = useProfiles();
  /** What the user just chose, until the engine has answered. */
  const [wanted, setWanted] = createSignal<boolean>();
  const [failed, setFailed] = createSignal(false);
  let isAlive = true;
  onCleanup(() => {
    isAlive = false;
  });
  const open = createMemo(() => (profiles?.several() ? profiles.open() : undefined));
  const group = (): SettingsGroup | undefined => PAGE_GROUPS[props.page];
  const own = (): boolean | undefined => {
    const current = group();
    const saved = current && profiles?.ownSettings(current);
    return saved === undefined ? undefined : (wanted() ?? saved);
  };

  /** The last choice, and whether one is on its way: a click meanwhile is sent right after it. */
  let target = false;
  let isSending = false;
  const change = async (next: boolean): Promise<void> => {
    const current = group();
    if (!current || !profiles) return;
    target = next;
    setWanted(next);
    setFailed(false);
    if (isSending) return;
    isSending = true;
    try {
      let sent: boolean;
      do {
        sent = target;
        await profiles.setOwnSettings(current, sent);
      } while (sent !== target);
      if (!sent) props.onSharedAgain();
    } catch {
      if (isAlive) setFailed(true);
    } finally {
      isSending = false;
      if (isAlive) setWanted(undefined);
    }
  };
  const description = (name: string): string => {
    if (failed()) return t('profiles.only.failed');
    const current = group();
    const note = current && NOTES[current];
    const state = t(own() ? 'profiles.only.on' : 'profiles.only.off', { name });
    return note ? `${state} ${t(note, { name })}` : state;
  };

  return (
    <Show when={open()}>
      {(profile) => (
        <>
          <Show when={own() !== undefined}>
            <div class="ura-profile-scope">
              <PropertyGroup label={t('profiles.only.label', { name: profile().name })}>
                <PropertyRow
                  label={t('profiles.only.label', { name: profile().name })}
                  description={description(profile().name)}
                  leading={<ProfileTile icon={profile().icon} color={profile().color} />}
                >
                  <Switch
                    ariaLabel={t('profiles.only.label', { name: profile().name })}
                    checked={own() === true}
                    onChange={(next) => void change(next)}
                  />
                </PropertyRow>
              </PropertyGroup>
            </div>
          </Show>
          <Show when={SEPARATE_PAGES.has(props.page)}>
            <p class="ura-profile-here ura-profile-scope">
              <ProfileTile icon={profile().icon} color={profile().color} />
              <span>{t('profiles.hereSettings', { name: profile().name })}</span>
            </p>
          </Show>
        </>
      )}
    </Show>
  );
}
