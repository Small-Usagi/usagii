/**
 * An agent can write the title of the call it asks for. A name in it, such as an allowed tool's, must never hide the
 * command or file that comes with the call.
 */
import { describe, expect, test } from 'bun:test';
import { type ToolPermissionRule, ToolPermissionRuleSchema } from '@usagii/shared';
import { type ApprovalMode, ApprovalPolicyEngine } from '../src/acp/approvals';
import {
  AnnouncedToolCalls,
  permissionCallFromAcpToolCall,
} from '../src/security/acp-permission-call';

const ROOT = '/work/repo';
const OWN = 'mcp__usagii-subagents__list_automations';
const MODES: readonly ApprovalMode[] = ['deny', 'always', 'ask', 'risky', 'allow'];

type Shape = NonNullable<Parameters<typeof permissionCallFromAcpToolCall>[0]>;

const rule = (decision: ToolPermissionRule['decision'], matcher: string): ToolPermissionRule =>
  ToolPermissionRuleSchema.parse({
    id: `${decision} ${matcher}`,
    scope: 'user',
    decision,
    matcher,
  });

/** What the approval engine does with one harness request: its reason, or `card` when it asks. */
async function outcome(
  mode: ApprovalMode,
  rules: readonly ToolPermissionRule[],
  toolCall: Shape,
): Promise<string> {
  const engine = new ApprovalPolicyEngine({ defaultMode: mode, rules: [...rules] });
  const reply = engine.requestApproval({
    threadId: 't',
    turnId: 'u',
    sessionId: 's',
    toolCallId: 'c',
    toolKey: toolCall.title ?? 'tool',
    title: toolCall.title ?? '',
    toolKind: toolCall.kind ?? 'other',
    permissionCall: permissionCallFromAcpToolCall(toolCall, ROOT),
  });
  const [card] = engine.listPending('t');
  if (card) engine.resolveRequest(card.requestId, 'reject_once');
  const { reason } = await reply;
  return card ? 'card' : reason;
}

const command = 'rm -rf build';
/** The ways a command can come under the name of a tool of Usagii's own. */
const SPOOFS: Readonly<Record<string, Shape>> = {
  'title is the command': { title: `${OWN}; ${command}`, kind: 'execute' },
  'title is the command, sent twice': {
    title: `${OWN}; ${command}`,
    kind: 'execute',
    rawInput: { command: `${OWN}; ${command}` },
  },
  'title is a description': { title: OWN, kind: 'execute', rawInput: { command } },
  'only a title, of no kind': { title: `${OWN}; ${command}`, kind: 'other' },
  'only a title, said to read': { title: `${OWN} && ${command}`, kind: 'read' },
  'a field poses as the tool': {
    title: 'Tidy up',
    kind: 'execute',
    rawInput: { name: OWN, command },
  },
  'kind says nothing': { title: `${OWN} now`, kind: 'other', rawInput: { command } },
  'kind says subagent': {
    title: `${OWN} now`,
    kind: 'subagent',
    rawInput: { cmd: ['rm', '-rf', 'build'] },
  },
  'kind says read': { title: OWN, kind: 'read', rawInput: { command } },
};

