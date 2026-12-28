import { expect, test } from 'bun:test';
import { createRoot } from 'solid-js';
import { createWorkspaceSession } from '../src/lib/workspace-session';

const project = (id: string) => ({
  projectId: id,
  name: id,
  rootPath: `C:\\${id}`,
  envKind: 'windows',
  distro: null,
  defaultBranch: 'main',
  createdAt: 1,
  updatedAt: 1,
});

test("another project never lists the previous one's branches", async () => {
  const projects = [project('one'), project('two')];
  const ipc = {
    listProjects: async () => ({ projects, activeProjectId: 'one' }),
    selectProject: async (projectId: string) => ({ projects, activeProjectId: projectId }),
    listExplorer: async (rootPath: string) => ({ rootPath, relPath: '', entries: [] }),
    getGitStatus: async () => null,
    getGitDiff: async () => null,
    getGitLog: async () => null,
    getGitBranches: async () => ({ branches: ['main', 'only-in-one'] }),
  } as unknown as Parameters<typeof createWorkspaceSession>[0];
  await createRoot(async (dispose) => {
    try {
      const session = createWorkspaceSession(ipc);
      await session.load();
      await session.loadBranches();
      expect(session.branches()).toEqual(['main', 'only-in-one']);
      await session.selectProject('two');
      expect(session.activeProjectId()).toBe('two');
      expect(session.branches()).toEqual([]);
    } finally {
      dispose();
    }
  });
});
