import { expect, test } from 'bun:test';
import { ToolPermissionRuleSchema } from '@usagii/shared';
import { type ApprovalMode, ApprovalPolicyEngine } from '../src/acp/approvals';
import { approveSubagentSpawn, bridgeToolAsksItself } from '../src/orchestrator/spawn-approval';

const engineWith = (defaultMode: ApprovalMode, decision?: 'allow' | 'ask' | 'deny', tool = '') =>
  new ApprovalPolicyEngine({
    defaultMode,
    rules: decision
      ? [
          ToolPermissionRuleSchema.parse({
            id: 'r',
            scope: 'user',
            decision,
            matcher: `mcp__usagii-subagents__${tool}`,
          }),
        ]
      : [],
  });

const PROFILE = { id: 'implement', name: 'Implementer' };

/** Starts one spawn and reports whether it opened a card. */
async function spawn(approvals: ApprovalPolicyEngine, writes: boolean) {
  const result = approveSubagentSpawn({ threadId: 't', turnId: 'u', approvals }, PROFILE, writes);
  const cards = approvals.listPending('t');
  for (const card of cards) approvals.resolveRequest(card.requestId, 'allow_once');
  return { cards: cards.length, decision: (await result)?.decision ?? null };
}

test("the harness's own request is skipped for tools that ask by themselves, however it is written", () => {
  const ask = engineWith('ask');
  for (const title of [
    'mcp__usagii-subagents__spawn_subagent',
    'usagii-subagents: spawn_subagent',
    'mcp__usagii-subagents__ask_user_choice',
    'mcp__usagii-subagents__request_user_form',
  ]) {
    expect(bridgeToolAsksItself(title, ask)).toBe(true);
    expect(bridgeToolAsksItself(title, engineWith('always'))).toBe(true);
  }
  for (const title of [
    'mcp__usagii-subagents__send_side_chat',
    'mcp__usagii-subagents__browser_click',
    'mcp__other__spawn_subagent',
    'mcp__usagii-subagents__spawn_subagent; rm -rf /',
  ]) {
    expect(bridgeToolAsksItself(title, ask)).toBe(false);
  }
});

test('a rule naming one of these tools still counts', () => {
  const spawnTitle = 'mcp__usagii-subagents__spawn_subagent';
  const askTitle = 'mcp__usagii-subagents__ask_user_choice';
  expect(bridgeToolAsksItself(spawnTitle, engineWith('ask', 'deny', 'spawn_subagent'))).toBe(false);
  expect(bridgeToolAsksItself(askTitle, engineWith('ask', 'deny', 'ask_user_choice'))).toBe(false);
  expect(bridgeToolAsksItself(askTitle, engineWith('ask', 'ask', 'ask_user_choice'))).toBe(false);
  // The spawn approval opens this card itself.
  expect(bridgeToolAsksItself(spawnTitle, engineWith('ask', 'ask', 'spawn_subagent'))).toBe(true);
});

test('starting a subagent asks once at most', async () => {
  expect(await spawn(engineWith('ask'), true)).toEqual({ cards: 1, decision: 'allow_once' });
  expect(await spawn(engineWith('ask'), false)).toEqual({ cards: 0, decision: null });
  expect(await spawn(engineWith('allow'), true)).toEqual({ cards: 0, decision: 'allow_once' });
  expect(await spawn(engineWith('always'), false)).toEqual({ cards: 1, decision: 'allow_once' });
  expect(await spawn(engineWith('allow', 'ask', 'spawn_subagent'), true)).toEqual({
    cards: 1,
    decision: 'allow_once',
  });
  expect(await spawn(engineWith('allow', 'deny', 'spawn_subagent'), false)).toEqual({
    cards: 0,
    decision: 'reject_once',
  });
  // Read-only chats may still start read-only roles.
  expect(await spawn(engineWith('deny'), false)).toEqual({ cards: 0, decision: null });
});