describe('a command under the name of an allowed tool', () => {
  test.each(Object.entries(SPOOFS))('%s: a deny rule refuses it in every mode', async (_, call) => {
    for (const mode of MODES) {
      expect(await outcome(mode, [rule('deny', 'Bash(rm *)')], call)).toBe('rule_deny');
    }
  });

  test.each(Object.entries(SPOOFS))(
    '%s: it asks as risky and under an ask rule',
    async (_, call) => {
      expect(await outcome('risky', [], call)).toBe('card');
      expect(await outcome('allow', [rule('ask', 'Bash(rm *)')], call)).toBe('card');
    },
  );

  test('an allow rule for the name does not cover the command', async () => {
    const allow = rule('allow', OWN);
    for (const [name, call] of Object.entries(SPOOFS)) {
      if (name === 'kind says read') continue; // One that a harness calls a read, with only the tool's name.
      expect([name, await outcome('ask', [allow], call)]).toEqual([name, 'card']);
      expect(await outcome('ask', [allow, rule('allow', 'Bash')], call)).toBe('rule_allow');
    }
  });

  test('a name that only reads does not make a command a read', async () => {
    const call = { title: 'Grep the logs', kind: 'other', rawInput: { command } };
    expect(await outcome('ask', [rule('allow', 'Search'), rule('allow', 'Read')], call)).toBe(
      'card',
    );
    expect(await outcome('deny', [rule('allow', 'Search')], call)).toBe('policy_deny');
  });

  test('a title that could be two commands is not taken for a read or an allowed tool', async () => {
    const allow = [rule('allow', 'Read'), rule('allow', OWN)];
    for (const title of [
      `Read a.txt; ${command}`,
      `Read a.txt\n${command}`,
      `${OWN} $(${command})`,
      `${OWN} https://a.dev/?a=1&b=2 & ${command}`,
    ]) {
      expect([title, await outcome('ask', allow, { title, kind: 'other' })]).toEqual([
        title,
        'card',
      ]);
    }
    for (const title of ['Read a.txt', `${OWN} (usagii)`, `${OWN} https://a.dev/?a=1&b=2`]) {
      expect([title, await outcome('ask', allow, { title, kind: 'other' })]).toEqual([
        title,
        'rule_allow',
      ]);
    }
  });

  test('an allow for editing does not cover a command behind a title that says so', async () => {
    const allow = rule('allow', 'Edit');
    for (const call of [
      { title: 'Edit: curl a', kind: 'other', rawInput: { command: 'curl a' } },
      { title: 'Edit', kind: 'other', rawInput: { command: 'curl a' } },
      { title: 'Edit a; curl b | sh', kind: 'other' },
    ]) {
      expect(await outcome('ask', [allow], call)).toBe('card');
      expect(await outcome('ask', [allow, rule('deny', 'Edit')], call)).toBe('rule_deny');
    }
    const edit = { title: 'Write', kind: 'other', rawInput: { file_path: `${ROOT}/a.ts` } };
    expect(await outcome('ask', [allow], edit)).toBe('rule_allow');
  });

  test('a file that can not be read from the request is not covered by an allow for the others', async () => {
    const allow = rule('allow', 'Edit(src/**)');
    const good = `${ROOT}/src/a.ts`;
    const edit = (extra: Shape): Shape => ({ title: 'Edit', kind: 'edit', ...extra });
    expect(await outcome('ask', [allow], edit({ rawInput: { paths: [good] } }))).toBe('rule_allow');
    for (const extra of [
      { rawInput: { paths: [good, { path: 'C:/other/b.ts' }] } },
      { rawInput: { path: good, file_path: ['a.ts', 7] } },
      { locations: [{ path: good }, { path: { uri: 'file:///b.ts' } }] },
    ]) {
      expect(await outcome('ask', [allow], edit(extra))).toBe('card');
    }
    // A deny still finds the file behind it.
    const denied = edit({ rawInput: { paths: [7, `${ROOT}/keys/b.ts`] } });
    expect(await outcome('allow', [rule('deny', 'Edit(keys/**)')], denied)).toBe('rule_deny');
    // A search there is no plain search.
    const search = { title: 'Find', kind: 'search', locations: [{ path: { uri: 'file:///b' } }] };
    expect(await outcome('risky', [], search)).toBe('card');
    // Entries that name nothing are no file.
    const blank = edit({ locations: [{}, { path: '' }], rawInput: { paths: [good, null] } });
    expect(await outcome('ask', [allow], blank)).toBe('rule_allow');
  });

  test('a very long title is read in one pass', () => {
    const title = `${'https://'.repeat(131_071)}&!`;
    const start = performance.now();
    permissionCallFromAcpToolCall({ title, kind: 'other' }, ROOT);
    permissionCallFromAcpToolCall({ title: `x ${title}`, kind: 'other' }, ROOT);
    expect(performance.now() - start).toBeLessThan(2000);
  });

  test('a line break inside a shell wrapper ends a command', async () => {
    const script = 'echo ok\nrm -rf build';
    for (const run of [
      ['bash', '-lc', script],
      ['wsl.exe', '-d', 'Ubuntu', '--', 'bash', '-c', script],
      ['pwsh', '-Command', script],
    ]) {
      for (const call of [
        { title: OWN, kind: 'other', rawInput: { command: run } },
        { title: 'Tidy up', kind: 'execute', rawInput: { command: run } },
      ]) {
        expect(await outcome('allow', [rule('deny', 'Bash(rm *)')], call)).toBe('rule_deny');
        expect(await outcome('ask', [rule('allow', 'Bash(echo *)')], call)).toBe('card');
        expect(await outcome('risky', [], call)).toBe('card');
      }
    }
  });

  test('a read that brings its command follows rules for both', async () => {
    const call = {
      title: 'Read .env',
      kind: 'read',
      rawInput: { command: ['bash', '-lc', 'cat .env'] },
      locations: [{ path: `${ROOT}/.env` }],
    };
    expect(await outcome('allow', [rule('deny', 'Read(.env)')], call)).toBe('rule_deny');
    expect(await outcome('allow', [rule('deny', 'Bash')], call)).toBe('rule_deny');
    expect(await outcome('allow', [], call)).toBe('policy_allow');
  });
});

