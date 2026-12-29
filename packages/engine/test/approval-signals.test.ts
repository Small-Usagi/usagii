import { expect, test } from 'bun:test';
import { requestApprovalWithSignals } from '../src/acp/approval-signals';
import { ApprovalPolicyEngine } from '../src/acp/approvals';

function ask() {
  const approvals = new ApprovalPolicyEngine({ defaultMode: 'allow' });
  const cancel = new AbortController();
  const yes = new AbortController();
  const shown: string[] = [];
  const start = () =>
    requestApprovalWithSignals(
      approvals,
      {
        requestId: 'apr-1',
        threadId: 'a',
        turnId: 't',
        sessionId: 'mcp',
        toolCallId: 'apr-1',
        toolKey: 'mcp__usagii-computer__go-on',
        title: 'Go on in Notepad',
        toolKind: 'other',
        forceAsk: true,
      },
      { cancel: cancel.signal, yes: yes.signal },
      ({ requestId }) => shown.push(requestId),
    );
  return { approvals, cancel, yes, shown, start };
}

test('a yes from outside the chat answers the open question, for this time only', async () => {
  const { approvals, yes, shown, start } = ask();
  const answer = start();
  expect(shown).toEqual(['apr-1']);
  yes.abort();
  expect(await answer).toMatchObject({ decision: 'allow_once', reason: 'user_decision' });
  expect(approvals.hasThreadGrant('mcp__usagii-computer__go-on')).toBe(false);
  expect(approvals.listPending('a')).toEqual([]);
});

test('a yes that came before the card still counts, and one after a stop does not', async () => {
  const early = ask();
  early.yes.abort();
  expect(await early.start()).toMatchObject({ decision: 'allow_once' });

  const late = ask();
  const answer = late.start();
  late.cancel.abort();
  late.yes.abort();
  expect(await answer).toMatchObject({ decision: 'reject_once', reason: 'stop' });
});
