import {
  PROJECT_OVERRIDES_DEFAULTS,
  type ProjectOverrides,
  type ProjectRecord,
  SUBAGENT_COLOR_IDS,
  type SubagentColorId,
} from '@usagii/shared';
import { createEffect } from 'solid-js';
import type { AppSetting } from './app-settings';

/** A random color among those the fewest projects have, so new projects differ while colors are left. */
export function pickProjectColor(
  taken: readonly SubagentColorId[],
  random: () => number = Math.random,
): SubagentColorId {
  const uses = (color: SubagentColorId): number => taken.filter((other) => other === color).length;
  const fewest = Math.min(...SUBAGENT_COLOR_IDS.map(uses));
  const free = SUBAGENT_COLOR_IDS.filter((color) => uses(color) === fewest);
  return free[Math.floor(random() * free.length)] ?? SUBAGENT_COLOR_IDS[0];
}

/**
 * @primitive createProjectColoring
 * @invariants
 * - A project's color and icon are fields of its own `project` settings, so they stay the same everywhere.
 * - A project without a color, however it was added, gets a random one once and keeps it until the user picks another.
 * - Call it in a component body or another owner: it watches the project list.
 * @consumers `sessionDrawers`
 */
export function createProjectColoring(
  projects: () => readonly Pick<ProjectRecord, 'rootPath'>[],
  setting: Pick<AppSetting<'project'>, 'value' | 'ready' | 'save'>,
  random?: () => number,
): void {
  // One try per project, so a save that fails is not repeated without end.
  const tried = new Set<string>();
  createEffect(
    () =>
      setting.ready()
        ? projects().map(({ rootPath }) => ({ rootPath, color: setting.value(rootPath).color }))
        : [],
    (list) => {
      const taken = list.flatMap(({ color }) => color ?? []);
      for (const { rootPath, color } of list) {
        if (color !== null || tried.has(rootPath)) continue;
        tried.add(rootPath);
        const next = pickProjectColor(taken, random);
        taken.push(next);
        void setting.save({ color: next }, rootPath);
      }
    },
  );
}

/** What a project changes about the app: all but its look, which is its own and never follows the app. */
export function withoutLook(own: ProjectOverrides): Omit<ProjectOverrides, 'color' | 'icon'> {
  const { color: _color, icon: _icon, ...rest } = own;
  return rest;
}

/** Everything of a project follows the app again; its look stays. */
export function resetProject(
  root: string,
  setting: Pick<AppSetting<'project'>, 'reset'>,
  others: readonly {
    readonly reset: (options: { readonly project: string }) => Promise<boolean>;
  }[],
): void {
  const fields = Object.keys(withoutLook(PROJECT_OVERRIDES_DEFAULTS)) as (keyof ProjectOverrides)[];
  void setting.reset({ project: root, fields });
  for (const other of others) void other.reset({ project: root });
}
