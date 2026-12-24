import { afterEach, describe, expect, test } from 'bun:test';
import type { ProjectRecord } from '@usagii/shared';
import { createRoot, createSignal, flush } from 'solid-js';
import type { AppRpc } from '../src/lib/app-rpc';
import type { AppSettings } from '../src/lib/app-settings';
import { createChatProject, followChatProject } from '../src/lib/chat-project';
import type { ProjectSelection } from '../src/lib/workspace-session';

const project = (projectId: string): ProjectRecord =>
  ({ projectId, name: projectId, rootPath: `C:/code/${projectId}` }) as unknown as ProjectRecord;

type Home = { project: string | null; folder: string | null };
const HOMES: Record<string, Home> = {
  'in-a': { project: 'C:/code/a', folder: 'C:/code/a' },
  'in-b': { project: 'C:/code/b', folder: 'C:/code/b' },
  'in-b-fix': { project: 'C:/code/b', folder: 'C:/code/b-fix' },
  loose: { project: null, folder: null },
};

let dispose: (() => void) | undefined;
afterEach(() => dispose?.());

function setup(answer: (threadId: string) => Promise<Home> = async (id) => HOMES[id] as Home) {
  return createRoot((stop) => {
    dispose = stop;
    const [threadId, setThreadId] = createSignal<string | null>(null);
    const [projects, setProjects] = createSignal<readonly ProjectRecord[]>([
      project('a'),
      project('b'),
    ]);
    const [active, setActive] = createSignal({ id: 'a', path: 'C:/code/a' });
    const gone = new Set<string>();
    const picks: string[] = [];
    const selectProject = async (id: string, path?: string): Promise<ProjectSelection> => {
      const folder = path ?? `C:/code/${id}`;
      picks.push(folder);
      if (gone.has(folder)) return 'failed';
      setActive({ id, path: folder });
      return 'selected';
    };
    const chat = createChatProject({
      rpc: {
        call: (_method: string, params: { chat: { threadId: string } }) =>
          answer(params.chat.threadId),
      } as unknown as AppRpc,
      settings: {} as AppSettings,
      threadId,
      draftRoot: () => null,
    });
    followChatProject({
      chat,
      threadId,
      workspace: {
        projects,
        activeProjectId: () => active().id,
        activeWorktreePath: () => active().path,
        selectProject,
      },
    });
    const settle = async () => {
      for (let i = 0; i < 5; i += 1) {
        flush();
        await Promise.resolve();
      }
      flush();
    };
    const open = async (id: string | null) => {
      setThreadId(id);
      await settle();
    };
    return { open, settle, picks, gone, active, selectProject, chat, projects, setProjects };
  });
}

describe('the side panels follow the open chat', () => {
  test('a chat of another project, or of a worktree, brings its folder', async () => {
    const w = setup();
    await w.open('in-a');
    expect(w.picks).toEqual([]);
    await w.open('in-b');
    expect(w.active()).toEqual({ id: 'b', path: 'C:/code/b' });
    await w.open('in-b-fix');
    expect(w.active()).toEqual({ id: 'b', path: 'C:/code/b-fix' });
    await w.open('in-a');
    expect(w.active()).toEqual({ id: 'a', path: 'C:/code/a' });
  });

  test('a chat without a project and a draft leave the panels alone', async () => {
    const w = setup();
    await w.open('in-b');
    await w.open('loose');
    await w.open(null);
    expect(w.picks).toEqual(['C:/code/b']);
  });

  test('a project picked by hand stays while the chat stays open', async () => {
    const w = setup();
    await w.open('in-b');
    await w.selectProject('a');
    w.setProjects([...w.projects()]);
    await w.settle();
    expect(w.active().id).toBe('a');
  });

  test('a worktree that is gone falls back to the project', async () => {
    const w = setup();
    w.gone.add('C:/code/b-fix');
    await w.open('in-b-fix');
    expect(w.active()).toEqual({ id: 'b', path: 'C:/code/b' });
  });

  test('a new chat keeps the folder it was given when an older answer comes late', async () => {
    let reply: (home: Home) => void = () => undefined;
    const w = setup(
      () =>
        new Promise((resolve) => {
          reply = resolve;
        }),
    );
    await w.open('new');
    w.chat.remember('new', 'C:/code/b', 'C:/code/b-fix');
    await w.settle();
    reply({ project: 'C:/code/a', folder: 'C:/code/a' });
    await w.settle();
    expect(w.active()).toEqual({ id: 'b', path: 'C:/code/b-fix' });
  });
});
