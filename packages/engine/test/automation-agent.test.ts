import { afterEach, describe, expect, test } from 'bun:test';
import {
  AUTOMATION_EVENTS,
  AUTOMATION_HOOKS,
  type AutomationProposalAgentEvent,
  agentEventSchema,
} from '@usagii/shared';
import {
  AutomationAgentService,
  type AutomationCaller,
  describeTrigger,
  warningsOf,
} from '../src/automations/agent-service';
import { buildAutomationMcpTools } from '../src/orchestrator/automation-bridge';
import { createMcpSpawnBridgeHandler } from '../src/orchestrator/mcp-spawn-bridge';
import { bridgeToolAsksItself } from '../src/orchestrator/spawn-approval';
import { automationBindings } from '../src/script/automation-bindings';
import { ScriptHostError } from '../src/script/host-error';
import { BUILT_IN_SKILLS } from '../src/skills/built-in-skills';
import { draft, NOW, PROJECT, pinned, setup, target } from './helpers/automations';

const CHAT: AutomationCaller = { threadId: 'chat', turnId: 'turn' };
const RULE = {
  name: 'Morning review',
  trigger: { kind: 'schedule', timezone: 'UTC', schedule: { type: 'daily', time: '09:00' } },
  action: { type: 'prompt', prompt: 'Look at yesterday.' },
};
const SHELL = { ...RULE, action: { type: 'shell', command: 'bun test' } };
const create = (rule: object = RULE) => ({ operation: 'create', reason: 'You asked.', rule });

const open: AutomationAgentService[] = [];
afterEach(() => {
  for (const agents of open.splice(0)) agents.dispose();
});

async function start() {
  const base = setup();
  const service = await base.boot();
  const events: AutomationProposalAgentEvent[][] = [];
  const agents = new AutomationAgentService({
    service,
    worker: base.worker,
    targets: base.targets,
    projectOfThread: async () => PROJECT,
    projects: async () => [PROJECT],
    harnessIds: () => ['codex', 'claude-code'],
    now: base.time.clock.now,
    onEvents: (batch) => events.push(batch),
  });
  open.push(agents);
  const propose = async (input: object, caller = CHAT) => {
    const { ok, text } = await agents.callTool(caller, 'automations_propose', input as never);
    return ok ? { ok, reply: JSON.parse(text) } : { ok, reply: text };
  };
  const only = async (threadId = 'chat') => {
    const all = await agents.listProposals(threadId);
    const last = all.at(-1);
    if (!last) throw new Error('no proposal');
    return last;
  };
  return { ...base, service, agents, batches: events, propose, only };
}

