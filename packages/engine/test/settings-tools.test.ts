import { expect, test } from 'bun:test';
import {
  AGENT_SETTINGS_AREAS,
  type AppearanceSettings,
  DEFAULT_APPEARANCE_SETTINGS,
  DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS,
  type SettingsChange,
  settingsChangeSchema,
} from '@usagii/shared';
import { ApprovalPolicyEngine } from '../src/acp/approvals';
import { AppRouter } from '../src/app/router';
import { AppSettingsService } from '../src/app/settings';
import { SettingsTools } from '../src/app/settings-tools';
import type { McpRelaySession } from '../src/mcp/relay';
import type { McpAsk } from '../src/mcp/service';

function setup(options: { readOnly?: boolean; root?: string | null } = {}) {
  const rows = new Map<string, string>();
  const settings = new AppSettingsService(
    {
      appOp: async <T>(method: string, input: unknown) => {
        const { key, scope, json } = input as { key: string; scope: string; json: string | null };
        if (method === 'listSetting') {
          return [...rows]
            .filter(([id]) => id.startsWith(`${key}|`))
            .map(([id, text]) => ({ scope: id.slice(key.length + 1), json: text })) as T;
        }
        if (json === null) rows.delete(`${key}|${scope}`);
        else rows.set(`${key}|${scope}`, json);
        return undefined as T;
      },
    },
    new AppRouter(),
  );
  let appearance: AppearanceSettings = DEFAULT_APPEARANCE_SETTINGS;
  let subagents = DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS;
  const asked: McpAsk[] = [];
  const outside: string[] = [];
  let answer: () => boolean | Promise<boolean> = () => true;
  let session: McpRelaySession | undefined;
  const tools = new SettingsTools({
    settings,
    appearance: {
      getState: async () => ({ settings: appearance, themes: [] }) as never,
      updateSettings: async (next) => {
        appearance = next;
        return {} as never;
      },
    },
    subagents: {
      getSettings: async () => ({ settings: subagents }),
      updateSettings: async (mutate) => {
        subagents = mutate(subagents);
        return subagents;
      },
    },
    owner: async (root) => root,
    names: async () => [{ id: 'mcp-1', name: 'Linear' }],
    relay: {
      pipeName: 'pipe',
      listen: async () => undefined,
      open: (start) => {
        session = start();
        return { token: 'token', close: () => undefined };
      },
    },
    onOutsideChange: (area) => outside.push(area),
  });
  const turn = tools.openTurn({
    root: options.root ?? null,
    readOnly: options.readOnly ?? false,
    refuses: async () => false,
    ask: async (call) => {
      asked.push(call);
      return answer();
    },
  });
  let id = 0;
  const rpc = (method: string, params: object) =>
    new Promise<Record<string, unknown>>((done) => {
      id += 1;
      session?.handle(JSON.stringify({ id, method, params }), (message) =>
        done((message as { result: Record<string, unknown> }).result),
      );
    });
  const call = async (name: string, args: object = {}) => {
    const result = await rpc('tools/call', { name, arguments: args });
    const [content] = result.content as { text: string }[];
    return { failed: result.isError === true, text: content?.text ?? '' };
  };
  return {
    turn,
    asked,
    outside,
    settings,
    call,
    appearance: () => appearance,
    subagents: () => subagents,
    onAsk: (next: typeof answer) => {
      answer = next;
    },
    tools: async () =>
      ((await rpc('tools/list', {})).tools as { name: string }[]).map(({ name }) => name),
  };
}

test('every area can be read, with what its fields accept', async () => {
  const { call } = setup({ root: 'C:\\repo' });
  const list = (await call('read')).text;
  for (const area of AGENT_SETTINGS_AREAS) {
    expect(list).toContain(`${area}: `);
    const reply = await call('read', { area });
    expect(reply.failed).toBe(false);
    const { values, accepts } = JSON.parse(reply.text);
    expect(Object.keys(accepts.properties).sort()).toEqual(Object.keys(values).sort());
  }
  const role = JSON.parse((await call('read', { area: 'subagents', item: 'explore' })).text);
  expect(role.values.id).toBe('explore');
  expect(Object.keys(role.accepts.properties)).toContain('instructions');
});

test('a change is written only after the user allowed exactly that', async () => {
  const { call, asked, settings, onAsk } = setup();
  const change = { area: 'notifications', set: { doneSound: 'none', events: { checks: false } } };
  onAsk(() => false);
  expect((await call('change', change)).failed).toBe(true);
  expect((await settings.get('notifications')).doneSound).toBe('chime');

  onAsk(() => true);
  expect((await call('change', change)).failed).toBe(false);
  const saved = await settings.get('notifications');
  expect(saved.doneSound).toBe('none');
  // Only the named switch changed.
  expect(saved.events).toMatchObject({ checks: false, done: true });
  expect(asked[1]).toMatchObject({
    force: true,
    change: {
      area: 'notifications',
      action: 'set',
      project: false,
      rows: [
        { field: 'doneSound', before: 'chime', after: 'none', access: false },
        { field: 'events', name: 'checks', before: true, after: false, access: false },
      ],
    },
  });
  expect(settingsChangeSchema.safeParse(asked[1]?.change).success).toBe(true);
  // Nothing left to change: no card.
  await call('change', change);
  expect(asked).toHaveLength(2);
});

