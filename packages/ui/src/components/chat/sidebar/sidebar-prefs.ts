/** What the sessions pane remembers in `localStorage`: the helpers, and the choices of its settings menu. */
import { SORT_MODES, type ThreadSortMode } from './sidebar-sort';

/** How the pane lays projects out: every project under its group, one project at a time, or by day. */
export type SidebarDisplayMode = 'grouped' | 'segmented' | 'date';
export const MODE_ORDER: readonly SidebarDisplayMode[] = ['grouped', 'segmented', 'date'];

const DISPLAY_MODE_KEY = 'usagii.sidebarDisplayMode';
const SORT_KEY = 'usagii.threadSort';
const LIST_LIMIT_KEY = 'usagii.sidebarListLimit';

/** Sessions a list shows before its "Show more" button; 0 shows all. */
export const LIST_LIMITS = [4, 6, 10, 15, 0] as const;
export type SidebarListLimit = (typeof LIST_LIMITS)[number];
export const DEFAULT_LIST_LIMIT: SidebarListLimit = 6;

export const localStore = (): Storage | undefined => {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
};

export function readStoredString(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeStoredString(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Storage can be full or unavailable; the choice still holds for this visit.
  }
}

export function readStoredMap(key: string): Record<string, string> {
  try {
    const parsed = JSON.parse(readStoredString(key) ?? 'null') as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      ),
    );
  } catch {
    return {};
  }
}

export const writeStoredMap = (key: string, value: Record<string, string>): void =>
  writeStoredString(key, JSON.stringify(value));

export const readDisplayMode = (): SidebarDisplayMode =>
  MODE_ORDER.find((mode) => mode === readStoredString(DISPLAY_MODE_KEY)) ?? 'grouped';
export const writeDisplayMode = (mode: SidebarDisplayMode): void =>
  writeStoredString(DISPLAY_MODE_KEY, mode);

export const readSortMode = (): ThreadSortMode =>
  SORT_MODES.find((mode) => mode === readStoredString(SORT_KEY)) ?? 'newest';
export const writeSortMode = (mode: ThreadSortMode): void => writeStoredString(SORT_KEY, mode);

export const readListLimit = (): SidebarListLimit =>
  LIST_LIMITS.find((limit) => String(limit) === readStoredString(LIST_LIMIT_KEY)) ??
  DEFAULT_LIST_LIMIT;
export const writeListLimit = (limit: SidebarListLimit): void =>
  writeStoredString(LIST_LIMIT_KEY, String(limit));