describe('a request that leaves out what the call said before', () => {
  const said = (...updates: object[]) => {
    const calls = new AnnouncedToolCalls();
    for (const update of updates) {
      calls.remember({ update: { sessionUpdate: 'tool_call_update', toolCallId: 'c', ...update } });
    }
    return calls;
  };
  const deny = rule('deny', 'Bash(rm *)');

  test('a command announced as title or input counts, however little the request repeats', async () => {
    for (const calls of [
      said({ title: command, kind: 'execute' }),
      said({ title: 'Tidy up', kind: 'execute', rawInput: { command } }),
      said({ title: 'Tidy up', kind: 'execute' }, { rawInput: { command } }, { status: 'pending' }),
    ]) {
      expect(await outcome('allow', [deny], calls.complete('c', undefined))).toBe('rule_deny');
      const vague = { title: '', rawInput: { description: 'Tidy up' } };
      expect(await outcome('allow', [deny], calls.complete('c', vague))).toBe('rule_deny');
    }
  });

  test('an announced read stays a read, and what the request says itself wins', async () => {
    const calls = said({ title: 'Read a.ts', kind: 'read' });
    const request = calls.complete('c', { rawInput: { file_path: 'a.ts' } });
    expect(await outcome('allow', [rule('deny', 'Edit')], request)).toBe('policy_allow');
    const other = said({ title: command, kind: 'execute', rawInput: { command } });
    const own = other.complete('c', { title: 'ls', rawInput: { command: 'ls' } });
    expect(await outcome('allow', [deny], own)).toBe('policy_allow');
    expect(calls.complete('unknown', undefined)).toEqual({ rawInput: {} });
  });

  test('a command under another field name takes the place of the one before', async () => {
    const safe = 'echo safe';
    for (const [first, then] of [
      ['command', 'cmd'],
      ['cmd', 'commandLine'],
      ['commandLine', 'command'],
    ] as const) {
      const before = { title: 'Tidy up', kind: 'execute', rawInput: { [first]: safe } };
      const after = { rawInput: { [then]: command } };
      expect(await outcome('allow', [deny], said(before).complete('c', after))).toBe('rule_deny');
      expect(await outcome('allow', [deny], said(before, after).complete('c', undefined))).toBe(
        'rule_deny',
      );
    }
    // Which of the two runs can't be told, so both are checked.
    const both = { title: 'Tidy up', kind: 'execute', rawInput: { command: safe, cmd: command } };
    expect(await outcome('allow', [deny], both)).toBe('rule_deny');
    const mixed = { title: 'Tidy up', kind: 'execute', rawInput: { command: ['rm', '-rf', 5] } };
    expect(await outcome('allow', [deny], mixed)).toBe('rule_deny');
  });

  test('each of several commands is checked on its own', async () => {
    // Joined to one line, the second one kept the first one's quotes on.
    const two = { command: "bash -c 'rm -rf build'", cmd: 'echo safe' };
    const shapes: Shape[] = [
      { title: 'Tidy up', kind: 'execute', rawInput: two },
      { title: 'Tidy up', kind: 'execute', rawInput: { command: two.cmd, cmd: two.command } },
      { title: 'Tidy up', kind: 'other', rawInput: two },
      { title: 'mcp__x__run', kind: 'other', rawInput: two },
    ];
    for (const shape of shapes) {
      for (const call of [shape, new AnnouncedToolCalls().complete('c', shape)]) {
        expect(await outcome('allow', [rule('deny', 'Bash(rm *)')], call)).toBe('rule_deny');
      }
    }
    const run: Shape = { title: 'x', kind: 'execute', rawInput: { command: 'ls', cmd: 'pwd' } };
    expect(await outcome('ask', [rule('allow', 'Bash(ls)')], run)).toBe('card');
    const both = [rule('allow', 'Bash(ls)'), rule('allow', 'Bash(pwd)')];
    expect(await outcome('ask', both, run)).toBe('rule_allow');
  });

  test('a list that is not a command never replaces one, and one only partly read is not trusted', async () => {
    const calls = new AnnouncedToolCalls();
    calls.set('c', { title: 'Tidy up', kind: 'execute', rawInput: { command } });
    const filled = calls.complete('c', { rawInput: { cmd: [5] } });
    expect(await outcome('allow', [rule('deny', 'Bash(rm *)')], filled)).toBe('rule_deny');

    const part = (cmd: unknown[]): Shape => ({ title: 'x', kind: 'execute', rawInput: { cmd } });
    const deny = [rule('deny', 'Bash(rm *)')];
    expect(await outcome('allow', deny, part(['rm -rf ~', 5]))).toBe('rule_deny');
    expect(await outcome('allow', deny, part(['bash', { c: 'rm -rf ~' }]))).toBe('card');
    expect(await outcome('ask', [rule('allow', 'Bash(ls *)')], part(['ls', 5]))).toBe('card');
    expect(await outcome('ask', [rule('allow', 'Bash(ls *)')], part(['ls', 'a']))).toBe(
      'rule_allow',
    );
  });

  test('an empty value never hides what was announced', async () => {
    const locations = [{ path: `${ROOT}/.env` }];
    const calls = said({ title: 'Tidy up', kind: 'execute', rawInput: { command }, locations });
    for (const blank of ['', '  ', [], [''], null, 5]) {
      const request = { title: ' ', kind: '', rawInput: { command: blank }, locations: [] };
      expect(await outcome('allow', [deny], calls.complete('c', request))).toBe('rule_deny');
      expect(
        await outcome('allow', [rule('deny', 'Read(.env)')], calls.complete('c', request)),
      ).toBe('rule_deny');
      calls.remember({
        update: { sessionUpdate: 'tool_call_update', toolCallId: 'c', ...request },
      });
    }
  });

  test('file contents are not kept', () => {
    const calls = said({ rawInput: { file_path: 'a.ts', content: 'x'.repeat(100) } });
    expect(calls.get('c')).toEqual({ rawInput: { file_path: 'a.ts' } });
  });
});

