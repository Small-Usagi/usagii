import { describe, expect, test } from 'bun:test';
import { ApprovalPolicyEngine } from '../src/acp/approvals';
import {
  type ApprovalCommandHost,
  handleSetThreadPermission,
} from '../src/turns/approval-commands';

const req = (id: string, toolName: string, argument: string, forceAsk = false) => ({
  requestId: id,
  threadId: '11111111-1111-4111-8111-111111111111',
  turnId: 'turn-1',
  sessionId: 'sess-1',
  toolCallId: `tc-${id}`,
  toolKey: `execute:${id}`,
  title: argument,
  toolKind: 'execute',
  forceAsk,
  permissionCall: { toolName, argument, worktreeRoot: 'C:\\work\\repo' },
});

describe('ApprovalPolicyEngine.setDefaultMode and handleSetThreadPermission', () => {
  test('switching ask -> full auto-allows ordinary pending calls and subsequent calls', async () => {
    const engine = new ApprovalPolicyEngine({ defaultMode: 'ask' });
    const pending = engine.requestApproval(req('1', 'Bash', 'git push'));
    expect(engine.listPending()).toHaveLength(1);

    const change = engine.setDefaultMode('allow');
    expect(change).toEqual({ applied: true, settled: 1 });
    expect(await pending).toMatchObject({ decision: 'allow_once', reason: 'policy_allow' });

    const next = await engine.requestApproval(req('2', 'Bash', 'git push'));
    expect(next).toMatchObject({ decision: 'allow_once', reason: 'policy_allow' });
  });

  test('switching ask -> risky auto-allows harmless git calls while keeping risky ones pending', async () => {
    const engine = new ApprovalPolicyEngine({ defaultMode: 'ask' });
    const safe = engine.requestApproval(req('safe', 'Bash', 'git status'));
    const risky = engine.requestApproval(req('risky', 'Bash', 'git push'));

    const change = engine.setDefaultMode('risky');
    expect(change).toEqual({ applied: true, settled: 1 });
    expect(await safe).toMatchObject({ decision: 'allow_once', reason: 'policy_allow' });
    expect(engine.listPending().map((p) => p.requestId)).toEqual(['risky']);

    engine.cancelAllPending('stop');
    expect(await risky).toMatchObject({ decision: 'reject_once', reason: 'stop' });
  });

  test('switching to full never overrides ask rules or forceAsk prompts', async () => {
    const engine = new ApprovalPolicyEngine({
      defaultMode: 'ask',
      rules: [{ id: 'ask-push', scope: 'user', decision: 'ask', matcher: 'Bash(git push*)' }],
    });
    const ruleAsk = engine.requestApproval(req('rule', 'Bash', 'git push origin main'));
    const forced = engine.requestApproval(req('forced', 'Bash', 'git status', true));

    const change = engine.setDefaultMode('allow');
    expect(change).toEqual({ applied: true, settled: 0 });
    expect(
      engine
        .listPending()
        .map((p) => p.requestId)
        .sort(),
    ).toEqual(['forced', 'rule']);

    engine.cancelAllPending('stop');
    await Promise.all([ruleAsk, forced]);
  });

  test('never loosens a read_only (deny) engine and rejects mutating prompts when tightened to deny', async () => {
    const ro = new ApprovalPolicyEngine({ defaultMode: 'deny' });
    expect(ro.setDefaultMode('allow')).toEqual({ applied: false, settled: 0 });
    expect(ro.isReadOnly).toBe(true);

    const rw = new ApprovalPolicyEngine({ defaultMode: 'ask' });
    const pending = rw.requestApproval(req('m1', 'Bash', 'git status'));
    expect(rw.setDefaultMode('deny')).toEqual({ applied: true, settled: 1 });
    expect(await pending).toMatchObject({ decision: 'reject_once', reason: 'policy_deny' });
  });

  test('handleSetThreadPermission updates only the active turn, echoes effective mode, and syncs bridge sessions', async () => {
    const active = new ApprovalPolicyEngine({ defaultMode: 'ask' });
    const ro = new ApprovalPolicyEngine({ defaultMode: 'deny' });
    const dispatch = new ApprovalPolicyEngine({ defaultMode: 'ask' });
    const matchingBridge = {
      threadId: 'active',
      approvals: active,
      permission: 'ask' as 'always' | 'ask' | 'risky' | 'full' | 'read_only' | null,
    };
    const otherBridge = {
      threadId: 'other',
      approvals: dispatch,
      permission: 'ask' as 'always' | 'ask' | 'risky' | 'full' | 'read_only' | null,
    };
    const host: ApprovalCommandHost = {
      activeApprovals: (id) => (id === 'active' ? active : id === 'ro' ? ro : undefined),
      dispatchApprovals: () => [dispatch],
      bridgeSessions: () => [matchingBridge, otherBridge],
      pendingQuestions: () => [],
      resolveApprovalMode: (p) => (p === 'full' ? 'allow' : p === 'read_only' ? 'deny' : p),
      persistThreadGrant: async () => undefined,
    };

    expect(
      handleSetThreadPermission(host, 'm1', { threadId: 'idle', permission: 'full' }),
    ).toMatchObject({
      type: 'thread.permission.result',
      payload: { permission: 'full', applied: false },
    });

    expect(
      handleSetThreadPermission(host, 'm-ro', { threadId: 'ro', permission: 'full' }),
    ).toMatchObject({
      type: 'thread.permission.result',
      payload: { permission: 'read_only', applied: false },
    });

    const dispatchPending = dispatch.requestApproval(req('d1', 'Bash', 'git status'));
    expect(
      handleSetThreadPermission(host, 'm2', { threadId: 'active', permission: 'full' }),
    ).toMatchObject({
      type: 'thread.permission.result',
      payload: { permission: 'full', applied: true },
    });
    expect(matchingBridge.permission).toBe('full');
    expect(otherBridge.permission).toBe('ask');
    expect(dispatch.listPending()).toHaveLength(1);
    dispatch.cancelAllPending('stop');
    await dispatchPending;
  });
});
