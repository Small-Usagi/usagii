import { afterEach, describe, expect, test } from 'bun:test';
import type { HandoffSourceRow } from '../src/acp/handoff';
import { AstWorkingSetLedger } from '../src/context/ast-ledger';
import { EARLIER_MESSAGES_MAX_TOKENS } from '../src/context/earlier-messages';
import { applyExclusions } from '../src/context/exclusions';
import { HandoffCompiler } from '../src/context/handoff-compiler';
import { TokenCounter } from '../src/context/tokenizer';
import { SUBAGENT_BRIDGE_TOKEN_ENV } from '../src/orchestrator/mcp-spawn-bridge';
import { liveChat } from './helpers/live-chat';
import { temps } from './helpers/snapshot-repo';

const counter = new TokenCounter();
const HEADING = '### Earlier Messages';

const open: Awaited<ReturnType<typeof liveChat>>[] = [];
afterEach(() => {
  while (open.length > 0) open.pop()?.close();
  temps.cleanup();
});

/** Each turn: event 2n-1 is the message, event 2n the reply. */
const chat = (turns: number, prompt = (n: number) => `Question number ${n}`): HandoffSourceRow[] =>
  Array.from({ length: turns }, (_, i) => i + 1).flatMap((n) => [
    {
      seq: String(n * 2 - 1),
      turnId: `turn-${n}`,
      presetId: 'builder',
      kind: 'turn.started',
      payloadJson: JSON.stringify({ prompt: prompt(n) }),
    },
    {
      seq: String(n * 2),
      turnId: `turn-${n}`,
      presetId: 'builder',
      kind: 'text.range',
      payloadJson: JSON.stringify({ text: `Answer number ${n}` }),
    },
  ]);

