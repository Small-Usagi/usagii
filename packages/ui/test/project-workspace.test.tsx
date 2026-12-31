import { afterEach, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import { DEFAULT_APPEARANCE_SETTINGS, type ProjectRecord } from '@usagii/shared';
import { AppShell, createNoopChatIpc, createNoopWorkspaceIpc } from '../src/AppShell';
import { ThreadSidebar } from '../src/components/chat/ThreadSidebar';
import { createChatSession } from '../src/lib/chat-session';
import { AppearanceIpcError, type PayloadOf } from '../src/lib/engine-ipc';
import { createWorkspaceSession } from '../src/lib/workspace-session';

afterEach(() => {
  cleanup();
  window.localStorage.removeItem('usagii.threadProjects');
  window.localStorage.removeItem('usagii.threadWorktrees');
});

test('the sidebar submits an explicit clone destination and retains the form after failure', async () => {
  const attempts: PayloadOf<'project.create'>[] = [];
  const workspace = createWorkspaceSession({
    ...createNoopWorkspaceIpc(),
    async createProject(input) {
      attempts.push(input);
      throw new AppearanceIpcError('destination_exists');
    },
  });
  const view = render(() => (
    <ThreadSidebar
      session={createChatSession(createNoopChatIpc())}
      workspaceSession={workspace}
      envKind="local"
      onToggleEnv={() => {}}
    />
  ));
  fireEvent.click(view.getByRole('button', { name: 'New project' }));
  fireEvent.click(view.getByRole('menuitem', { name: /Clone from Git URL/ }));
  fireEvent.input(view.getByLabelText('Clone from Git URL'), {
    target: { value: 'https://example.com/team/repo.git' },
  });
  const submit = view.getByRole<HTMLButtonElement>('button', { name: 'Add' });
  expect(submit.disabled).toBe(true);
  const rootPath = 'C:\\projects\\another folder';
  fireEvent.input(view.getByLabelText('New folder path'), { target: { value: rootPath } });
  fireEvent.click(submit);
  await waitFor(() => {
    expect(view.getByRole('alert').textContent).toContain('already exists');
  });
  expect(attempts).toEqual([{ mode: 'clone', rootPath, url: 'https://example.com/team/repo.git' }]);
  expect(view.getByLabelText<HTMLInputElement>('New folder path').value).toBe(rootPath);
});

const plainProject: ProjectRecord = {
  projectId: 'plain',
  name: 'Plain folder',
  rootPath: 'C:\\projects\\plain',
  envKind: 'windows',
  distro: null,
  defaultBranch: 'main',
  createdAt: 0,
  updatedAt: 0,
};

test('a local folder can be imported and opened even without a Git repository', async () => {
  const noGit = async () => {
    throw new AppearanceIpcError('git_failed');
  };
  const workspace = createWorkspaceSession({
    ...createNoopWorkspaceIpc(),
    async importProject() {
      return { projects: [plainProject], activeProjectId: plainProject.projectId };
    },
    getGitStatus: noGit,
    getGitDiff: noGit,
    getGitLog: noGit,
  });
  expect(await workspace.importProject(plainProject.rootPath)).toBe(true);
  expect(workspace.activeProjectId()).toBe(plainProject.projectId);
  expect(workspace.activeWorktreePath()).toBe(plainProject.rootPath);
  expect(workspace.gitStatus()).toBeNull();
});

test('a catalog write is not reported as success if its folder cannot be opened', async () => {
  const workspace = createWorkspaceSession({
    ...createNoopWorkspaceIpc(),
    async createProject() {
      return { projects: [plainProject], activeProjectId: plainProject.projectId };
    },
    async listExplorer() {
      throw new AppearanceIpcError('not_found');
    },
  });
  expect(await workspace.createProject({ mode: 'blank', rootPath: plainProject.rootPath })).toBe(
    false,
  );
  expect(workspace.activeProjectId()).toBeNull();
  expect(workspace.errorCode()).toBe('not_found');
});

test('a slow catalog write cannot overwrite a newer project selection', async () => {
  const other: ProjectRecord = {
    ...plainProject,
    projectId: 'other',
    name: 'Other folder',
    rootPath: 'C:\\projects\\other',
  };
  let release = () => {};
  const requestGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const workspace = createWorkspaceSession({
    ...createNoopWorkspaceIpc(),
    async listProjects() {
      return { projects: [other], activeProjectId: other.projectId };
    },
    async createProject() {
      await requestGate;
      return { projects: [plainProject, other], activeProjectId: plainProject.projectId };
    },
  });
  await workspace.load();
  const creating = workspace.createProject({ mode: 'blank', rootPath: plainProject.rootPath });
  await workspace.selectProject(other.projectId);
  release();
  expect(await creating).toBe(false);
  expect(workspace.activeWorktreePath()).toBe(other.rootPath);
  expect(workspace.projects()).toContain(plainProject);
});

test('New session in a project opens its draft without creating a session; both worktree entry points bind the checked-out path', async () => {
  const projectA: ProjectRecord = {
    projectId: 'alpha',
    name: 'Alpha',
    rootPath: 'C:\\projects\\alpha',
    envKind: 'windows',
    distro: null,
    defaultBranch: 'main',
    createdAt: 0,
    updatedAt: 0,
  };
  const projectB: ProjectRecord = {
    ...projectA,
    projectId: 'bravo',
    name: 'Bravo',
    rootPath: 'C:\\projects\\bravo',
  };
  const operations: string[] = [];
  const worktreePath = 'C:\\projects\\checked-out-bravo';
  const threadId = '11111111-1111-4111-8111-111111111111';
  const appearance = { settings: DEFAULT_APPEARANCE_SETTINGS, themes: [] };
  const workspaceIpc = {
    ...createNoopWorkspaceIpc(),
    async listProjects() {
      return { projects: [projectA, projectB], activeProjectId: projectA.projectId };
    },
    async listExplorer(rootPath: string, relPath = '') {
      operations.push(`explore:${rootPath}`);
      return { rootPath, relPath, entries: [] };
    },
    async createProjectWorktree(projectId: string) {
      operations.push(`checkout:${projectId}`);
      return { worktreePath, branch: 'usagii/test' };
    },
  };
  const chat = createNoopChatIpc();
  const view = render(() => (
    <AppShell
      ipc={{
        attach: async () => ({
          pid: 1,
          engineVersion: '0.1.0',
          reattached: false,
          pipeName: 'test',
        }),
        getAppearance: async () => appearance,
        updateSettings: async (settings) => ({ ...appearance, settings }),
        scanThemes: async () => [],
        importTheme: async () => {
          throw new Error('unused');
        },
      }}
      locale="en"
      pickFile={async () => null}
      themeRoot={document.documentElement}
      mediaPort={{
        matchMedia: (media) => ({
          media,
          matches: false,
          addEventListener: () => {},
          removeEventListener: () => {},
        }),
      }}
      workspaceIpc={workspaceIpc}
      chatIpc={{
        ...chat,
        async createThread(title) {
          operations.push(`thread:${title}`);
          if (title !== 'New worktree session') throw new Error('thread creation failed');
          return { threadId, turnId: null, firstSeq: '1', lastSeq: '1' };
        },
        async setThreadWorktree(id, rootPath) {
          operations.push(`bind:${id}:${rootPath}`);
          return chat.setThreadWorktree(id, rootPath);
        },
      }}
    />
  ));

  await waitFor(() => expect(operations).toEqual([`explore:${projectA.rootPath}`]));
  const newInBravo = view.getAllByRole<HTMLButtonElement>('button', {
    name: 'New session in Bravo',
  })[0] as HTMLButtonElement;
  fireEvent.click(newInBravo);
  // The project's own blank draft opens and the project is selected; the session itself is only
  // created when the first message is sent.
  await waitFor(() =>
    expect(operations).toEqual([`explore:${projectA.rootPath}`, `explore:${projectB.rootPath}`]),
  );
  expect(operations.some((op) => op.startsWith('thread:'))).toBe(false);

  fireEvent.click(view.getByRole('button', { name: 'New worktree session in Bravo' }));
  const checkout = [
    'checkout:bravo',
    'thread:New worktree session',
    `bind:${threadId}:${worktreePath}`,
    `explore:${worktreePath}`,
  ];
  await waitFor(() => expect(newInBravo.disabled).toBe(false));
  await waitFor(() => expect(operations.slice(2)).toEqual(checkout));

  fireEvent.click(view.getByRole('button', { name: 'New project' }));
  fireEvent.click(view.getByRole('menuitem', { name: 'New worktree session' }));
  await waitFor(() => expect(newInBravo.disabled).toBe(false));
  // The same checkout again: the side panels already show it.
  expect(operations.slice(6)).toEqual(checkout.slice(0, 3));
});

test('a git log reply for a superseded project selection is dropped', async () => {
  const other: ProjectRecord = {
    ...plainProject,
    projectId: 'other',
    name: 'Other folder',
    rootPath: 'C:\\projects\\other',
  };
  const commitFor = (repoPath: string) => ({
    oid: repoPath === other.rootPath ? 'bbbbbbbb' : 'aaaaaaaa',
    shortOid: repoPath === other.rootPath ? 'bbbbbbb' : 'aaaaaaa',
    author: 'dev',
    dateIso: '2026-01-01T00:00:00Z',
    subject: `log for ${repoPath}`,
  });
  let gateNext = false;
  let release = () => {};
  const workspace = createWorkspaceSession({
    ...createNoopWorkspaceIpc(),
    async listProjects() {
      return { projects: [plainProject, other], activeProjectId: plainProject.projectId };
    },
    async getGitLog({ repoPath }) {
      if (gateNext) {
        gateNext = false;
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      return { repoPath, commits: [commitFor(repoPath)] };
    },
  });
  await workspace.load();
  expect(workspace.activeWorktreePath()).toBe(plainProject.rootPath);
  gateNext = true;
  const staleLoad = workspace.loadLog();
  await workspace.selectProject(other.projectId);
  expect(workspace.commits().map((c) => c.subject)).toEqual([`log for ${other.rootPath}`]);
  release();
  await staleLoad;
  expect(workspace.activeWorktreePath()).toBe(other.rootPath);
  expect(workspace.commits().map((c) => c.subject)).toEqual([`log for ${other.rootPath}`]);
});

const secondProject: ProjectRecord = {
  ...plainProject,
  projectId: 'second',
  name: 'Second folder',
  rootPath: 'C:\\projects\\second',
};

test('a blame reply from a checkout that was let go of is dropped', async () => {
  let catalog: ProjectRecord[] = [plainProject, secondProject];
  let release = () => {};
  let gate = true;
  const workspace = createWorkspaceSession({
    ...createNoopWorkspaceIpc(),
    async listProjects() {
      return { projects: catalog, activeProjectId: 'plain' };
    },
    async getGitBlame({ repoPath, filePath }) {
      if (gate) {
        gate = false;
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      return {
        repoPath,
        filePath,
        commits: [{ oid: 'a'.repeat(40), author: 'dev', dateIso: '', summary: '' }],
        spans: [{ commit: 0, lines: 1 }],
        lines: [repoPath],
        truncated: false,
      };
    },
    async removeProject(projectId) {
      catalog = catalog.filter((p) => p.projectId !== projectId);
      return { projects: catalog, activeProjectId: catalog[0]?.projectId ?? null };
    },
  });
  await workspace.load();
  const staleBlame = workspace.history.openBlame('a.ts');
  expect(await workspace.removeProject?.('plain')).toBe(true);
  release();
  await staleBlame;
  expect(workspace.history.file()).toBeNull();
  expect(workspace.history.blame('a.ts', null)).toBeUndefined();
  // A blame asked for in the checkout that is open now still shows.
  await workspace.history.openBlame('b.ts');
  expect(workspace.history.file()).toBe('b.ts');
  expect(workspace.history.blame('b.ts', null)?.value?.lines).toEqual([secondProject.rootPath]);
  workspace.dispose();
});

test('removing the active project lets go of its checkout, even when the next one cannot open', async () => {
  let catalog: ProjectRecord[] = [plainProject, secondProject];
  const workspace = createWorkspaceSession({
    ...createNoopWorkspaceIpc(),
    async listProjects() {
      return { projects: catalog, activeProjectId: 'plain' };
    },
    async listExplorer(rootPath, relPath = '') {
      if (rootPath === secondProject.rootPath) throw new AppearanceIpcError('not_found');
      return {
        rootPath,
        relPath,
        entries: [{ name: 'a.ts', relPath: 'a.ts', isDir: false, sizeBytes: 1 }],
      };
    },
    async removeProject(projectId) {
      catalog = catalog.filter((p) => p.projectId !== projectId);
      return { projects: catalog, activeProjectId: catalog[0]?.projectId ?? null };
    },
  });
  await workspace.load();
  expect(workspace.activeWorktreePath()).toBe(plainProject.rootPath);
  expect(await workspace.removeProject?.('plain')).toBe(true);
  expect(workspace.activeProjectId()).toBeNull();
  expect(workspace.activeWorktreePath()).toBeNull();
  expect(workspace.explorerEntries()).toEqual([]);
  workspace.dispose();
});

test('a project removed while its checkout loads never becomes active', async () => {
  let catalog: ProjectRecord[] = [plainProject, secondProject];
  let releaseListing: () => void = () => {};
  const workspace = createWorkspaceSession({
    ...createNoopWorkspaceIpc(),
    async listProjects() {
      return { projects: catalog, activeProjectId: 'plain' };
    },
    async listExplorer(rootPath, relPath = '') {
      if (rootPath === secondProject.rootPath) {
        await new Promise<void>((resolve) => {
          releaseListing = resolve;
        });
      }
      return { rootPath, relPath, entries: [] };
    },
    async removeProject(projectId) {
      catalog = catalog.filter((p) => p.projectId !== projectId);
      return { projects: catalog, activeProjectId: catalog[0]?.projectId ?? null };
    },
  });
  await workspace.load();
  const selecting = workspace.selectProject('second');
  await Promise.resolve();
  expect(await workspace.removeProject?.('second')).toBe(true);
  releaseListing();
  await selecting;
  expect(workspace.activeProjectId()).toBe('plain');
  workspace.dispose();
});

test('removing an inactive project does not cancel an in-flight selection for a surviving project', async () => {
  const thirdProject: ProjectRecord = {
    ...plainProject,
    projectId: 'third',
    name: 'Third folder',
    rootPath: 'C:\\projects\\third',
  };
  let catalog: ProjectRecord[] = [plainProject, secondProject, thirdProject];
  let releaseSecond: () => void = () => {};
  const workspace = createWorkspaceSession({
    ...createNoopWorkspaceIpc(),
    async listProjects() {
      return { projects: catalog, activeProjectId: 'plain' };
    },
    async listExplorer(rootPath, relPath = '') {
      if (rootPath === secondProject.rootPath) {
        await new Promise<void>((resolve) => {
          releaseSecond = resolve;
        });
      }
      return { rootPath, relPath, entries: [] };
    },
    async removeProject(projectId) {
      catalog = catalog.filter((p) => p.projectId !== projectId);
      return { projects: catalog, activeProjectId: catalog[0]?.projectId ?? null };
    },
  });
  await workspace.load();
  const selectingSecond = workspace.selectProject('second');
  await Promise.resolve();
  expect(await workspace.removeProject?.('third')).toBe(true);
  releaseSecond();
  await selectingSecond;
  expect(workspace.activeProjectId()).toBe('second');
  expect(workspace.activeWorktreePath()).toBe(secondProject.rootPath);
  workspace.dispose();
});
