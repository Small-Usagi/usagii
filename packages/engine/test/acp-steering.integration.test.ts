import { afterEach, describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { AcpAdapter } from '../src/acp/adapter';
import { ApprovalPolicyEngine } from '../src/acp/approvals';
import { OPENCODE_ACP_DIALECT } from '../src/acp/dialects';
import { HarnessRegistry } from '../src/acp/registry';
import { CERTIFIED } from './helpers/live-chat';
import { temps } from './helpers/snapshot-repo';

afterEach(() => temps.cleanup());

function adapterFor(mode: string): AcpAdapter {
  const registry = new HarnessRegistry();
  registry.upsertCustomHarness({
    harnessId: 'custom:mock',
    displayName: 'Mock ACP',
    command: process.execPath,
    args: ['run', resolve(import.meta.dir, 'fixtures/mock-acp-peer.ts')],
    envAllowlist: ['MOCK_ACP_MODE'],
  });
  registry.setCertification('custom:mock', CERTIFIED);
  return new AcpAdapter({
    launch: registry.resolveLaunchable('custom:mock'),
    dialect: OPENCODE_ACP_DIALECT,
    worktreeRoot: temps.make('usagii-steer-'),
    threadId: 'thread-steer',
    approvals: new ApprovalPolicyEngine({ defaultMode: 'ask' }),
    baseEnv: { ...process.env, MOCK_ACP_MODE: mode },
  });
}

describe('steering an ACP harness', () => {
  test.each(['steer', 'steer_error', 'steer_ignored'])(
    'the message reaches it in the same turn (%s)',
    async (mode) => {
      const adapter = adapterFor(mode);
      try {
        const notes = ['use bun'];
        const steered: string[] = [];
        let text = '';
        for await (const ev of adapter.start(
          { turnId: 't', prompt: 'work', seed: 1 },
          { mode: 'build' },
        )) {
          if (ev.kind === 'text') text += ev.text;
          if (ev.kind !== 'tool_call_update') continue;
          if (notes.length > 0 && adapter.steer(() => notes.shift() ?? null)) {
            steered.push(ev.toolCallId);
            // It is taken once the harness is ready for it.
            expect(notes).toHaveLength(1);
          }
        }
        // Not after the first tool: the second one was still running.
        expect(steered).toEqual(['tc-b']);
        expect(text).toStartWith('MockReply:The user sent this while you were working.');
        expect(text).toEndWith('use bun');
        const { outcome, usage } = await adapter.settle();
        expect(outcome).toBe('completed');
        expect(usage.inputTokens).toBe(mode === 'steer_error' ? 0 : 10);
        // Nothing runs any more, so the message stays with its owner.
        expect(adapter.steer(() => 'late')).toBe(false);
      } finally {
        await adapter.dispose();
      }
    },
  );

  test('a message that is gone by then lets the harness carry on', async () => {
    const adapter = adapterFor('steer');
    try {
      let text = '';
      for await (const ev of adapter.start(
        { turnId: 't', prompt: 'work', seed: 1 },
        { mode: 'build' },
      )) {
        if (ev.kind === 'text') text += ev.text;
        if (ev.kind === 'tool_call_update') adapter.steer(() => null);
      }
      expect(text).toBe('MockReply:Carry on with what you were doing.');
    } finally {
      await adapter.dispose();
    }
  });

  test('a message the harness crashed on is not taken', async () => {
    const adapter = adapterFor('steer_crash');
    let taken = 0;
    const run = async () => {
      for await (const ev of adapter.start(
        { turnId: 't', prompt: 'work', seed: 1 },
        { mode: 'build' },
      )) {
        if (ev.kind !== 'tool_call_update') continue;
        adapter.steer(() => {
          taken += 1;
          return 'use bun';
        });
      }
      await adapter.settle();
    };
    try {
      await expect(run()).rejects.toThrow();
      expect(taken).toBe(0);
    } finally {
      await adapter.dispose();
    }
  });

  test('a stop after it still stops the turn', async () => {
    const adapter = adapterFor('steer');
    try {
      let text = '';
      for await (const ev of adapter.start(
        { turnId: 't', prompt: 'work', seed: 1 },
        { mode: 'build' },
      )) {
        if (ev.kind === 'text') text += ev.text;
        if (ev.kind === 'tool_call_update' && adapter.steer(() => 'use bun')) {
          void adapter.requestStop();
        }
      }
      expect(text).toBe('');
      expect((await adapter.settle()).outcome).toBe('stopped');
    } finally {
      await adapter.dispose();
    }
  });

  test('a reply that is all thinking is asked for again, tools before the message or not', async () => {
    const adapter = adapterFor('steer_thinks');
    try {
      let text = '';
      for await (const ev of adapter.start(
        { turnId: 't', prompt: 'work', seed: 1 },
        { mode: 'build' },
      )) {
        if (ev.kind === 'text') text += ev.text;
        if (ev.kind === 'tool_call_update') adapter.steer(() => 'use bun');
      }
      expect(text).toStartWith('MockReply:Your last reply used the entire output budget');
      expect((await adapter.settle()).outcome).toBe('completed');
    } finally {
      await adapter.dispose();
    }
  });
});
