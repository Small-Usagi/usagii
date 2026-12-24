import { describe, expect, test } from 'bun:test';
import {
  type AgentsSettings,
  agentMenu,
  agentsSettingsSchema,
  BUILTIN_AGENTS,
  newAgent,
  resolveAppSetting,
  startAgent,
} from '@usagii/shared';
import { ApprovalPolicyEngine } from '../src/acp/approvals';
import { claudeToolRules } from '../src/acp/claude-rules';
import { toolPolicyLookup } from '../src/orchestrator/agent-hook-runner';

const settings: AgentsSettings = {
  defaultId: 'momo',
  agents: [...BUILTIN_AGENTS, newAgent('momo', 'Momo'), { ...newAgent('off', 'Off'), on: false }],
};
const ids = (own?: Parameters<typeof agentMenu>[1]) =>
  agentMenu(settings, own).map((agent) => agent.id);

describe('the agent menu', () => {
  test('a project can hide or show agents, but never all of them', () => {
    expect(ids()).toEqual(['builder', 'reviewer', 'momo']);
    expect(ids({ agent: null, agents: { momo: false, off: true } })).toEqual([
      'builder',
      'reviewer',
      'off',
    ]);
    const none = { builder: false, reviewer: false, momo: false };
    expect(ids({ agent: null, agents: none })).toEqual(['builder', 'reviewer', 'momo']);
  });

  test("new sessions start with the project's agent, else the app's, else the first", () => {
    expect(startAgent(settings)).toBe('momo');
    expect(startAgent(settings, { agent: 'reviewer', agents: {} })).toBe('reviewer');
    expect(startAgent(settings, { agent: 'gone', agents: {} })).toBe('momo');
    expect(startAgent(settings, { agent: null, agents: { momo: false } })).toBe('builder');
  });

  test('two agents with one id are refused', () => {
    const twice = { defaultId: 'momo', agents: [newAgent('momo', 'A'), newAgent('momo', 'B')] };
    expect(agentsSettingsSchema.safeParse(twice).success).toBe(false);
  });
});

describe("an agent's tool rules", () => {
  const verdict = (
    policies: Parameters<typeof toolPolicyLookup>[0],
    toolName: string,
    rules: 'allow' | 'ask' | 'deny' | null = null,
  ) => {
    const policy = toolPolicyLookup(policies);
    return new ApprovalPolicyEngine({
      rules: rules
        ? [
            {
              id: 'user:0',
              scope: 'user',
              decision: rules,
              matcher: 'Bash',
            },
          ]
        : [],
      toolPolicy: (call) => policy([call.toolName]),
    }).evaluateRules({ toolName }).decision;
  };

  test('cover the names harnesses use, and whole MCP servers', () => {
    expect(verdict({ run_command: 'deny' }, 'Bash')).toBe('deny');
    expect(verdict({ run_command: 'deny' }, 'Read')).toBeNull();
    expect(verdict({ 'mcp__notes__*': 'ask' }, 'mcp__notes__add_note')).toBe('ask');
    expect(verdict({ 'mcp__notes__*': 'ask' }, 'mcp__other__add_note')).toBeNull();
  });

  test("the rule for all servers yields to a server's own one, and leaves Usagii's tools alone", () => {
    const rules = { 'mcp__*': 'deny', 'mcp__notes__*': 'allow' } as const;
    expect(verdict(rules, 'mcp__notes__add_note')).toBe('allow');
    expect(verdict(rules, 'mcp__github__create_issue')).toBe('deny');
    expect(verdict(rules, 'mcp__usagii-subagents__spawn_subagent')).toBeNull();
    expect(verdict(rules, 'Read')).toBeNull();
  });

  test('the stricter of them and the permission rules counts', () => {
    expect(verdict({ run_command: 'allow' }, 'Bash', 'ask')).toBe('ask');
    expect(verdict({ run_command: 'deny' }, 'Bash', 'allow')).toBe('deny');
    expect(verdict({ run_command: 'inherit' }, 'Bash', 'allow')).toBe('allow');
  });

  test('Claude Code gets them under its own names, other harnesses get nothing', () => {
    const rules = { run_command: 'deny', edit_file: 'ask', read_file: 'allow' } as const;
    expect(claudeToolRules('claude-code', rules)).toEqual({
      claudeCode: {
        options: {
          settings: {
            permissions: {
              deny: ['Bash', 'PowerShell'],
              ask: ['Edit', 'MultiEdit', 'NotebookEdit'],
            },
          },
        },
      },
    });
    expect(claudeToolRules('claude-code', { read_file: 'allow' })).toBeUndefined();
    expect(claudeToolRules('codex', rules)).toBeUndefined();
  });
});

test('Builder and Reviewer saved by an older version become Build and Ask; own changes stay', () => {
  const old = [
    { ...newAgent('builder', 'Builder'), color: 'sky' as const },
    {
      ...newAgent('reviewer', 'Reviewer'),
      icon: 'pr' as const,
      note: 'Mine',
      readOnly: true,
      instructions: 'Review for defects and risks.',
    },
    newAgent('agent-1', 'Reviewer'),
  ];
  const read = resolveAppSetting('agents', { value: { agents: old }, projects: {} });
  expect(read.agents.map((agent) => agent.name)).toEqual(['Build', 'Ask', 'Reviewer']);
  expect(read.agents[0]?.color).toBe('sky');
  expect(read.agents[1]).toMatchObject({ icon: 'compass', note: 'Mine', readOnly: true });
  expect(read.agents[1]?.instructions).toStartWith('Answer questions');
  const own = [{ ...newAgent('reviewer', 'Critic'), instructions: 'Be harsh.' }];
  const kept = resolveAppSetting('agents', { value: { agents: own }, projects: {} });
  expect(kept.agents[0]).toMatchObject({ name: 'Critic', instructions: 'Be harsh.' });
});