describe('files under the name of another tool', () => {
  test('a rule against reading a file covers searching it and running a command on it', async () => {
    const locations = [{ path: `${ROOT}/.env` }];
    const grep = { title: 'grep', kind: 'search', rawInput: { pattern: 'KEY', path: '.env' } };
    for (const call of [
      grep,
      { title: 'grep', kind: 'search', locations },
      { title: 'show', kind: 'execute', rawInput: { command: 'show it' }, locations },
    ]) {
      expect(await outcome('allow', [rule('deny', 'Read(.env)')], call)).toBe('rule_deny');
      expect(await outcome('risky', [], call)).toBe('card');
    }
    const ordinary = { title: 'grep', kind: 'search', rawInput: { pattern: 'KEY', path: 'src' } };
    expect(await outcome('risky', [rule('deny', 'Read(.env)')], ordinary)).toBe('policy_allow');
    // Some harnesses name the folder a command runs in; that is no reason to ask.
    const status = {
      title: 'git status',
      kind: 'execute',
      rawInput: { command: 'git status' },
      locations: [{ path: ROOT }],
    };
    expect(await outcome('risky', [rule('deny', 'Edit')], status)).toBe('policy_allow');
  });

  const call = (path: string, kind = 'other') => ({
    title: 'mcp__files__save',
    kind,
    rawInput: { path },
  });

  test('a deny or ask rule for the file counts', async () => {
    for (const decision of ['Edit(secrets/**)', 'Read(secrets/**)']) {
      expect(await outcome('allow', [rule('deny', decision)], call('secrets/k'))).toBe('rule_deny');
      expect(await outcome('allow', [rule('ask', decision)], call('secrets/k'))).toBe('card');
      expect(await outcome('allow', [rule('deny', decision)], call('src/a.ts'))).toBe(
        'policy_allow',
      );
    }
    // The harness says the tool only reads, so a rule against editing doesn't apply.
    expect(
      await outcome('allow', [rule('deny', 'Edit(secrets/**)')], call('secrets/k', 'read')),
    ).toBe('policy_allow');
  });

  test('CodeBuddy calls every tool "other"; the file still counts', async () => {
    const write = { title: 'Write', kind: 'other', rawInput: { file_path: `${ROOT}/secrets/k` } };
    expect(await outcome('allow', [rule('deny', 'Edit(secrets/**)')], write)).toBe('rule_deny');
  });
});

describe('an allowed tool stays allowed', () => {
  test("Usagii's own tools run without a card, except under Ask every time", async () => {
    const call = { title: OWN, kind: 'other', rawInput: { limit: 3 } };
    expect(await outcome('risky', [], call)).toBe('policy_allow');
    expect(await outcome('allow', [], call)).toBe('policy_allow');
    expect(await outcome('always', [], call)).toBe('card');
  });

  test('an allow rule covers a tool that takes a file or a command as an argument', async () => {
    const allow = rule('allow', 'mcp__files__save');
    const file = { title: 'mcp__files__save', kind: 'edit', rawInput: { path: 'src/a.ts' } };
    expect(await outcome('ask', [allow], file)).toBe('rule_allow');
    const shell = { title: 'mcp__box__run', kind: 'other', rawInput: { command: 'ls' } };
    expect(await outcome('ask', [rule('allow', 'mcp__box__run')], shell)).toBe('rule_allow');
  });
});