describe('proposing', () => {
  test('waits for the user: nothing is saved or planned, whatever the rule', async () => {
    const { propose, service, only, batches, time } = await start();
    expect(await propose(create())).toEqual({
      ok: true,
      reply: {
        status: 'awaiting_user_approval',
        proposalId: (await only()).id,
        triggerSummary: 'daily at 09:00 (UTC)',
        targetSummary: 'Usagii, temporary session, agent Build, read-only',
        nextRuns: ['2026-01-21', '2026-01-22', '2026-01-23'].map((day) => `${day}T09:00:00.000Z`),
      },
    });
    expect((await propose(create(SHELL))).ok).toBe(true);
    expect(service.list().automations).toEqual([]);
    expect(time.timers.size).toBe(0);

    // Both within one batch, as events the protocol knows.
    await Bun.sleep(40);
    expect(batches.map((batch) => batch.length)).toEqual([2]);
    for (const event of batches.flat()) expect(agentEventSchema.parse(event)).toEqual(event);
    expect(batches[0]?.map(({ proposal }) => proposal.warnings)).toEqual([[], ['shell']]);
  });

  test('fills in safe defaults and the chat’s project', async () => {
    const { propose, only } = await start();
    await propose(create());
    expect((await only()).rule).toEqual(
      draft({
        name: 'Morning review',
        trigger: RULE.trigger as never,
        action: { type: 'prompt', prompt: 'Look at yesterday.' },
      }),
    );
    await propose(create({ ...RULE, trigger: { kind: 'event', event: 'git.push' } }));
    expect((await only()).rule?.target).toEqual(
      target({ projectScope: { type: 'trigger_project' } }),
    );
  });

  test('projects, sessions and agents can be named, and the reply says what was understood', async () => {
    const { propose, only, session } = await start();
    const threadId = await session('Release prep');
    const { reply } = await propose(
      create({
        ...RULE,
        target: {
          sessionTarget: { type: 'existing_session', threadId: 'release PREP' },
          agentAssignment: { type: 'settings_agent', agentId: 'momo' },
          model: { harnessId: 'codex' },
        },
      }),
    );
    expect((await only()).rule?.target).toEqual({
      projectScope: pinned(),
      sessionTarget: {
        type: 'existing_session',
        threadId,
        sessionTitleSnapshot: 'Release prep',
      },
      agentAssignment: { type: 'settings_agent', agentId: 'momo', nameSnapshot: 'Momo' },
      workspaceMode: 'workspace',
      model: { harnessId: 'codex', providerId: null, modelId: null, effort: 'default' },
    });
    expect(reply.targetSummary).toBe(
      'Usagii, session "Release prep", agent Momo, model codex, workspace',
    );
    expect(await only()).toMatchObject({
      resolved: { projectName: 'Usagii', sessionTitle: 'Release prep', agentName: 'Momo' },
    });
  });

  test('“this session” is the chat it is proposed in; a title that fits two is refused with ids', async () => {
    const { propose, only, session } = await start();
    const chat = await session('Twins');
    const other = await session('Twins');
    const here = (threadId: string) =>
      create({ ...RULE, target: { sessionTarget: { type: 'existing_session', threadId } } });
    await propose(here('this_session'), { ...CHAT, threadId: chat });
    expect((await only(chat)).rule?.target.sessionTarget).toMatchObject({ threadId: chat });
    const { reply } = await propose(here('twins'));
    expect(reply).toContain('several sessions');
    expect(reply).toContain(chat);
    expect(reply).toContain(other);
  });

  test.each<[object, string]>([
    [{ operation: 'create', reason: 'x' }, 'rule: Needed for this operation.'],
    [{ operation: 'delete', reason: 'x' }, 'automationId: Needed for this operation.'],
    [
      create({ ...RULE, trigger: { kind: 'cron' } }),
      'trigger.kind: use one of schedule, event, hook',
    ],
    [
      create({ ...RULE, trigger: { kind: 'schedule', schedule: { type: 'hourly' } } }),
      'trigger.schedule.type: use one of once, interval,',
    ],
    [
      create({
        ...RULE,
        trigger: {
          kind: 'schedule',
          schedule: { type: 'monthly', daysOfMonth: [], time: '09:00' },
        },
      }),
      'Choose a day of the month, or its last day.',
    ],
    [
      create({
        ...RULE,
        trigger: { kind: 'schedule', schedule: { type: 'cron', expression: '0 9 31 2 *' } },
      }),
      'This schedule never runs.',
    ],
    [
      create({
        ...RULE,
        trigger: { kind: 'schedule', schedule: { type: 'once', at: '2025-01-01T09:00:00Z' } },
      }),
      'this time has already passed',
    ],
    [create({ ...RULE, trigger: { kind: 'event', event: 'git.rebase' } }), '"git.push"'],
    [
      create({ ...RULE, action: { ...RULE.action, blocking: true } }),
      'action: Unrecognized key: "blocking"',
    ],
    [create({ ...SHELL, action: { ...SHELL.action, blocking: true } }), 'Only hook.before_prompt'],
    [create({ ...RULE, action: { type: 'workflow', workflowId: 'w' } }), 'workflows can’t run yet'],
    [
      create({ ...RULE, target: { projectScope: { type: 'pinned', projectId: 'nope' } } }),
      'no such project. Use one of "Usagii"',
    ],
    [
      create({ ...RULE, target: { projectScope: { type: 'trigger_project' } } }),
      'This trigger happens in no project.',
    ],
    [
      create({
        ...RULE,
        target: { sessionTarget: { type: 'existing_session', threadId: 'trigger_session' } },
      }),
      'This trigger has no session.',
    ],
    [
      create({
        ...RULE,
        target: { sessionTarget: { type: 'existing_session', threadId: 'Gone' } },
      }),
      'there is no such session',
    ],
    [
      create({
        ...RULE,
        target: { agentAssignment: { type: 'settings_agent', agentId: 'Nobody' } },
      }),
      'Use one of "Build", "Ask", "Momo"',
    ],
    [
      create({ ...RULE, target: { workspaceMode: 'sandbox' } }),
      'target.workspaceMode: use one of read-only, worktree, workspace, full-access',
    ],
    [create({ ...RULE, target: { model: { harnessId: 'gpt' } } }), 'use one of codex, claude-code'],
    [
      { operation: 'toggle', reason: 'x', automationId: crypto.randomUUID() },
      'Use automations_list.',
    ],
  ])('says what to fix: %#', async (input, hint) => {
    const { propose, agents, batches } = await start();
    const { ok, reply } = await propose(input);
    expect(ok).toBe(false);
    expect(reply).toContain(hint);
    expect((reply as string).length).toBeLessThan(400);
    await Bun.sleep(25);
    expect(batches).toEqual([]);
    expect(await agents.listProposals('chat')).toEqual([]);
  });

  test('several at once are proposed together or not at all', async () => {
    const { propose, agents } = await start();
    const bad = await propose({ proposals: [create(), create({ name: 'x' })] });
    expect(bad.reply).toStartWith('Nothing was proposed. 2. ');
    expect(await agents.listProposals('chat')).toEqual([]);
    const good = await propose({ proposals: [create(), create(SHELL)] });
    expect(good.reply).toHaveLength(2);
    expect((await propose({ proposals: Array(6).fill(create()) })).ok).toBe(false);
    for (let i = 0; i < 8; i += 1) expect((await propose(create())).ok).toBe(true);
    expect((await propose(create())).reply).toContain('Too many proposals');
  });

  test('an update keeps what it leaves out, and warnings look at the result', async () => {
    const { service, propose, only } = await start();
    const saved = await service.save(
      draft({ enabled: false, action: { type: 'shell', command: 'bun test' } }),
    );
    await propose({ operation: 'toggle', automationId: saved.id, reason: 'x' });
    expect(await only()).toMatchObject({
      rule: { enabled: true },
      before: { enabled: false },
      warnings: ['shell'],
    });
    await propose({
      operation: 'update',
      automationId: saved.id,
      reason: 'x',
      rule: { action: { cwd: 'web' } },
    });
    expect((await only()).rule).toEqual(
      draft({ enabled: false, action: { type: 'shell', command: 'bun test', cwd: 'web' } }),
    );
    const same = { operation: 'update', automationId: saved.id, reason: 'x', rule: {} };
    expect((await propose(same)).reply).toContain('like that already');
    expect(warningsOf(draft({ action: { type: 'script', code: '1' } }))).toEqual(['script']);
  });

  test('masks secrets in the reason', async () => {
    const { propose, only } = await start();
    const key = `sk-ant-api03-${'a1B2'.repeat(12)}`;
    await propose({ ...create(), reason: `Uses ${key}` });
    expect((await only()).reason).not.toContain(key);
  });
});

