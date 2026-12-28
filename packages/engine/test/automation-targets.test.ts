import { describe, expect, test } from 'bun:test';
import {
  type AutomationTarget,
  automationRuleDraftSchema,
  BUILTIN_AGENTS,
  type HarnessModelChoice,
} from '@usagii/shared';
import type { AutomationTargetsDeps, Launch } from '../src/automations/targets';
import { createRunWorktrees } from '../src/automations/worktrees';
import { draft, MOMO, NOW, OWNER, PROJECT, pinned, setup, target } from './helpers/automations';

const DAY = 24 * 3_600_000;
const LAST: HarnessModelChoice = {
  harnessId: 'codex',
  providerId: 'router',
  modelId: 'gpt',
  effort: 'low',
};
const momo = { type: 'settings_agent', agentId: 'momo' } as const;
const existing = (
  threadId: string,
  onMissingSession?: 'skip' | 'create_new' | 'ephemeral',
): AutomationTarget['sessionTarget'] => ({
  type: 'existing_session',
  threadId,
  ...(onMissingSession ? { onMissingSession } : {}),
});

const problems = (patch: Partial<AutomationTarget>, rule: object = {}) => {
  const parsed = automationRuleDraftSchema.safeParse({ ...draft(rule), target: target(patch) });
  return parsed.success ? [] : parsed.error.issues.map(({ path }) => path.join('.'));
};

describe('what fits together', () => {
  const push = { trigger: { kind: 'event', event: 'git.push' } };
  const done = { trigger: { kind: 'event', event: 'session.completed' } };
  const shell = { action: { type: 'shell', command: 'bun test' } };
  const global = { projectScope: { type: 'global' } } as const;
  const here = { projectScope: { type: 'trigger_project' } } as const;

  test.each<[Partial<AutomationTarget>, object, string[]]>([
    [here, {}, ['target.projectScope']],
    [here, { trigger: { kind: 'event', event: 'app.startup' } }, ['target.projectScope']],
    [here, push, []],
    [global, {}, []],
    [global, shell, ['target.projectScope']],
    [{ ...global, workspaceMode: 'worktree' }, {}, ['target.workspaceMode']],
    [{ sessionTarget: existing('t') }, {}, []],
    [{ ...here, sessionTarget: existing('t') }, push, ['target.projectScope']],
    [{ ...here, sessionTarget: existing('trigger_session') }, push, ['target.sessionTarget']],
    [{ ...here, sessionTarget: existing('trigger_session') }, done, []],
    [{ sessionTarget: existing('t'), workspaceMode: 'worktree' }, {}, ['target.workspaceMode']],
    // A command has no session, so what is left there from before doesn't matter.
    [{ sessionTarget: existing('trigger_session'), workspaceMode: 'worktree' }, shell, []],
  ])('%#', (patch, rule, expected) => {
    expect(problems(patch, rule)).toEqual(expected);
  });
});