async function handoff(
  rows: readonly HandoffSourceRow[],
  options: { mode?: 'lean' | 'full'; budgetTokens?: number } = {},
) {
  const compiler = new HandoffCompiler({
    astLedger: new AstWorkingSetLedger({ tokenCounter: counter }),
    tokenCounter: counter,
  });
  const compiled = await compiler.compile({
    packetId: 'pkt',
    threadId: 't-earlier',
    rows,
    source: { route: 'acp', harnessId: 'codex' },
    target: { route: 'acp', harnessId: 'claude-code' },
    ...options,
  });
  const text = compiled.packet?.renderedReplay ?? '';
  const at = text.indexOf(HEADING);
  const list = at < 0 ? '' : (text.slice(at).split(/\n\n|\n<\//)[0] ?? '');
  return { text, list, tokens: counter.countTokens(text) };
}

describe('the list of earlier messages in a handoff', () => {
  test('a Summary names the messages it leaves out, with the numbers to look them up', async () => {
    const { list } = await handoff(chat(8));
    expect(list).toContain('- event_id=1 (reply: event_id=2): Question number 1');
    expect(list).toContain('- event_id=7 (reply: event_id=8): Question number 4');
    // The last four turns are in the Summary itself.
    expect(list).not.toContain('Question number 5');
    expect(list).toContain('recall_thread_history');
  });

  test('nothing is listed when nothing was left out', async () => {
    expect((await handoff(chat(3))).text).not.toContain(HEADING);
    expect((await handoff(chat(3), { mode: 'full' })).text).not.toContain(HEADING);
  });

  test('a long chat lists its first message and the newest ones, and counts the rest', async () => {
    const { list } = await handoff(chat(200));
    expect(counter.countTokens(list)).toBeLessThanOrEqual(EARLIER_MESSAGES_MAX_TOKENS);
    expect(list).toContain('Question number 1\n');
    expect(list).toContain('Question number 196');
    const listed = list.split('\n').filter((line) => line.startsWith('- event_id=')).length;
    expect(list).toContain(`- and ${196 - listed} more`);
  });

  test('Full history lists what did not fit', async () => {
    const rows = chat(40, (n) => `Question number ${n} ${'and some more words '.repeat(20)}`);
    const { list } = await handoff(rows, { mode: 'full', budgetTokens: 1_500 });
    expect(list).toContain('- event_id=');
    expect(counter.countTokens(list)).toBeLessThanOrEqual(EARLIER_MESSAGES_MAX_TOKENS);
  });

  test('a small budget still holds', async () => {
    for (const budgetTokens of [300, 600, 1_200]) {
      expect((await handoff(chat(60), { budgetTokens })).tokens).toBeLessThanOrEqual(budgetTokens);
    }
  });

  test('the list never pushes a Summary for Claude over its budget', async () => {
    // Claude's estimate rises for the whole text once enough of it is symbols, as in this list.
    const rows = chat(60, (n) =>
      n > 56 ? `Words only ${'and more '.repeat(n)}` : '{[(:;=)]}'.repeat(12),
    );
    let listed = 0;
    for (let budgetTokens = 400; budgetTokens <= 1_400; budgetTokens += 20) {
      const { text, list } = await handoff(rows, { budgetTokens });
      if (list) listed += 1;
      expect([budgetTokens, counter.countTokens(text, 'anthropic') <= budgetTokens]).toEqual([
        budgetTokens,
        true,
      ]);
    }
    expect(listed).toBeGreaterThan(0);
  });

  test('a removed message is not listed, and a reply kept from lookups has no number', async () => {
    const rows = chat(8).map((row) => ({ ...row, eventId: `ev-${row.seq}` }));
    // The reply of turn 2 comes in two pieces.
    rows.splice(4, 0, { ...rows[3], seq: '4', eventId: 'ev-4b' } as (typeof rows)[number]);
    const removed = (eventId: string, recallPolicy: 'allow_recall' | 'block_recall') => ({
      id: eventId,
      threadId: 't-earlier',
      eventId,
      partKey: '',
      state: 'active' as const,
      recallPolicy,
      unpinned: false,
      tokenSavedEst: 20,
      reason: null,
      createdAt: 0,
    });
    const { list } = await handoff(
      applyExclusions(rows, [
        removed('ev-1', 'allow_recall'),
        removed('ev-4', 'block_recall'),
        removed('ev-6', 'allow_recall'),
      ]),
    );
    expect(list).not.toContain('event_id=1 ');
    expect(list).not.toContain('Pruned');
    // Someone can write about it, though.
    const written = await handoff(chat(8, (n) => `[Pruned by user request ${n}]`));
    expect(written.list).toContain('- event_id=1 (reply: event_id=2): [Pruned by user request 1]');
    expect(list).toContain('- event_id=3: Question number 2');
    expect(list).toContain('- event_id=5 (reply: event_id=6): Question number 3');
  });

  test('secrets are masked', async () => {
    const key = `sk-ant-api03-${'a1B2c3D4'.repeat(6)}`;
    const { list } = await handoff(chat(8, (n) => `Question ${n} with ${key}`));
    expect(list).toContain('Question 1 with');
    expect(list).not.toContain('a1B2c3D4');
  });

  test('the numbers work in the lookup tool of the next harness', async () => {
    const live = await liveChat({
      root: temps.make('usagii-earlier-'),
      subagentBridgePipeName: 'test-pipe',
    });
    open.push(live);
    for (let n = 1; n <= 7; n += 1) await live.send(`Question number ${n}`);
    const found: string[] = [];
    live.onTurn(async () => {
      const turn = live.agentTurns.at(-1);
      const env: Record<string, string> = Object.assign(
        {},
        ...(turn?.mcpServers ?? []).map((server) => server.env ?? {}),
      );
      const listed = /event_id=(\d+) \(reply: event_id=(\d+)\): Question number 2/.exec(
        JSON.stringify(turn),
      );
      for (const id of listed?.slice(1) ?? []) {
        const call = {
          token: env[SUBAGENT_BRIDGE_TOKEN_ENV] ?? '',
          tool: 'recall_thread_history',
          arguments: { eventId: Number(id) },
        } as const;
        found.push((await live.ask('context.recall.call', call, 'context.recall.result')).text);
      }
      return [];
    });
    await live.send('take over', 'gemini-cli');
    expect(found).toHaveLength(2);
    expect(found[0]).toEndWith('Question number 2');
    expect(found[1]).toEndWith('reply to Question number 2');
  });
});
