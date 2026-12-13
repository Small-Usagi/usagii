import { describe, expect, test } from 'bun:test';
import { createRoot } from 'solid-js';
import { createEngineIpc } from '../src/lib/engine-ipc';
import { createWorkspaceSession } from '../src/lib/workspace-session';

const PROJECT = {
  projectId: 'proj-1',
  name: 'usagii',
  rootPath: 'C:\\repo',
  envKind: 'windows',
  distro: null,
  defaultBranch: 'main',
  createdAt: 1,
  updatedAt: 1,
};

/** Folders that list with a failure, and the folders the root shows. */
function fakeEngine(state: { failing: Set<string>; rootDirs: string[] }) {
  return async (cmd: string, args?: Record<string, unknown>) => {
    if (cmd !== 'engine_send' || typeof args?.rawJson !== 'string') {
      throw new Error(`unexpected invoke: ${cmd}`);
    }
    const parsed = JSON.parse(args.rawJson) as {
      id: string;
      type: string;
      payload: Record<string, unknown>;
    };
    const reply = (type: string, payload: unknown) =>
      JSON.stringify({ v: 1, id: parsed.id, type, payload });
    if (parsed.type === 'project.list') {
      return reply('project.list.result', { projects: [PROJECT], activeProjectId: 'proj-1' });
    }
    if (parsed.type === 'explorer.list') {
      const relPath = String(parsed.payload.relPath ?? '');
      if (state.failing.has(relPath)) throw new Error('listing failed');
      const entries =
        relPath === ''
          ? state.rootDirs.map((name) => ({ name, relPath: name, isDir: true, sizeBytes: 0 }))
          : [];
      return reply('explorer.list.result', { rootPath: 'C:\\repo', relPath, entries });
    }
    throw new Error(`unexpected frame: ${parsed.type}`);
  };
}

describe('workspace-session folder listing errors', () => {
  test('a failed folder that its parent no longer shows stops holding the error', async () => {
    const state = { failing: new Set<string>(), rootDirs: ['old', 'src'] };
    const ipc = createEngineIpc(fakeEngine(state));
    await createRoot(async (dispose) => {
      try {
        const session = createWorkspaceSession(ipc);
        await session.load();
        expect(session.errorCode()).toBeNull();
        state.failing.add('old');
        expect(await session.listExplorerDir?.('old')).toBeNull();
        expect(session.errorCode()).not.toBeNull();
        // The folder was removed: the root no longer lists it.
        state.failing.delete('old');
        state.rootDirs = ['src'];
        expect(await session.listExplorerDir?.('')).not.toBeNull();
        expect(session.errorCode()).toBeNull();
      } finally {
        dispose();
      }
    });
  });

  test('a recovered folder leaves the error while another still fails', async () => {
    const state = { failing: new Set(['a', 'b']), rootDirs: ['a', 'b'] };
    const ipc = createEngineIpc(fakeEngine(state));
    await createRoot(async (dispose) => {
      try {
        const session = createWorkspaceSession(ipc);
        await session.load();
        await session.listExplorerDir?.('a');
        await session.listExplorerDir?.('b');
        state.failing.delete('a');
        await session.listExplorerDir?.('a');
        expect(session.errorCode()).not.toBeNull();
        state.failing.delete('b');
        await session.listExplorerDir?.('b');
        expect(session.errorCode()).toBeNull();
      } finally {
        dispose();
      }
    });
  });
});

describe('workspace-session folder listing errors across a refresh', () => {
  test('showing the worktree again clears a listing error', async () => {
    const state = { failing: new Set(['src']), rootDirs: ['src'] };
    const ipc = createEngineIpc(fakeEngine(state));
    await createRoot(async (dispose) => {
      try {
        const session = createWorkspaceSession(ipc);
        await session.load();
        await session.listExplorerDir?.('src');
        expect(session.errorCode()).not.toBeNull();
        await session.load();
        expect(session.errorCode()).toBeNull();
      } finally {
        dispose();
      }
    });
  });
});
