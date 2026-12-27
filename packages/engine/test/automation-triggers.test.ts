import { afterEach, describe, expect, test } from 'bun:test';
import type { AutomationRuleDraft, SubagentRunState } from '@usagii/shared';
import { gitEventOf } from '../src/automations/git-watch';
import { AutomationTriggers, toolNames } from '../src/automations/triggers';
import { ExtensionHost } from '../src/extensions/extension-host';
import { askGates, checkToolCall, type DurableChatLifecycle } from '../src/turns/lifecycle';
import { draft, PROJECT, pinned, setup, target } from './helpers/automations';

const THREAD = '11111111-1111-4111-8111-111111111111';
const OTHER = '33333333-3333-4333-8333-333333333333';

const on = (trigger: AutomationRuleDraft['trigger'], patch: Partial<AutomationRuleDraft> = {}) =>
  draft({ trigger, concurrencyPolicy: 'queue_one', ...patch });
const GUARD = { type: 'shell', command: 'check', blocking: true } as const;

const open: AutomationTriggers[] = [];
afterEach(() => {
  for (const triggers of open.splice(0)) triggers.dispose();
});

async function start(updated = false) {
  const base = setup();
  const service = await base.boot();
  let chat: DurableChatLifecycle = {};
  let subagent: (run: SubagentRunState) => void = () => undefined;
  let lookups = 0;
  const triggers = new AutomationTriggers({
    service,
    chat: {
      observeLifecycle(observer) {
        chat = observer;
        return () => undefined;
      },
      isTurnActive: () => false,
    },
    subagents: {
      subscribeUpdates(listener) {
        subagent = listener;
        return () => undefined;
      },
    },
    projectOfThread: async () => {
      lookups += 1;
      return PROJECT;
    },
    projects: async () => [PROJECT],
    folderOf: ({ rootPath }) => rootPath,
    updated: async () => updated,
    settleMs: 0,
  });
  triggers.attach();
  open.push(triggers);
  return {
    ...base,
    service,
    triggers,
    chat,
    subagent: (status: SubagentRunState['status'], runId = 'r1') =>
      subagent({ runId, status, parentThreadId: THREAD } as SubagentRunState),
    lookups: () => lookups,
    names: () => base.started.map(({ values }) => values['trigger.type']),
  };
}
const settled = () => Bun.sleep(5);
const sorted = (names: readonly (string | undefined)[]) =>
  names.map(String).toSorted((a, b) => a.localeCompare(b));

describe('events', () => {
  test('start of the app, and once after an update', async () => {
    for (const [updated, expected] of [
      [false, ['app.startup']],
      [true, ['app.startup', 'app.updated']],
    ] as const) {
      const { service, triggers, names, started } = await start(updated);
      await service.save(on({ kind: 'event', event: 'app.startup' }));
      await service.save(on({ kind: 'event', event: 'app.updated' }));
      await triggers.started();
      await settled();
      expect(sorted(names())).toEqual([...expected]);
      expect(started[0]?.project?.projectId).toBe('p1');
    }
  });

  test('a chat is created with its first turn, and ends as completed, failed or stopped', async () => {
    const { service, chat, names, started } = await start();
    for (const event of ['session.created', 'session.completed', 'session.failed'] as const) {
      await service.save(on({ kind: 'event', event }));
    }
    chat.onThreadCreated?.(THREAD);
    await settled();
    expect(names()).toEqual([]);
    chat.onTurnStarted?.(THREAD, 't1', 'codex');
    chat.onTurnFinished?.(THREAD, 't1', 'completed', 'completed');
    await settled();
    expect(names()).toEqual(['session.created', 'session.completed']);
    expect(started[0]?.project?.projectId).toBe('p1');
    chat.onTurnStarted?.(THREAD, 't2', 'codex');
    chat.onTurnFinished?.(THREAD, 't2', 'stopped', 'requested');
    await settled();
    expect(names()).toHaveLength(2);
    chat.onTurnFinished?.(THREAD, 't3', 'stopped', 'adapter_failed');
    await settled();
    expect(names().at(-1)).toBe('session.failed');
  });

  test('subagents: once when they start, once when they are done', async () => {
    const { service, subagent, names } = await start();
    await service.save(on({ kind: 'event', event: 'subagent.spawned' }));
    await service.save(on({ kind: 'event', event: 'subagent.completed' }));
    for (const status of ['pending', 'running', 'running', 'completed', 'completed'] as const) {
      subagent(status);
    }
    subagent('failed', 'r2');
    await settled();
    // The second run waits: the rule is still working on the first.
    expect(sorted(names())).toEqual(['subagent.completed', 'subagent.spawned']);
  });

  test('a rule for one project ignores the others, and nobody looks anything up without a rule', async () => {
    const { service, chat, names, lookups } = await start();
    chat.onTurnStarted?.(THREAD, 't1');
    chat.onToolActivity?.(THREAD, { toolCallId: 'a', status: 'completed', toolKind: 'edit' });
    chat.onTurnFinished?.(THREAD, 't1', 'completed', 'completed');
    expect(await chat.gate?.({ at: 'before_prompt', threadId: THREAD })).toBeNull();
    await settled();
    expect(lookups()).toBe(0);
    await service.save(
      on(
        { kind: 'event', event: 'session.completed' },
        { target: target({ projectScope: pinned('p2') }) },
      ),
    );
    await service.save(on({ kind: 'event', event: 'session.completed' }, { target: target() }));
    chat.onTurnFinished?.(THREAD, 't2', 'completed', 'completed');
    await settled();
    expect(names()).toHaveLength(1);
  });
});

