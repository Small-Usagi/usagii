import { describe, expect, test } from 'bun:test';
import { type AgentSessionSlot, AgentSessions } from '../src/turns/agent-sessions';

const slot = (threadId: string, harnessId = 'opencode'): AgentSessionSlot => ({
  threadId,
  harnessId,
  root: 'C:\\work',
  providerId: null,
  checkpointId: null,
});
const agent = (harnessId = 'opencode') => ({ route: 'acp', harnessId, providerId: null }) as const;

/** Two chats whose names start alike, each with a session in one harness; the first in two. */
function sessions(): AgentSessions {
  const all = new AgentSessions();
  for (const [threadId, harnessId, id] of [
    ['t1', 'gemini-cli', 'old'],
    ['t1', 'opencode', 'now'],
    ['t10', 'opencode', 'other'],
  ] as const) {
    all.remember(slot(threadId, harnessId), id);
    all.rememberHarness(threadId, agent(harnessId), id);
  }
  return all;
}

describe('AgentSessions', () => {
  test('another harness, folder, provider or summary needs another session', () => {
    const all = sessions();
    expect(all.resumable(slot('t1'))).toBe('now');
    expect(all.resumable({ ...slot('t1'), root: 'C:\\else' })).toBeUndefined();
    expect(all.resumable({ ...slot('t1'), providerId: 'p' })).toBeUndefined();
    expect(all.resumable({ ...slot('t1'), checkpointId: 'c' })).toBeUndefined();
  });

  test('after a prune no session of that chat is picked up again, and only of that chat', () => {
    const all = sessions();
    all.markOutOfDate('t1');
    expect([all.isLive('t1'), all.isOutOfDate('t1')]).toEqual([true, true]);
    expect(all.isResumable('t1', agent('gemini-cli'), 'old')).toBe(false);
    expect(all.isOutOfDate('t10')).toBe(false);
    expect(all.isResumable('t10', agent(), 'other')).toBe(true);
    all.remember(slot('t1', 'claude-code'), 'fresh-other');
    expect(all.isResumable('t1', agent('opencode'), 'now')).toBe(false);
    expect(all.isResumable('t1', agent('gemini-cli'), 'old')).toBe(false);
  });

  test('a restart forgets the sessions and asks for a replay until one was sent', () => {
    const all = sessions();
    all.markOutOfDate('t1');
    all.restart('t1');
    expect([all.resumable(slot('t1')), all.isLive('t1'), all.isOutOfDate('t1')]).toEqual([
      undefined,
      false,
      false,
    ]);
    expect([all.needsReplay('t1'), all.needsReplay('t10')]).toEqual([true, false]);
    all.replayed('t1');
    all.remember(slot('t1'), 'fresh');
    expect([all.needsReplay('t1'), all.isOutOfDate('t1')]).toEqual([false, false]);
  });

  test('changing instructionsKey prevents resuming a stale session and flags mismatch', () => {
    const all = new AgentSessions();
    const s1: AgentSessionSlot = { ...slot('t1'), instructionsKey: 'k1' };
    all.remember(s1, 's-1');
    all.rememberHarness('t1', agent(), 's-1', 'k1');
    expect(all.resumable(s1)).toBe('s-1');
    expect(all.resumable({ ...s1, instructionsKey: 'k2' })).toBeUndefined();
    expect(all.hasInstructionsMismatch('t1', 'k1')).toBe(false);
    expect(all.hasInstructionsMismatch('t1', 'k2')).toBe(true);
    expect(all.isResumable('t1', agent(), 's-1', 'k1')).toBe(true);
    expect(all.isResumable('t1', agent(), 's-1', 'k2')).toBe(false);
  });
});
