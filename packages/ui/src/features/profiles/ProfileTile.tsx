/** A profile's own image, or its icon in its color, in the tile every settings row uses. */
import type { JSX } from '@solidjs/web';
import { Dynamic } from '@solidjs/web';
import type { Profile, ProfileIcon } from '@usagii/shared';
import { For, Show } from 'solid-js';
import {
  BookOpen,
  Bot,
  Brain,
  Briefcase,
  Building,
  Camera,
  Code,
  Coffee,
  Compass,
  FlaskConical,
  Gamepad,
  GraduationCap,
  Heart,
  Home,
  Leaf,
  Lightbulb,
  Music,
  Palette,
  Rocket,
  ShoppingBag,
  SquareTerminal,
  Star,
  User,
  Users,
} from '../../primitives/icon';

export const PROFILE_GLYPHS: Readonly<Record<ProfileIcon, typeof Home>> = {
  home: Home,
  briefcase: Briefcase,
  code: Code,
  user: User,
  team: Users,
  building: Building,
  school: GraduationCap,
  camera: Camera,
  music: Music,
  game: Gamepad,
  coffee: Coffee,
  shopping: ShoppingBag,
  rocket: Rocket,
  heart: Heart,
  leaf: Leaf,
  book: BookOpen,
  terminal: SquareTerminal,
  bot: Bot,
  brain: Brain,
  flask: FlaskConical,
  lightbulb: Lightbulb,
  compass: Compass,
  palette: Palette,
  star: Star,
};

/** A list from a newer version may name an icon this one doesn't have. */
const glyphOf = (icon: string): typeof Home =>
  Object.hasOwn(PROFILE_GLYPHS, icon) ? PROFILE_GLYPHS[icon as ProfileIcon] : User;

type Look = Pick<Profile, 'icon' | 'color' | 'image'>;

function Picture(props: { readonly look: Look; readonly glyphClass: string }): JSX.Element {
  return (
    <Show
      when={props.look.image}
      fallback={
        <Dynamic component={glyphOf(props.look.icon)} class={props.glyphClass} aria-hidden="true" />
      }
    >
      {(image) => <img class="ura-profile-image" src={image()} alt="" draggable="false" />}
    </Show>
  );
}

export function ProfileTile(props: Look): JSX.Element {
  return (
    <span
      class="ura-prop-icon ura-role-tint ura-profile-tile"
      data-role-color={props.color}
      aria-hidden="true"
    >
      <Picture look={props} glyphClass="stroke-icon w-4 h-4" />
    </span>
  );
}

/** Small tiles in the profiles' colors, at most three and overlapping; for a control or a line of text. */
export function ProfileMark(props: { readonly profiles: readonly Look[] }): JSX.Element {
  return (
    <span class="ura-profile-mark" aria-hidden="true">
      <For each={props.profiles.slice(0, 3)} keyed={false}>
        {(profile) => (
          <span
            class="ura-prop-icon ura-role-tint ura-profile-tile"
            data-role-color={profile().color}
          >
            <Picture look={profile()} glyphClass="stroke-icon w-3 h-3" />
          </span>
        )}
      </For>
    </span>
  );
}
