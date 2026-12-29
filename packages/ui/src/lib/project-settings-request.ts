import { createEffect, createSignal } from 'solid-js';
import { createSyncedSignal } from './sync-signal';

/** The project Settings should open on; `null` once the Project page took it. A new object per request, so asking twice counts twice. */
const [request, setRequest] = createSyncedSignal<{ readonly projectId: string } | null>(null);

/**
 * @primitive openProjectSettings
 * @invariants Any view can ask for one project's settings; the shell opens Settings on the Project page, and that
 * page picks the project and clears the request.
 * @consumers `sessionDrawers` (Edit project), `registerShellSettings`, `<ProjectPage />`
 */
export const openProjectSettings = (projectId: string): void => {
  setRequest({ projectId });
};

/** Runs `open` for each request. Call it from a component or controller body. */
export const onProjectSettingsRequest = (open: () => void): void => {
  createEffect(request, (asked) => {
    if (asked) open();
  });
};

/** The Project page's picked project, which a request sets. */
export function createPickedProject() {
  const [picked, setPicked] = createSignal<string | null>(null);
  createEffect(request, (asked) => {
    if (!asked) return;
    setPicked(asked.projectId);
    setRequest(null);
  });
  return [picked, setPicked] as const;
}