describe('planning', () => {
  const plan = async (
    patch: Partial<AutomationTarget>,
    places: Partial<AutomationTargetsDeps> = {},
    trigger?: string,
  ) => (await setup({}, places).targets.plan(target(patch), PROJECT, trigger)) as Launch;

  test('the default agent is what a new session in that project starts with', async () => {
    expect(await plan({})).toMatchObject({
      agent: { id: 'builder' },
      choice: { harnessId: 'codex', modelId: null },
      session: { type: 'ephemeral' },
    });
    const own = { projectAgents: async () => ({ agent: 'momo', agents: {} }) };
    expect(await plan({}, own)).toMatchObject({ agent: { id: 'momo' }, choice: MOMO.model });
  });

  test('a chosen agent brings its model, and a chosen model wins over it', async () => {
    const plain = await plan({ agentAssignment: momo });
    expect(plain).toMatchObject({ agent: { id: 'momo' }, choice: MOMO.model });
    const picked = await plan({ agentAssignment: momo, model: LAST });
    expect(picked).toMatchObject({ agent: { id: 'momo' }, choice: LAST });
  });

  test('an existing session keeps its agent and model where the rule names none', async () => {
    const lastSettings = async () => ({ presetId: 'reviewer', choice: LAST });
    const at = { sessionTarget: existing('trigger_session') };
    expect(await plan(at, { lastSettings }, 't')).toMatchObject({
      agent: { id: 'reviewer' },
      choice: LAST,
      session: { type: 'existing_session', threadId: 't' },
    });
    const given = await plan({ ...at, agentAssignment: momo }, { lastSettings }, 't');
    expect(given).toMatchObject({ agent: { id: 'momo' }, choice: MOMO.model });
  });

  test('a deleted agent is not replaced by another one', async () => {
    const agents = async () => ({ defaultId: 'builder', agents: [...BUILTIN_AGENTS] });
    expect((await plan({ agentAssignment: momo }, { agents })) as unknown).toBe('agent_not_found');
  });

  test('a session that is deleted or only temporary is missing', async () => {
    const { targets, threads, session } = setup();
    const kept = await session('Kept');
    const gone = await session('Gone');
    threads.deleteThread({ principalId: OWNER, threadId: gone, commandId: 'd' });
    const temporary = await session('Temporary', true);
    const at = async (threadId: string, missing?: 'skip' | 'create_new' | 'ephemeral') => {
      const planned = await targets.plan(
        target({ sessionTarget: existing(threadId, missing) }),
        PROJECT,
      );
      return typeof planned === 'string' ? planned : planned.session;
    };
    expect(await at(kept)).toEqual({ type: 'existing_session', threadId: kept });
    for (const id of [gone, temporary, 'nothing', 'trigger_session']) {
      expect(await at(id)).toBe('session_not_found');
    }
    expect(await at(gone, 'create_new')).toEqual({ type: 'new_session' });
    expect(await at(gone, 'ephemeral')).toEqual({ type: 'ephemeral' });
  });
});

describe('names', () => {
  test('are looked up now, and what is gone keeps the name it was saved with', async () => {
    let agents = [...BUILTIN_AGENTS, MOMO];
    let projects = [PROJECT];
    const { boot, targets, threads, session } = setup(
      {},
      {
        agents: async () => ({ defaultId: 'builder', agents }),
        projects: async () => projects,
      },
    );
    const service = await boot();
    const threadId = await session('Release prep');
    const rule = await service.save(
      draft({ target: target({ sessionTarget: existing(threadId), agentAssignment: momo }) }),
    );
    const [seen] = await targets.view([rule]);
    expect(seen?.resolved).toEqual({
      projectName: 'Usagii',
      sessionTitle: 'Release prep',
      sessionUpdatedAt: NOW,
      agentName: 'Momo',
      harnessId: 'claude-code',
      modelId: 'opus',
      missing: [],
    });
    agents = agents.filter(({ id }) => id !== 'momo');
    projects = [];
    threads.deleteThread({ principalId: OWNER, threadId, commandId: 'd' });
    const [after] = await targets.view([rule]);
    expect(after?.resolved).toMatchObject({
      projectName: 'Usagii',
      sessionTitle: 'Release prep',
      sessionUpdatedAt: null,
      agentName: 'Momo',
      missing: ['project', 'session', 'agent'],
    });
    // Saving again, such as switching it off, doesn't lose the names.
    const off = await service.toggle(rule.id, false);
    expect(off.target).toEqual(rule.target);
  });
});

