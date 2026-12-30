/** A project's own icon in its own color, wherever the app names a project. */
import { Dynamic, type JSX } from '@solidjs/web';
import type { ProjectIcon } from '@usagii/shared';
import { createMemo, useContext } from 'solid-js';
import { AppSettingsContext } from '../../lib/app-settings';
import {
  BookOpen,
  Bot,
  Briefcase,
  Camera,
  Code,
  FlaskConical,
  Folder,
  Gamepad,
  Globe,
  Home,
  Leaf,
  Music,
  Package,
  Palette,
  Rocket,
  Smartphone,
  SquareTerminal,
  Star,
} from '../../primitives/icon';

export const PROJECT_GLYPHS: Readonly<Record<ProjectIcon, typeof Folder>> = {
  folder: Folder,
  code: Code,
  terminal: SquareTerminal,
  globe: Globe,
  phone: Smartphone,
  package: Package,
  bot: Bot,
  game: Gamepad,
  flask: FlaskConical,
  book: BookOpen,
  palette: Palette,
  music: Music,
  camera: Camera,
  rocket: Rocket,
  briefcase: Briefcase,
  home: Home,
  leaf: Leaf,
  star: Star,
};

/** Reads the look from the project's settings; a plain folder until they are loaded, or where there are none. */
export function ProjectMark(props: {
  /** The project's folder, which its settings are kept under. */
  readonly root: string | null | undefined;
  /** Size of the icon, such as `w-4 h-4`. */
  readonly class: string;
}): JSX.Element {
  const setting = useContext(AppSettingsContext)?.setting('project');
  const look = createMemo(() => (setting && props.root ? setting.value(props.root) : null));
  return (
    <span
      class="inline-flex shrink-0 ura-role-tint ura-role-ink"
      data-role-color={look()?.color ?? undefined}
      data-project-icon={look()?.icon ?? 'folder'}
      aria-hidden="true"
    >
      <Dynamic
        component={PROJECT_GLYPHS[look()?.icon ?? 'folder']}
        class={`stroke-icon ${props.class}`}
      />
    </span>
  );
}
