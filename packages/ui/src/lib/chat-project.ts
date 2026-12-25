import type { ProjectOverrides } from '@usagii/shared';
import { createEffect, createMemo, onCleanup } from 'solid-js';
import type { AppRpc } from './app-rpc';
import type { AppSettings } from './app-settings';
import { createSyncedSignal } from './sync-signal';
import type { WorkspaceSession } from './workspace-session';

interface ChatHome {
  readonly project: string | null;
  /** Where the chat works: the project's folder or one of its worktrees. */
  readonly folder: string | null;
}

/** The project the open chat belongs to, and what that project changes for itself. */
export interface ChatProject {
  /** Root folder of the project; `null` for a chat without one, or until the engine answered. */
  root(): string | null;
  /** The project's own choices; every field that is `null` follows the app. */
  own(): ProjectOverrides | null;
  /** Project and folder of the open chat; `null` for a draft, a chat without a project, or until the engine answered. */
  home(): { readonly project: string; readonly folder: string } | null;
  /** Records where a chat that was just created runs, so nothing waits for the engine. */
  remember(threadId: string, project: string | null, folder?: string | null): void;
}

/**
 * @primitive createChatProject
 * @invariants
 * - A new chat belongs to the project picked for it; an existing one to the project the engine bound it to, asked once
 *   per chat. The sidebar's own grouping is never used, because it can be changed without moving the chat.
 * - What `remember` was told wins over an answer that was asked for before the chat had its folder.
 * @consumers `AppShell` (permission, send mode, visual replies, browser defaults), `followChatProject`
 */
export function createChatProject(deps: {
  readonly rpc: AppRpc;
  readonly settings: AppSettings;
  readonly threadId: () => string | null;
  readonly draftRoot: () => string | null;
}): ChatProject {
  const [known, setKnown] = createSyncedSignal<Readonly<Record<string, ChatHome>>>({});
  const remember = (threadId: string, project: string | null, folder = project): void => {
    setKnown((prev) => ({ ...prev, [threadId]: { project, folder } }));
  };
  let alive = true;
  onCleanup(() => {
    alive = false;
  });
  createEffect(deps.threadId, (threadId) => {
    if (!threadId || Object.hasOwn(known(), threadId)) return;
    void deps.rpc.call('project.ofChat', { chat: { threadId } }).then(
      ({ project, folder }) => {
        if (alive && !Object.hasOwn(known(), threadId)) remember(threadId, project, folder);
      },
      () => undefined,
    );
  });
  const root = (): string | null => {
    const threadId = deps.threadId();
    return threadId ? (known()[threadId]?.project ?? null) : deps.draftRoot();
  };
  return {
    root,
    own() {
      const project = root();
      return project ? deps.settings.setting('project').value(project) : null;
    },
    home() {
      const threadId = deps.threadId();
      const { project, folder } = (threadId && known()[threadId]) || {};
      return project ? { project, folder: folder ?? project } : null;
    },
    remember,
  };
}

/**
 * @primitive followChatProject
 * @invariants
 * - Opening a chat brings its project and folder to the side panels (files, Git, inspector, new terminals). A worktree
 *   that is gone falls back to the project's own folder.
 * - Only opening a chat does this: picking another project or worktree while it stays open is kept.
 * - A chat without a project, and a new-session draft, leave the panels alone.
 * @consumers `AppShell`
 */
export function followChatProject(deps: {
  readonly chat: Pick<ChatProject, 'home'>;
  readonly threadId: () => string | null;
  readonly workspace: Pick<
    WorkspaceSession,
    'projects' | 'activeProjectId' | 'activeWorktreePath' | 'selectProject'
  >;
}): void {
  const { chat, workspace } = deps;
  const target = createMemo(
    () => {
      const home = chat.home();
      const project = home && workspace.projects().find((item) => item.rootPath === home.project);
      return project
        ? { threadId: deps.threadId(), projectId: project.projectId, folder: home.folder }
        : null;
    },
    {
      // The project list refreshes on its own; that is not a chat being opened.
      equals: (a, b) =>
        a?.threadId === b?.threadId && a?.projectId === b?.projectId && a?.folder === b?.folder,
    },
  );
  createEffect(target, (next) => {
    if (!next) return undefined;
    const { projectId, folder } = next;
    if (workspace.activeProjectId() === projectId && workspace.activeWorktreePath() === folder) {
      return undefined;
    }
    let active = true;
    void workspace.selectProject(projectId, folder).then((result) => {
      if (active && result === 'failed') void workspace.selectProject(projectId);
    });
    return () => {
      active = false;
    };
  });
}
