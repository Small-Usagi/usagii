/**
 * How the sessions pane arranges projects: their order, and the groups the user files them under.
 * Kept in localStorage (`usagii.sidebarLayout`) because the engine has no notion of groups yet.
 * Every function here is pure: it takes a layout and returns a new one.
 */

export const SIDEBAR_LAYOUT_KEY = 'usagii.sidebarLayout';

/** A named group of projects, shown as one collapsible block in the sessions pane. */
export interface SidebarGroup {
  readonly id: string;
  readonly name: string;
  readonly projectIds: readonly string[];
}

/** One entry at the top level of the pane: a group, or a project that is in no group. */
export type SidebarEntry =
  | { readonly kind: 'group'; readonly id: string }
  | { readonly kind: 'project'; readonly id: string };

export interface SidebarLayout {
  readonly groups: readonly SidebarGroup[];
  /** Top-level order. Projects inside a group are ordered by the group's own list. */
  readonly order: readonly SidebarEntry[];
}

export const EMPTY_LAYOUT: SidebarLayout = { groups: [], order: [] };

/** Where a dragged project or group lands: inside a group (or at the top level), at an index. */
export interface SidebarSlot {
  readonly groupId: string | null;
  readonly index: number;
}

const isEntry = (value: unknown): value is SidebarEntry =>
  typeof value === 'object' &&
  value !== null &&
  ((value as SidebarEntry).kind === 'group' || (value as SidebarEntry).kind === 'project') &&
  typeof (value as SidebarEntry).id === 'string';

const isGroup = (value: unknown): value is SidebarGroup =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as SidebarGroup).id === 'string' &&
  typeof (value as SidebarGroup).name === 'string' &&
  Array.isArray((value as SidebarGroup).projectIds) &&
  (value as SidebarGroup).projectIds.every((id) => typeof id === 'string');

/** Reads the stored layout; anything malformed reads as empty. */
export function readSidebarLayout(storage: Pick<Storage, 'getItem'> | undefined): SidebarLayout {
  try {
    const raw = storage?.getItem(SIDEBAR_LAYOUT_KEY);
    if (!raw) return EMPTY_LAYOUT;
    const parsed = JSON.parse(raw) as { groups?: unknown; order?: unknown };
    const groups = Array.isArray(parsed.groups) ? parsed.groups.filter(isGroup) : [];
    const order = Array.isArray(parsed.order) ? parsed.order.filter(isEntry) : [];
    return { groups, order };
  } catch {
    return EMPTY_LAYOUT;
  }
}

export function writeSidebarLayout(
  storage: Pick<Storage, 'setItem'> | undefined,
  layout: SidebarLayout,
): void {
  try {
    storage?.setItem(SIDEBAR_LAYOUT_KEY, JSON.stringify(layout));
  } catch {
    // Ignore storage quota errors.
  }
}

/**
 * Fits a stored layout to the projects that exist now: projects that are gone drop out, each
 * project sits in one place only, and new projects join the end of the top level.
 */
export function normalizeSidebarLayout(
  layout: SidebarLayout,
  projectIds: readonly string[],
): SidebarLayout {
  const known = new Set(projectIds);
  const placed = new Set<string>();
  const groups = layout.groups.map((group) => ({
    ...group,
    projectIds: group.projectIds.filter((id) => {
      if (!known.has(id) || placed.has(id)) return false;
      placed.add(id);
      return true;
    }),
  }));
  const groupIds = new Set(groups.map((group) => group.id));
  const seenGroups = new Set<string>();
  const order: SidebarEntry[] = [];
  for (const entry of layout.order) {
    if (entry.kind === 'group') {
      if (!groupIds.has(entry.id) || seenGroups.has(entry.id)) continue;
      seenGroups.add(entry.id);
      order.push(entry);
    } else if (known.has(entry.id) && !placed.has(entry.id)) {
      placed.add(entry.id);
      order.push(entry);
    }
  }
  // A group that lost its place in the order still shows, at the end.
  for (const group of groups) {
    if (!seenGroups.has(group.id)) order.push({ kind: 'group', id: group.id });
  }
  for (const id of projectIds) {
    if (!placed.has(id)) order.push({ kind: 'project', id });
  }
  return { groups, order };
}

/** The group a project is filed under, if any. */
export function groupOfProject(layout: SidebarLayout, projectId: string): string | null {
  return layout.groups.find((group) => group.projectIds.includes(projectId))?.id ?? null;
}

