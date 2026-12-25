/** A profile's icon in its color, in the tile every settings row uses. */
import type { JSX } from '@solidjs/web';
import { Dynamic } from '@solidjs/web';
import type { Profile, ProfileIcon } from '@usagii/shared';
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

/** The icon alone, for a list row or a line of text. */
export function ProfileGlyph(props: Pick<Profile, 'icon'>): JSX.Element {
  return <Dynamic component={glyphOf(props.icon)} class="stroke-icon w-4 h-4" aria-hidden="true" />;
}

export function ProfileTile(props: Pick<Profile, 'icon' | 'color'>): JSX.Element {
  return (
    <span
      class="ura-prop-icon ura-role-tint ura-profile-tile"
      data-role-color={props.color}
      aria-hidden="true"
    >
      <ProfileGlyph icon={props.icon} />
    </span>
  );
}
