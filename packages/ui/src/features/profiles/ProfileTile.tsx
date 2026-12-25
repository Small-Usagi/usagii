/** A profile's icon in its color, in the tile every settings row uses. */
import type { JSX } from '@solidjs/web';
import { Dynamic } from '@solidjs/web';
import type { Profile, ProfileIcon } from '@usagii/shared';
import { For } from 'solid-js';
import { Briefcase, Code, Home, User } from '../../primitives/icon';

export const PROFILE_GLYPHS: Readonly<Record<ProfileIcon, typeof Home>> = {
  home: Home,
  briefcase: Briefcase,
  code: Code,
  user: User,
};

/** A list from a newer version may name an icon this one doesn't have. */
const glyphOf = (icon: string): typeof Home =>
  Object.hasOwn(PROFILE_GLYPHS, icon) ? PROFILE_GLYPHS[icon as ProfileIcon] : User;

export function ProfileTile(props: Pick<Profile, 'icon' | 'color'>): JSX.Element {
  return (
    <span
      class="ura-prop-icon ura-role-tint ura-profile-tile"
      data-role-color={props.color}
      aria-hidden="true"
    >
      <Dynamic component={glyphOf(props.icon)} class="stroke-icon w-4 h-4" aria-hidden="true" />
    </span>
  );
}

/** Small tiles in the profiles' colors, at most three and overlapping; for a control or a line of text. */
export function ProfileMark(props: {
  readonly profiles: readonly Pick<Profile, 'icon' | 'color'>[];
}): JSX.Element {
  return (
    <span class="ura-profile-mark" aria-hidden="true">
      <For each={props.profiles.slice(0, 3)} keyed={false}>
        {(profile) => (
          <span
            class="ura-prop-icon ura-role-tint ura-profile-tile"
            data-role-color={profile().color}
          >
            <Dynamic component={glyphOf(profile().icon)} class="stroke-icon w-3 h-3" />
          </span>
        )}
      </For>
    </span>
  );
}
