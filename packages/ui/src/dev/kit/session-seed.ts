/** Files the kit's sample sessions under projects, folders and groups, in the storage the sessions pane reads. */
import {
  type ProjectIcon,
  type ProjectOverrides,
  type ProjectRecord,
  projectOverridesSchema,
} from '@usagii/shared';
import { createSignal } from 'solid-js';
import {
  addFolder,
  readFolderState,
  setThreadFolder,
  writeFolderState,
} from '../../components/chat/sidebar/sidebar-folders';
import {
  addGroup,
  moveProject,
  readSidebarLayout,
  writeSidebarLayout,
} from '../../components/chat/sidebar/sidebar-layout';
import type { AppSetting, AppSettings } from '../../lib/app-settings';
import { createProjectColoring } from '../../lib/project-look';
import { KIT_PROJECTS, type KitThread } from './session-samples';

/** The sample group the kit files the two usagii projects under. */
const KIT_GROUP = { id: 'kit-group-work', name: 'Work', projectIds: ['kit-usagii', 'kit-site'] };

/**
 * The sidebar remembers which project and worktree each chat belongs to in local storage. The kit
 * adds its own kit- chats to those maps, keeping every other entry, so the sample chats sit under
 * their projects without touching real ones.
 */
export function seedStoredMap(key: string, entries: Record<string, string>): void {
  try {
    const raw = window.localStorage.getItem(key);
    const parsed = raw ? (JSON.parse(raw) as unknown) : {};
    const current =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    window.localStorage.setItem(key, JSON.stringify({ ...current, ...entries }));
  } catch {
    // Storage may be off; the chats then show under Chats instead of their projects.
  }
}

export function seedThreadMaps(threads: readonly KitThread[]): void {
  const projects: Record<string, string> = {};
  const worktrees: Record<string, string> = {};
  const branches: Record<string, string> = {};
  for (const thread of threads) {
    if (thread.project) projects[thread.threadId] = thread.project;
    if (thread.worktree) worktrees[thread.threadId] = thread.worktree;
    if (thread.branch) branches[thread.threadId] = thread.branch;
  }
  seedStoredMap('usagii.threadProjects', projects);
  seedStoredMap('usagii.threadWorktrees', worktrees);
  seedStoredMap('usagii.threadBranches', branches);
  seedKitGroup();
  seedKitFolders();
}

/** Two folders in the first project, one of them empty, unless the kit's folders were seeded before. */
function seedKitFolders(): void {
  try {
    const state = readFolderState(window.localStorage);
    if (state.folders.some((folder) => folder.projectId === 'kit-usagii')) return;
    let next = addFolder(state, 'kit-folder-later', 'kit-usagii', 'Later');
    next = addFolder(next, 'kit-folder-ci', 'kit-usagii', 'CI and tests');
    next = setThreadFolder(next, 'kit-more-0', 'kit-folder-ci');
    next = setThreadFolder(next, 'kit-more-2', 'kit-folder-ci');
    writeFolderState(window.localStorage, next);
  } catch {
    // Storage may be off; the sessions then show without folders.
  }
}

/**
 * Files the usagii projects under a sample Work group, once: if the stored layout already places
 * any kit project (you moved one, or deleted the group), the kit leaves your arrangement alone.
 */
function seedKitGroup(): void {
  try {
    const storage = window.localStorage;
    const layout = readSidebarLayout(storage);
    const kitIds = new Set(KIT_PROJECTS.map((project) => project.projectId));
    const placed =
      layout.order.some((entry) => kitIds.has(entry.id)) ||
      layout.groups.some(
        (group) => group.id === KIT_GROUP.id || group.projectIds.some((id) => kitIds.has(id)),
      );
    if (placed) return;
    let next = addGroup(layout, KIT_GROUP.id, KIT_GROUP.name);
    for (const [index, projectId] of KIT_GROUP.projectIds.entries()) {
      next = moveProject(next, projectId, { groupId: KIT_GROUP.id, index });
    }
    writeSidebarLayout(storage, addGroup(next, 'kit-group-clients', 'Client work'));
  } catch {
    // Storage may be off; the projects then show without the group.
  }
}

const KIT_ICONS: Readonly<Record<string, ProjectIcon>> = {
  'kit-site': 'globe',
  'kit-notes': 'book',
};

/** The app's settings with random project colors, kept in memory. The sessions pane only reads `project`. */
export function createKitAppSettings(projects: () => readonly ProjectRecord[]): AppSettings {
  const [saved, setSaved] = createSignal<Readonly<Record<string, Partial<ProjectOverrides>>>>(
    Object.fromEntries(
      KIT_PROJECTS.map(({ projectId, rootPath }) => [
        rootPath,
        { icon: KIT_ICONS[projectId] ?? null },
      ]),
    ),
  );
  const project: Pick<AppSetting<'project'>, 'ready' | 'value' | 'save'> = {
    ready: () => true,
    value: (root) => projectOverridesSchema.parse(saved()[root ?? ''] ?? {}),
    save: async (patch, root) => {
      setSaved((all) => ({ ...all, [root ?? '']: { ...all[root ?? ''], ...patch } }));
      return true;
    },
  };
  createProjectColoring(projects, project);
  return { setting: () => project } as unknown as AppSettings;
}