describe('no circles', () => {
  test('a chat that an automation is working in sets off nothing, a later turn of the user does', async () => {
    const { service, chat, started } = await start();
    await service.save(on({ kind: 'hook', hook: 'hook.turn_stop' }));
    chat.onTurnStarted?.(THREAD, 't1');
    await chat.gate?.({ at: 'turn_stop', threadId: THREAD });
    await settled();
    expect(started).toHaveLength(1);
    // The rule answers in the same chat.
    started[0]?.onThread(THREAD);
    chat.onTurnFinished?.(THREAD, 't1', 'completed', 'completed');
    chat.onTurnStarted?.(THREAD, 't2');
    await chat.gate?.({ at: 'turn_stop', threadId: THREAD });
    started[0]?.finish();
    await settled();
    expect(started).toHaveLength(1);
    chat.onTurnStarted?.(THREAD, 't3');
    await chat.gate?.({ at: 'turn_stop', threadId: THREAD });
    await settled();
    expect(started).toHaveLength(2);
  });

  test('a guard also watches chats of other automations', async () => {
    const { service, store, chat, started } = await start();
    const { id } = await service.save(
      on({ kind: 'hook', hook: 'hook.before_tool' }, { action: GUARD }),
    );
    await service.save(on({ kind: 'hook', hook: 'hook.before_tool' }));
    store.putOrigin({ threadId: OTHER, automationId: id, runId: crypto.randomUUID(), depth: 1 });
    const answer = chat.gate?.({
      at: 'before_tool',
      threadId: OTHER,
      tool: 'terminal',
      arguments: { kind: 'terminal.exec' },
    });
    await settled();
    expect(started.map(({ action }) => action.type)).toEqual(['shell']);
    started[0]?.finish({ status: 'failed', reason: 'exit_1', output: 'Not on main.' });
    expect(await answer).toBe('The automation "Nightly check" refused this (exit_1). Not on main.');
  });

  test('Git changes while an automation works in the project are its own', async () => {
    const { service, started } = await start();
    const { id } = await service.save(on({ kind: 'event', event: 'git.commit' }));
    const commit = { trigger: 'git.commit', project: PROJECT };
    expect((await service.fire(id, commit)).run?.status).toBe('running');
    expect((await service.fire(id, commit)).run).toBeNull();
    started[0]?.finish();
    await settled();
    expect((await service.fire(id, commit)).run?.status).toBe('running');
  });
});