describe('automations and subagents', () => {
  test('can look but not propose', async () => {
    const { service, store, started, agents, propose } = await start();
    const { id } = await service.save(draft());
    store.putOrigin({ threadId: 'made', automationId: id, runId: crypto.randomUUID(), depth: 1 });
    await service.fire(id, { trigger: 'manual' });
    started[0]?.onThread('borrowed');
    await agents.inherit('made', 'side of made');
    await agents.inherit('borrowed', 'side of borrowed');
    await agents.inherit('chat', 'side of chat');

    for (const caller of [
      { ...CHAT, threadId: 'made' },
      { ...CHAT, threadId: 'borrowed' },
      { ...CHAT, threadId: 'side of made' },
      { ...CHAT, threadId: 'side of borrowed' },
      { ...CHAT, subagent: true },
    ]) {
      expect(await agents.tools(caller)).toEqual(['automations_list']);
      // The list is not the only guard.
      expect((await propose(create(), caller)).reply).toContain('can’t propose automations');
      expect((await agents.callTool(caller, 'automations_list', {})).ok).toBe(true);
      const names = Object.keys(automationBindings(await agents.scriptSurface(caller)));
      expect(names).toEqual(['list', 'previewSchedule']);
    }
    expect(await agents.tools(CHAT)).toEqual(['automations_list', 'automations_propose']);
    expect(await agents.tools({ ...CHAT, threadId: 'side of chat' })).toHaveLength(2);
    // The user's own chat is free again once the run is over.
    started[0]?.finish();
    await Bun.sleep(5);
    expect(await agents.tools({ ...CHAT, threadId: 'borrowed' })).toHaveLength(2);
  });
});

