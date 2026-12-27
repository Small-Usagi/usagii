import { type Message, PROTOCOL_VERSION, type ProjectRecord } from '@usagii/shared';
import type { WorktreeManager } from '../git/worktree-manager';
import type { WorkspaceInboundMessage } from '../workspace/service';
import { expectReply } from './outcome';

export interface RunWorktree {
  readonly path: string;
  readonly branch: string;
  /** Null when it could not be read; then the worktree is kept. */
  readonly headOid: string | null;
}

export interface RunWorktrees {
  create(project: ProjectRecord): Promise<RunWorktree>;
  /** False when it stays, because it has new commits or files. */
  removeUnchanged(project: ProjectRecord, worktree: RunWorktree): Promise<boolean>;
}

const REMOVE_TRIES = 3;

/**
 * @primitive createRunWorktrees
 * @invariants
 * - Made by the workspace service like any other worktree, so its folder and branch have the usual names.
 * - Files Git ignores, such as installed packages, don't count as a change.
 * - Windows holds a folder for a moment after an agent has quit, so removing is tried again. What is left after that
 *   is an unchanged copy; the answer is still true, because nothing should go on working in it.
 * @consumers `AutomationExecutor`
 */
export function createRunWorktrees(
  workspace: { handleCommand(message: WorkspaceInboundMessage): Promise<Message> },
  manager: Pick<WorktreeManager, 'pollStatusSafe' | 'removeWorktree'>,
  wait: () => Promise<unknown> = () => Bun.sleep(1_000),
): RunWorktrees {
  const statusOf = async ({ distro }: ProjectRecord, worktreePath: string) => {
    const status = await manager
      .pollStatusSafe({ worktreePath, ...(distro ? { distro } : {}) })
      .catch(() => null);
    return status?.skipped === false ? status : null;
  };
  return {
    async create(project) {
      const created = await workspace.handleCommand({
        v: PROTOCOL_VERSION,
        id: `automation-${crypto.randomUUID()}`,
        type: 'project.worktree.create',
        payload: { projectId: project.projectId },
      });
      const { worktreePath, branch } = expectReply(created, 'project.worktree.created').payload;
      const headOid = (await statusOf(project, worktreePath))?.headOid ?? null;
      return { path: worktreePath, branch, headOid };
    },
    async removeUnchanged(project, { path, branch, headOid }) {
      const status = await statusOf(project, path);
      if (!status || status.dirty || headOid === null || status.headOid !== headOid) return false;
      for (let i = 1; i <= REMOVE_TRIES; i += 1) {
        try {
          await manager.removeWorktree({
            repoPath: project.rootPath,
            ...(project.distro ? { distro: project.distro } : {}),
            worktreePath: path,
            deleteBranch: branch,
            // A first try may have got half way.
            force: i > 1,
          });
          break;
        } catch {
          if (i === REMOVE_TRIES)
            console.warn('automations: an unused worktree could not be removed');
          else await wait();
        }
      }
      return true;
    },
  };
}