function withoutProject(layout: SidebarLayout, projectId: string): SidebarLayout {
  return {
    groups: layout.groups.map((group) =>
      group.projectIds.includes(projectId)
        ? { ...group, projectIds: group.projectIds.filter((id) => id !== projectId) }
        : group,
    ),
    order: layout.order.filter((entry) => !(entry.kind === 'project' && entry.id === projectId)),
  };
}

const clampIndex = (index: number, length: number): number =>
  Math.max(0, Math.min(length, Math.floor(index)));

/**
 * Moves a project into a group or to the top level. `slot.index` counts positions in the target
 * list as it is before the move, so dropping "before item 3" passes 3 either way.
 */
export function moveProject(
  layout: SidebarLayout,
  projectId: string,
  slot: SidebarSlot,
): SidebarLayout {
  if (slot.groupId !== null && !layout.groups.some((group) => group.id === slot.groupId)) {
    return layout;
  }
  // Index as seen before the move: removing the project first shifts later items up by one.
  const sourceGroup = groupOfProject(layout, projectId);
  const sourceIndex =
    sourceGroup === slot.groupId
      ? slot.groupId === null
        ? layout.order.findIndex((entry) => entry.kind === 'project' && entry.id === projectId)
        : (layout.groups
            .find((group) => group.id === slot.groupId)
            ?.projectIds.indexOf(projectId) ?? -1)
      : -1;
  const index = sourceIndex >= 0 && sourceIndex < slot.index ? slot.index - 1 : slot.index;
  const base = withoutProject(layout, projectId);
  if (slot.groupId === null) {
    const order = [...base.order];
    order.splice(clampIndex(index, order.length), 0, { kind: 'project', id: projectId });
    return { ...base, order };
  }
  return {
    ...base,
    groups: base.groups.map((group) => {
      if (group.id !== slot.groupId) return group;
      const projectIds = [...group.projectIds];
      projectIds.splice(clampIndex(index, projectIds.length), 0, projectId);
      return { ...group, projectIds };
    }),
  };
}

/**
 * Turns a top-level index as the pane shows it into an index into `layout.order`, where the pane
 * shows only the entries that `shown` accepts (saved projects that have not loaded yet are hidden).
 * Hidden entries keep their place relative to the shown entry that follows them.
 */
export function savedTopLevelIndex(
  layout: SidebarLayout,
  visibleIndex: number,
  shown: (entry: SidebarEntry) => boolean,
): number {
  let seen = 0;
  for (let i = 0; i < layout.order.length; i += 1) {
    const entry = layout.order[i];
    if (!entry || !shown(entry)) continue;
    if (seen === visibleIndex) return i;
    seen += 1;
  }
  return layout.order.length;
}

/** Moves a group to another top-level position (index as seen before the move). */
export function moveGroup(layout: SidebarLayout, groupId: string, index: number): SidebarLayout {
  const from = layout.order.findIndex((entry) => entry.kind === 'group' && entry.id === groupId);
  if (from < 0) return layout;
  const order = layout.order.filter((_, i) => i !== from);
  const to = from < index ? index - 1 : index;
  order.splice(clampIndex(to, order.length), 0, { kind: 'group', id: groupId });
  return { ...layout, order };
}

/** Adds an empty group at the top of the pane. */
export function addGroup(layout: SidebarLayout, id: string, name: string): SidebarLayout {
  return {
    groups: [...layout.groups, { id, name, projectIds: [] }],
    order: [{ kind: 'group', id }, ...layout.order],
  };
}

export function renameGroup(layout: SidebarLayout, groupId: string, name: string): SidebarLayout {
  const trimmed = name.trim();
  if (!trimmed) return layout;
  return {
    ...layout,
    groups: layout.groups.map((group) =>
      group.id === groupId ? { ...group, name: trimmed } : group,
    ),
  };
}

/** Removes a group; its projects stay, at the group's place in the top level. */
export function removeGroup(layout: SidebarLayout, groupId: string): SidebarLayout {
  const group = layout.groups.find((item) => item.id === groupId);
  if (!group) return layout;
  const order: SidebarEntry[] = [];
  for (const entry of layout.order) {
    if (entry.kind === 'group' && entry.id === groupId) {
      for (const id of group.projectIds) order.push({ kind: 'project', id });
    } else {
      order.push(entry);
    }
  }
  return { groups: layout.groups.filter((item) => item.id !== groupId), order };
}