describe('the user’s answer', () => {
  test('approving saves the rule and plans it, once', async () => {
    const { propose, agents, service, only, batches } = await start();
    await propose(create());
    const { id } = await only();
    const { proposal, automation } = await agents.resolve(id, 'approve');
    expect(proposal).toMatchObject({ status: 'approved', resolvedAt: NOW });
    expect(automation?.nextRunAt).toBe(Date.UTC(2026, 0, 21, 9));
    expect(service.list().automations).toHaveLength(1);
    await Promise.all(
      [1, 2].map(() => expect(agents.resolve(id, 'approve')).rejects.toThrow('already_resolved')),
    );
    expect(service.list().automations).toHaveLength(1);
    await Bun.sleep(25);
    expect(batches.flat().at(-1)?.proposal.status).toBe('approved');
  });

  test('two answers at the same moment count once', async () => {
    const { propose, agents, service, only } = await start();
    await propose(create());
    const { id } = await only();
    const answers = await Promise.allSettled([
      agents.resolve(id, 'approve'),
      agents.resolve(id, 'approve'),
    ]);
    expect(answers.map(({ status }) => status)).toEqual(['fulfilled', 'rejected']);
    expect(service.list().automations).toHaveLength(1);
  });

  test('dismissing changes nothing', async () => {
    const { propose, agents, service, only } = await start();
    await propose(create());
    const { automation } = await agents.resolve((await only()).id, 'dismiss');
    expect(automation).toBeNull();
    expect(service.list().automations).toEqual([]);
    expect((await only()).status).toBe('dismissed');
  });

  test('what the user edited is saved, and deleting deletes', async () => {
    const { propose, agents, service, only } = await start();
    await propose(create(SHELL));
    const mine = draft({ name: 'Mine' });
    const { automation, proposal } = await agents.resolve((await only()).id, 'approve', mine);
    expect(automation?.name).toBe('Mine');
    expect(proposal.rule).toEqual(mine);
    await propose({ operation: 'delete', automationId: automation?.id, reason: 'x' });
    expect(await only()).toMatchObject({ rule: null, before: { name: 'Mine' } });
    await agents.resolve((await only()).id, 'approve');
    expect(service.list().automations).toEqual([]);
  });

  test('a rule that changed in the meantime is not overwritten', async () => {
    const { propose, agents, service, only } = await start();
    const { id } = await service.save(draft());
    await propose({ operation: 'toggle', automationId: id, reason: 'x' });
    await service.save(draft({ name: 'Renamed' }), id);
    await expect(agents.resolve((await only()).id, 'approve')).rejects.toThrow('changed after');
    expect((await only()).status).toBe('pending');
    expect(service.list().automations[0]).toMatchObject({ name: 'Renamed', enabled: true });
  });

  test('a proposal that can’t be saved stays open', async () => {
    const { propose, agents, service, only, time } = await start();
    const schedule = { type: 'once', at: '2026-01-20T13:00:00Z' };
    await propose(create({ ...RULE, trigger: { kind: 'schedule', schedule } }));
    time.jump(2 * 3_600_000);
    await expect(agents.resolve((await only()).id, 'approve')).rejects.toThrow('already passed');
    expect((await only()).status).toBe('pending');
    expect(service.list().automations).toEqual([]);
  });
});

