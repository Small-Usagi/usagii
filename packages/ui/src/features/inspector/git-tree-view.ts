import { createSignal } from 'solid-js';

/**
 * How the Inspector's git card shows its commit tree:
 * - `detailed`: two-line rows with subject and age, then branch tag and short id.
 * - `compact`: one-line rows with subject and age only.
 * - `hidden`: no tree at all.
 */
export type GitTreeView = 'detailed' | 'compact' | 'hidden';

export const GIT_TREE_VIEWS: readonly GitTreeView[] = ['hidden', 'compact', 'detailed'];

/** localStorage key for the person's choice; kept on this device only. */
export const GIT_TREE_VIEW_STORAGE_KEY = 'usagii.inspectorGitTree';

const DEFAULT_VIEW: GitTreeView = 'detailed';

function isGitTreeView(value: unknown): value is GitTreeView {
  return value === 'detailed' || value === 'compact' || value === 'hidden';
}

/** The stored choice, or `detailed` when nothing valid is stored or storage cannot be read. */
export function readGitTreeView(): GitTreeView {
  try {
    const raw = window.localStorage.getItem(GIT_TREE_VIEW_STORAGE_KEY);
    return isGitTreeView(raw) ? raw : DEFAULT_VIEW;
  } catch {
    return DEFAULT_VIEW;
  }
}

function writeGitTreeView(view: GitTreeView): void {
  try {
    window.localStorage.setItem(GIT_TREE_VIEW_STORAGE_KEY, view);
  } catch {
    // Storage can be full or blocked; the choice still holds until the app reloads.
  }
}

/** A signal for the choice that saves each change. */
export function createGitTreeView(): readonly [() => GitTreeView, (view: GitTreeView) => void] {
  const [view, setView] = createSignal<GitTreeView>(readGitTreeView());
  const update = (next: GitTreeView): void => {
    setView(next);
    writeGitTreeView(next);
  };
  return [view, update];
}
