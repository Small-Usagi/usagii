import {
  PROJECT_OVERRIDES_DEFAULTS,
  type ProjectRecord,
  SUBAGENT_COLOR_IDS,
  type SubagentColorId,
} from '@usagii/shared';
import { createEffect } from 'solid-js';
import type { AppSetting } from './app-settings';

export interface ProjectColors {
  /** The project's color; null until it has one. Reactive. */
  readonly of: (projectId: string) => SubagentColorId | null;
  readonly set: (projectId: string, color: SubagentColorId) => void;
}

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
 * @primitive createProjectColors
 * @invariants
 * - A project's color is the `color` field of its own `project` settings, so it stays the same everywhere.
 * - A project without one, however it was added, gets a random color once and keeps it until the user picks another.
 * - Call it in a component body or another owner: it watches the project list.
 * @consumers `sessionDrawers` (project icons, the project menu and the session card)
 */
export function createProjectColors(
  projects: () => readonly Pick<ProjectRecord, 'projectId' | 'rootPath'>[],
  setting: Pick<AppSetting<'project'>, 'value' | 'ready' | 'save'>,
  random?: () => number,
): ProjectColors {
  const colorAt = (root: string): SubagentColorId | null => setting.value(root).color;
  // One try per project, so a save that fails is not repeated without end.
  const tried = new Set<string>();

  createEffect(
    () =>
      setting.ready()
        ? projects().map(({ rootPath }) => ({ rootPath, color: colorAt(rootPath) }))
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

  const rootOf = (projectId: string): string | undefined =>
    projects().find((project) => project.projectId === projectId)?.rootPath;
  return {
    of: (projectId) => {
      const root = rootOf(projectId);
      return root === undefined ? null : colorAt(root);
    },
    set: (projectId, color) => {
      const root = rootOf(projectId);
      if (root !== undefined) void setting.save({ color }, root);
    },
  };
}

/** Everything of a project follows the app again. Its color stays: that is its look, not a difference from the app. */
export function resetProject(
  root: string,
  setting: Pick<AppSetting<'project'>, 'reset'>,
  others: readonly {
    readonly reset: (options: { readonly project: string }) => Promise<boolean>;
  }[],
): void {
  const { color: _look, ...fields } = PROJECT_OVERRIDES_DEFAULTS;
  void setting.reset({
    project: root,
    fields: Object.keys(fields) as (keyof typeof fields)[],
  });
  for (const other of others) void other.reset({ project: root });
}