describe('both ways in', () => {
  test('the list says the same through the tool and a script', async () => {
    const { service, agents } = await start();
    const { id } = await service.save(draft());
    const run = await service.fire(id, { trigger: 'manual' });
    expect(run.run?.status).toBe('running');
    const expected = [
      {
        id,
        name: 'Nightly check',
        enabled: true,
        triggerSummary: 'every 1 hours (UTC)',
        targetSummary: 'Usagii, temporary session, agent Build, read-only',
        assignedAgentName: 'Build',
        actionType: 'prompt',
        lastRunStatus: 'running',
      },
    ];
    const { text } = await agents.callTool(CHAT, 'automations_list', {});
    expect(JSON.parse(text)).toEqual(expected);
    const { list } = automationBindings(await agents.scriptSurface(CHAT));
    expect(await list?.handler([], new AbortController().signal)).toEqual(expected);
  });

  test('a script can preview, propose, and catch what is wrong', async () => {
    const { agents, only, service } = await start();
    const { signal } = new AbortController();
    const { previewSchedule, propose } = automationBindings(await agents.scriptSurface(CHAT));
    const every = { type: 'interval', every: 2, unit: 'hours' };
    expect(await previewSchedule?.handler([every, 2], signal)).toEqual({
      nextRuns: ['2026-01-20T14:00:00.000Z', '2026-01-20T16:00:00.000Z'],
    });
    await expect(
      previewSchedule?.handler([{ ...every, every: 1, unit: 'minutes' }], signal),
    ).rejects.toThrow('at least 5 minutes');
    await expect(previewSchedule?.handler([every, 99], signal)).rejects.toThrow('1 to 10');
    expect(await propose?.handler([[create()]], signal)).toMatchObject([
      { status: 'awaiting_user_approval', proposalId: (await only()).id },
    ]);
    expect(service.list().automations).toEqual([]);
    await expect(propose?.handler([{}], signal)).rejects.toThrow(ScriptHostError);
  });

  test('the bridge lists the tools in few words and passes the answer on', async () => {
    const calls: unknown[] = [];
    const handler = createMcpSpawnBridgeHandler(
      async () => ({ ok: true, status: 'completed', summary: '' }),
      {
        tools: ['automations_list', 'automations_propose'],
        automationTransport: async (request) => {
          calls.push(request);
          return { ok: false, text: 'rule: Needed for this operation.' };
        },
      },
    );
    const ask = async (method: string, params?: object) =>
      JSON.parse((await handler(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }))) ?? '')
        .result;
    const { tools } = await ask('tools/list');
    expect(tools.map(({ name }: { name: string }) => name)).toEqual([
      'automations_list',
      'automations_propose',
    ]);
    const call = { name: 'automations_propose', arguments: { operation: 'create', reason: 'x' } };
    expect(await ask('tools/call', call)).toMatchObject({
      isError: true,
      content: [{ text: 'rule: Needed for this operation.' }],
    });
    expect(calls).toEqual([{ tool: call.name, arguments: call.arguments }]);
    // About four characters are one token; the limit is 150.
    const words = buildAutomationMcpTools(['automations_list', 'automations_propose'])
      .map(({ description }) => description)
      .join('');
    expect(words.length / 4).toBeLessThan(150);
  });

  test('the harness asks no second question about them, unless a rule denies the tool', () => {
    const title = 'mcp__usagii-subagents__automations_propose';
    const rules = (decision: 'allow' | 'deny') =>
      ({ evaluateRules: () => ({ decision, rule: null }) }) as never;
    expect(bridgeToolAsksItself(title, rules('allow'))).toBe(true);
    expect(bridgeToolAsksItself(title, rules('deny'))).toBe(false);
  });
});

describe('the skill', () => {
  const text =
    BUILT_IN_SKILLS.find(({ name }) => name === 'uraura-automations')?.instructions ?? '';

  test('its examples are accepted as they are', async () => {
    const { propose, session } = await start();
    const threadId = await session('Here');
    const examples = [...text.matchAll(/```json\n([\s\S]*?)```/g)].map(([, json]) =>
      JSON.parse(json ?? ''),
    );
    expect(examples).toHaveLength(3);
    for (const rule of examples) {
      expect(await propose(create(rule), { ...CHAT, threadId })).toMatchObject({ ok: true });
    }
  });

  test('names every event and hook', () => {
    for (const name of [...AUTOMATION_EVENTS, ...AUTOMATION_HOOKS]) {
      expect(text).toContain(`\`${name}\``);
    }
  });
});

test('one line per trigger', () => {
  const at = (schedule: object) =>
    describeTrigger({ kind: 'schedule', timezone: 'UTC', schedule } as never);
  expect([
    at({ type: 'daily', time: '09:00', weekdaysOnly: true }),
    at({ type: 'weekly', daysOfWeek: [1, 5], time: '09:00' }),
    at({ type: 'monthly', daysOfMonth: [1], lastDayOfMonth: true, time: '09:00' }),
    at({ type: 'cron', expression: '0 9 * * *' }),
    describeTrigger({ kind: 'event', event: 'git.push' }),
    describeTrigger({ kind: 'hook', hook: 'hook.after_tool', toolMatcher: 'fs_write' }),
  ]).toEqual([
    'weekdays at 09:00 (UTC)',
    'Mon, Fri at 09:00 (UTC)',
    'monthly on 1, last day at 09:00 (UTC)',
    'cron 0 9 * * * (UTC)',
    'git.push',
    'hook.after_tool (fs_write)',
  ]);
});