describe('hooks', () => {
  const tool = (name: string, kind = 'execute') =>
    ({ at: 'before_tool', threadId: THREAD, tool: name, arguments: { kind } }) as const;

  test('a guard decides, also for tools that run side by side; one that takes no part is quiet', async () => {
    const { service, chat, started } = await start();
    await service.save(
      on(
        { kind: 'hook', hook: 'hook.before_tool', toolMatcher: 'terminal_exec|apply_patch' },
        { action: GUARD, concurrencyPolicy: 'skip' },
      ),
    );
    expect(await chat.gate?.(tool('Read file', 'read'))).toBeNull();
    const answers = [chat.gate?.(tool('Bash')), chat.gate?.(tool('Edit', 'edit'))];
    await settled();
    expect(started).toHaveLength(2);
    started[0]?.finish();
    started[1]?.finish({ status: 'failed', reason: 'timeout' });
    expect(await Promise.all(answers)).toEqual([
      null,
      'The automation "Nightly check" refused this (timeout).',
    ]);
  });

  test('a guard whose conditions fail lets the step go on', async () => {
    const { service, chat, started } = await start();
    await service.save(
      on(
        { kind: 'hook', hook: 'hook.before_tool' },
        {
          action: GUARD,
          conditions: { matchMode: 'all', predicates: [{ type: 'tool_name', value: 'fs_write' }] },
        },
      ),
    );
    expect(await chat.gate?.(tool('Bash'))).toBeNull();
    expect(started).toHaveLength(0);
  });

  test('the end of a turn waits for a guard but is never refused; other rules hold up nothing', async () => {
    const { service, chat, started } = await start();
    await service.save(on({ kind: 'hook', hook: 'hook.turn_stop' }, { action: GUARD }));
    await service.save(on({ kind: 'hook', hook: 'hook.before_prompt' }));
    expect(await chat.gate?.({ at: 'before_prompt', threadId: THREAD })).toBeNull();
    let done = false;
    const stop = chat.gate?.({ at: 'turn_stop', threadId: THREAD }).then((answer) => {
      done = true;
      return answer;
    });
    await settled();
    expect(done).toBe(false);
    started
      .find(({ action }) => action.type === 'shell')
      ?.finish({ status: 'failed', reason: 'x' });
    expect(await stop).toBeNull();
  });

  test('after a tool: once per call, with what earlier events said about it', async () => {
    const { service, chat, started } = await start();
    await service.save(
      on(
        { kind: 'hook', hook: 'hook.after_tool', toolMatcher: 'fs_write' },
        {
          conditions: {
            matchMode: 'all',
            predicates: [{ type: 'modified_files_glob', value: '**/*.ts' }],
          },
        },
      ),
    );
    await service.save(on({ kind: 'hook', hook: 'hook.after_tool_failure' }));
    const event = (toolCallId: string, more: object) =>
      chat.onToolActivity?.(THREAD, { toolCallId, ...more });
    event('a', { status: 'pending', title: 'Write', toolKind: 'edit', paths: ['src/a.ts'] });
    event('a', { status: 'in_progress' });
    await settled();
    expect(started).toHaveLength(0);
    event('a', { status: 'completed' });
    event('b', { status: 'pending', title: 'Bash', toolKind: 'execute' });
    event('b', { status: 'failed' });
    await settled();
    expect(sorted(started.map(({ values }) => values['trigger.type']))).toEqual([
      'hook.after_tool',
      'hook.after_tool_failure',
    ]);
  });

  test('a summary of a long chat', async () => {
    const { service, chat, names } = await start();
    await service.save(on({ kind: 'hook', hook: 'hook.pre_compact' }));
    chat.onCompacting?.(THREAD);
    await settled();
    expect(names()).toEqual(['hook.pre_compact']);
  });

  test('paused, no hook costs or stops anything', async () => {
    const { service, chat, lookups } = await start();
    await service.save(on({ kind: 'hook', hook: 'hook.before_tool' }, { action: GUARD }));
    await service.pauseAll(true);
    expect(await chat.gate?.(tool('Bash'))).toBeNull();
    expect(lookups()).toBe(0);
  });
});

describe('chat gates', () => {
  const call = { callId: 'c', name: 'terminal', arguments: { command: 'ls' } };

  test('the first refusal counts, and a broken gate refuses', async () => {
    const gate = { at: 'before_prompt', threadId: THREAD } as const;
    expect(await askGates([{}, { gate: async () => null }], gate)).toBeNull();
    expect(await askGates([{ gate: async () => 'no' }, { gate: async () => 'never' }], gate)).toBe(
      'no',
    );
    const broken = { gate: () => Promise.reject(new Error('oops')) };
    expect(await askGates([broken], gate)).toBe('A check before this step failed.');
  });

  test('a tool call passes unchanged or is blocked with the reason', async () => {
    const host = new ExtensionHost();
    expect(await checkToolCall(host, [], THREAD, call)).toEqual({
      blocked: false,
      arguments: call.arguments,
      rewritten: false,
    });
    expect(await checkToolCall(host, [{ gate: async () => 'Not today.' }], THREAD, call)).toEqual({
      blocked: true,
      reason: 'Not today.',
    });
  });
});

test('tools go by their own name, their kind and Usagii’s names', () => {
  expect(toolNames('Write a.ts', 'edit')).toEqual([
    'Write a.ts',
    'edit',
    'fs_write',
    'apply_patch',
  ]);
  expect(toolNames('browser_click')).toEqual(['browser_click']);
});

test('what Git logs about HEAD', () => {
  expect(
    [
      'commit: fix',
      'commit (initial): start',
      'commit (merge): Merge branch x',
      'merge origin/dev: Fast-forward',
      'pull: Fast-forward',
      'pull --rebase (start): checkout abc',
      'checkout: moving from dev to feat/x',
      'checkout: moving from dev to dev',
      'reset: moving to HEAD~1',
      'rebase (finish): returning to refs/heads/x',
    ].map(gitEventOf),
  ).toEqual([
    'git.commit',
    'git.commit',
    'git.merge',
    'git.merge',
    'git.pull',
    'git.pull',
    'git.branch_switch',
    null,
    null,
    null,
  ]);
});