test('a setting that changed while the card was open is not overwritten', async () => {
  const { call, settings, onAsk } = setup();
  onAsk(async () => {
    await settings.patch('notifications', { doneSound: 'bell' });
    return true;
  });
  const reply = await call('change', { area: 'notifications', set: { doneSound: 'none' } });
  expect(reply).toMatchObject({ failed: true });
  expect((await settings.get('notifications')).doneSound).toBe('bell');
});

test('what decides about access is marked, and named the way the user knows it', async () => {
  const { call, asked, settings } = setup({ root: 'C:\\repo' });
  await call('change', { area: 'computer', set: { enabled: true } });
  await call('change', { area: 'mcp', set: { enabled: { 'mcp-1': false } } });
  await call('change', { area: 'project', set: { permission: 'full' } });
  await call('change', { area: 'agents', item: 'reviewer', set: { readOnly: false } });
  expect(asked.map(({ change }) => change?.rows)).toEqual([
    [{ field: 'enabled', before: false, after: true, access: true }],
    [{ field: 'enabled', name: 'Linear', before: true, after: false, access: true }],
    [{ field: 'permission', before: null, after: 'full', access: true }],
    [{ field: 'readOnly', before: true, after: false, access: true }],
  ]);
  // Only this project got it.
  expect((await settings.get('project')).permission).toBeNull();
  expect((await settings.get('project', 'C:\\repo')).permission).toBe('full');
});

test('agents and subagents are added, changed and removed one at a time', async () => {
  const { call, asked, outside, settings, subagents } = setup();
  const add = {
    area: 'agents',
    action: 'add',
    item: 'writer',
    set: { name: 'Writer', instructions: 'Short.' },
  };
  expect((await call('change', add)).failed).toBe(false);
  expect(asked[0]?.change).toMatchObject({ action: 'add', item: 'Writer' });
  expect((await settings.get('agents')).agents.at(-1)).toMatchObject({ id: 'writer', on: true });
  expect((await call('change', { area: 'agents', action: 'remove', item: 'writer' })).failed).toBe(
    false,
  );
  expect((await settings.get('agents')).agents.map(({ id }) => id)).toEqual([
    'builder',
    'reviewer',
  ]);
  const role = { area: 'subagents', item: 'explore', set: { instructions: 'Look first.' } };
  expect((await call('change', role)).failed).toBe(false);
  expect(subagents().profiles.find(({ id }) => id === 'explore')?.instructions).toBe('Look first.');
  expect(
    (
      await call('change', {
        area: 'subagents',
        action: 'add',
        item: 'docs',
        set: { name: 'Docs', role: 'Writes docs' },
      })
    ).failed,
  ).toBe(false);
  expect(subagents().profiles.at(-1)?.workspaceMode).toBe('read_only');
  expect(outside).toEqual(['subagents', 'subagents']);
});

test('bad requests are explained and never shown to the user', async () => {
  const { call, asked, appearance } = setup();
  for (const args of [
    { area: 'providers', set: {} },
    { area: 'notifications', set: { doneSound: 'gong' } },
    { area: 'notifications', set: { apiKey: 'x' } },
    { area: 'skills', set: { instructed: {} } },
    { area: 'agents', set: { agents: [] } },
    { area: 'agents', action: 'remove', item: 'builder' },
    { area: 'agents', item: 'builder', set: { id: 'other' } },
    { area: 'mcp', set: { enabled: { nope: true } } },
    { area: 'project', set: { permission: 'full' } },
    { area: 'updates', project: true, set: { channel: 'beta' } },
  ]) {
    const reply = await call('change', args);
    expect([args, reply.failed]).toEqual([args, true]);
    expect(reply.text).not.toBe('This did not work.');
  }
  expect(asked).toEqual([]);
  expect((await call('change', { area: 'appearance', set: { timeFormat: '12h' } })).failed).toBe(
    false,
  );
  expect(appearance().timeFormat).toBe('12h');
});

test('a read-only chat can only read', async () => {
  const { tools, call, asked, turn } = setup({ readOnly: true });
  expect(await tools()).toEqual(['read']);
  expect((await call('change', { area: 'updates', set: { automatic: true } })).failed).toBe(true);
  expect(asked).toEqual([]);
  expect(turn.asksItself('mcp__usagii-settings__change')).toBe(true);
  expect(turn.asksItself('rm -rf usagii-settings.change')).toBe(false);
});

test('full access and an earlier "allow in thread" still ask', async () => {
  const toolKey = 'mcp__usagii-settings__change';
  const approvals = new ApprovalPolicyEngine({
    defaultMode: 'allow',
    initialThreadGrants: new Set([toolKey]),
  });
  const change: SettingsChange = { area: 'updates', action: 'set', project: false, rows: [] };
  const pending = approvals.requestApproval({
    threadId: 't',
    turnId: 'u',
    sessionId: 'mcp',
    toolCallId: 'c',
    toolKey,
    title: 'Change',
    toolKind: 'other',
    forceAsk: true,
    change,
  });
  const [open] = approvals.listPending('t');
  expect(open?.change).toEqual(change);
  approvals.resolveRequest(open?.requestId ?? '', 'allow_once', 't');
  expect((await pending).decision).toBe('allow_once');
});
