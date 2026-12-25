import { describe, expect, test } from 'bun:test';
import { createRoot } from 'solid-js';
import { createEngineIpc, GENUI_FRAME_EVENT } from '../src/lib/engine-ipc';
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
function fakeEngine(state: { failing: Set<string>; rootDirs: string[]; hold?: Promise<void> }) {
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
      if (state.hold) await state.hold;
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

describe('workspace-session speculative listings and explorer watching', () => {
  test('a speculative (prefetch) listing failure never publishes the error banner', async () => {
    const state = { failing: new Set(['locked']), rootDirs: ['locked', 'src'] };
    const ipc = createEngineIpc(fakeEngine(state));
    await createRoot(async (dispose) => {
      try {
        const session = createWorkspaceSession(ipc);
        await session.load();
        expect(
          await session.listExplorerDirWithLookahead?.('locked', 2, { speculative: true }),
        ).toBeNull();
        expect(session.errorCode()).toBeNull();
        // A deliberate expansion of the same folder still reports it.
        expect(await session.listExplorerDirWithLookahead?.('locked', 2)).toBeNull();
        expect(session.errorCode()).not.toBeNull();
      } finally {
        dispose();
      }
    });
  });

  test('watches the active worktree, forwards explorer.dir.changed pushes, and releases on dispose', async () => {
    const state = { failing: new Set<string>(), rootDirs: ['src'] };
    const base = fakeEngine(state);
    const watchFrames: Array<{ rootPath: string; watch: boolean }> = [];
    const invoke = async (cmd: string, args?: Record<string, unknown>) => {
      const parsed = JSON.parse(String(args?.rawJson)) as {
        id: string;
        type: string;
        payload: { rootPath: string; watch: boolean };
      };
      if (parsed.type === 'explorer.watch') {
        watchFrames.push(parsed.payload);
        return JSON.stringify({
          v: 1,
          id: parsed.id,
          type: 'explorer.watch.result',
          payload: { rootPath: parsed.payload.rootPath, watching: parsed.payload.watch },
        });
      }
      return base(cmd, args);
    };
    let pushHandler: ((payload: unknown) => void) | undefined;
    const listen = async (event: string, handler: (payload: unknown) => void) => {
      if (event !== GENUI_FRAME_EVENT) return () => undefined;
      pushHandler = handler;
      return () => {
        pushHandler = undefined;
      };
    };
    const ipc = createEngineIpc(invoke, listen);
    await createRoot(async (dispose) => {
      const session = createWorkspaceSession(ipc);
      try {
        await session.load();
        expect(watchFrames).toEqual([{ rootPath: 'C:\\repo', watch: true }]);
        // Reloading the same worktree keeps the single watch.
        await session.load();
        expect(watchFrames).toHaveLength(1);

        const changes: Array<[string, string]> = [];
        session.onExplorerDirChanged?.((rootPath, relPath) => changes.push([rootPath, relPath]));
        await Promise.resolve();
        pushHandler?.(
          JSON.stringify({
            v: 1,
            id: 'explorer-dir-1',
            type: 'explorer.dir.changed',
            payload: { rootPath: 'C:\\repo', relPath: 'src' },
          }),
        );
        expect(changes).toEqual([['C:\\repo', 'src']]);
      } finally {
        session.dispose();
        dispose();
      }
      expect(watchFrames).toEqual([
        { rootPath: 'C:\\repo', watch: true },
        { rootPath: 'C:\\repo', watch: false },
      ]);
    });
  });
});

describe('workspace-session folder listing errors across a refresh', () => {
  test('a listing error raised while the worktree reloads clears once it is shown again', async () => {
    const state: { failing: Set<string>; rootDirs: string[]; hold?: Promise<void> } = {
      failing: new Set(),
      rootDirs: ['src'],
    };
    const ipc = createEngineIpc(fakeEngine(state));
    await createRoot(async (dispose) => {
      try {
        const session = createWorkspaceSession(ipc);
        await session.load();
        let release = (): void => undefined;
        state.hold = new Promise<void>((resolve) => {
          release = resolve;
        });
        const reload = session.load();
        // The listing fails after the reload cleared the error but before it shows the worktree.
        state.failing.add('src');
        expect(await session.listExplorerDir?.('src')).toBeNull();
        expect(session.errorCode()).not.toBeNull();
        state.failing.delete('src');
        release();
        await reload;
        expect(session.errorCode()).toBeNull();
      } finally {
        dispose();
      }
    });
  });
});
