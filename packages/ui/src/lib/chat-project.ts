import type { ProjectOverrides } from '@usagii/shared';
import { createEffect, onCleanup } from 'solid-js';
import type { AppRpc } from './app-rpc';
import type { AppSettings } from './app-settings';
import { createSyncedSignal } from './sync-signal';

/** The project the open chat belongs to, and what that project changes for itself. */
export interface ChatProject {
  /** Root folder of the project; `null` for a chat without one, or until the engine answered. */
  root(): string | null;
  /** The project's own choices; every field that is `null` follows the app. */
  own(): ProjectOverrides | null;
  /** Records where a chat that was just created runs, so nothing waits for the engine. */
  remember(threadId: string, root: string | null): void;
}

/**
 * @primitive createChatProject
 * @invariants
 * - A new chat belongs to the project picked for it; an existing one to the project the engine bound it to, asked once
 *   per chat. The sidebar's own grouping is never used, because it can be changed without moving the chat.
 * @consumers `AppShell` (permission, send mode, visual replies, browser defaults)
 */
export function createChatProject(deps: {
  readonly rpc: AppRpc;
  readonly settings: AppSettings;
  readonly threadId: () => string | null;
  readonly draftRoot: () => string | null;
}): ChatProject {
  const [known, setKnown] = createSyncedSignal<Readonly<Record<string, string | null>>>({});
  const remember = (threadId: string, root: string | null): void => {
    setKnown((prev) => ({ ...prev, [threadId]: root }));
  };
  let alive = true;
  onCleanup(() => {
    alive = false;
  });
  createEffect(deps.threadId, (threadId) => {
    if (!threadId || Object.hasOwn(known(), threadId)) return;
    void deps.rpc.call('project.ofChat', { chat: { threadId } }).then(
      ({ project }) => {
        if (alive) remember(threadId, project);
      },
      () => undefined,
    );
  });
  const root = (): string | null => {
    const threadId = deps.threadId();
    return threadId ? (known()[threadId] ?? null) : deps.draftRoot();
  };
  return {
    root,
    own() {
      const project = root();
      return project ? deps.settings.setting('project').value(project) : null;
    },
    remember,
  };
}