describe('runs', () => {
  test('a rule whose project is gone is skipped with the reason', async () => {
    const { boot, started } = setup({ project: async () => null });
    const service = await boot();
    const { id } = await service.save(draft());
    expect((await service.fire(id, { trigger: 'manual' })).run).toMatchObject({
      status: 'skipped',
      reason: 'project_not_found',
    });
    expect(started).toHaveLength(0);
  });

  test('a rule for no project still sees where it was set off', async () => {
    const { boot, started } = setup();
    const service = await boot();
    const { id } = await service.save(
      draft({
        trigger: { kind: 'event', event: 'git.push' },
        target: target({ projectScope: { type: 'global' } }),
        conditions: { matchMode: 'all', predicates: [{ type: 'project_name', value: 'Usagii' }] },
      }),
    );
    await service.fire(id, { trigger: 'git.push', project: PROJECT });
    expect(started[0]).toMatchObject({ project: null, values: { 'project.name': 'Usagii' } });
  });

  test('a pinned rule run by hand works in its project', async () => {
    const { boot, started } = setup();
    const service = await boot();
    const { id } = await service.save(
      draft({
        trigger: { kind: 'event', event: 'git.push' },
        target: target({ projectScope: pinned() }),
      }),
    );
    await service.fire(id, { trigger: 'manual' });
    expect(started[0]?.project).toEqual(PROJECT);
  });

  test('a temporary session is hidden until it is kept, and removed after 7 days otherwise', async () => {
    const { boot, store, started, targets, threads, session, time } = setup();
    const service = await boot();
    const { id } = await service.save(draft());
    const run = async (title: string) => {
      const threadId = await session(title, true);
      const { run: begun } = await service.fire(id, { trigger: 'manual' });
      if (!begun) throw new Error('no run');
      store.putOrigin({ threadId, automationId: id, runId: begun.id, depth: 1 });
      started.at(-1)?.onThread(threadId);
      started.at(-1)?.finish();
      await Bun.sleep(1);
      return { threadId, runId: begun.id };
    };
    const states = async () =>
      (await targets.viewRuns(await service.listRuns(id, 10))).map((one) => one.session?.state);
    const listed = () =>
      threads
        .listThreads({ principalId: OWNER, cursor: null, limit: 10 })
        .items.map(({ title, automated }) => [title, automated]);
    const sweep = () => {
      const now = time.clock.now();
      return threads.sweepSideThreads({
        principalId: OWNER,
        olderThan: now - DAY,
        automated: now - 7 * DAY,
      });
    };
    await session('Side chat', true);
    const kept = await run('Kept');
    await run('Left');
    expect(listed()).toEqual([]);

    expect(await targets.promote(kept.runId)).toMatchObject({
      session: { title: 'Kept', state: 'session' },
    });
    expect(listed()).toEqual([['Kept', true]]);
    // The newest run is first.
    expect(await states()).toEqual(['temporary', 'session']);

    time.jump(6 * DAY);
    // Only the side chat nobody can open any more.
    expect(sweep()).toBe(1);
    expect(await states()).toEqual(['temporary', 'session']);
    time.jump(2 * DAY);
    expect(sweep()).toBe(1);
    expect(await states()).toEqual(['deleted', 'session']);
    await expect(targets.promote(crypto.randomUUID())).rejects.toThrow('not_found');
  });
});

describe('worktrees of runs', () => {
  const copy = { path: 'C:\\work\\copy', branch: 'usagii/x', headOid: 'a' };
  const clean = {
    skipped: false,
    branch: 'usagii/x',
    headOid: 'a',
    ahead: 0,
    behind: 0,
    changedCount: 0,
    untrackedCount: 0,
    dirty: false,
  } as const;

  function make(status: object, failures = 0) {
    const removed: object[] = [];
    const worktrees = createRunWorktrees(
      { handleCommand: () => Promise.reject(new Error('unused')) },
      {
        pollStatusSafe: async () => ({ ...clean, ...status }) as typeof clean,
        removeWorktree: async (input) => {
          removed.push(input);
          if (removed.length <= failures) throw new Error('in use');
        },
      },
      async () => undefined,
    );
    return { removed, worktrees };
  }

  test('one with new files or commits, or that can’t be read, is kept', async () => {
    for (const status of [{ dirty: true }, { headOid: 'b' }, { skipped: true }]) {
      const { removed, worktrees } = make(status);
      expect(await worktrees.removeUnchanged(PROJECT, copy)).toBe(false);
      expect(removed).toEqual([]);
    }
    const { worktrees } = make({ headOid: null });
    expect(await worktrees.removeUnchanged(PROJECT, { ...copy, headOid: null })).toBe(false);
  });

  test('an unchanged one goes with its branch, also when the folder is held for a moment', async () => {
    const { removed, worktrees } = make({}, 1);
    expect(await worktrees.removeUnchanged(PROJECT, copy)).toBe(true);
    const input = { repoPath: PROJECT.rootPath, worktreePath: copy.path, deleteBranch: 'usagii/x' };
    expect(removed).toEqual([
      { ...input, force: false },
      { ...input, force: true },
    ]);
  });
});
