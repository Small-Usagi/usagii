import { createEffect, createSignal } from 'solid-js';
import { createSyncedSignal } from './sync-signal';

/** A new object per request, so asking twice counts twice. */
type ProjectRequest = { readonly projectId: string } | null;
/** What was asked for; `null` once the shell took it. */
const [request, setRequest] = createSyncedSignal<ProjectRequest>(null);
/** The project Settings may open on; `null` once the Project page took it. */
const [allowed, setAllowed] = createSyncedSignal<ProjectRequest>(null);

/**
 * @primitive openProjectSettings
 * @invariants Any view can ask for one project's settings; the shell opens Settings on the Project page, and that
 * page picks the project. The page keeps its project until the shell calls `pick`, so unsaved text is asked about first.
 * @consumers `sessionDrawers` (Edit project), `registerShellSettings`, `<ProjectPage />`
 */
export const openProjectSettings = (projectId: string): void => {
  setRequest({ projectId });
};

/**
 * Runs `open` once for each request; `pick` hands the project to the Project page. A request whose `pick` is never
 * called is dropped. Call it from a component or controller body.
 */
export const onProjectSettingsRequest = (open: (pick: () => void) => void): void => {
  createEffect(request, (asked) => {
    if (!asked) return;
    setRequest(null);
    open(() => setAllowed(asked));
  });
};

/** The Project page's picked project, which an allowed request sets. */
export function createPickedProject() {
  const [picked, setPicked] = createSignal<string | null>(null);
  createEffect(allowed, (asked) => {
    if (!asked) return;
    setPicked(asked.projectId);
    setAllowed(null);
  });
  return [picked, setPicked] as const;
}
