import { afterEach, describe, expect, test } from 'bun:test';
import { ThreadRecall } from '../src/context/thread-recall';
import {
  createMcpSpawnBridgeHandler,
  SUBAGENT_BRIDGE_TOKEN_ENV,
  SUBAGENT_BRIDGE_TOOLS_ENV,
} from '../src/orchestrator/mcp-spawn-bridge';
import { bridgeToolAsksItself } from '../src/orchestrator/spawn-approval';
import { type AgentTurn, liveChat } from './helpers/live-chat';
import { temps } from './helpers/snapshot-repo';

const TOOL = 'recall_thread_history';
type Live = Awaited<ReturnType<typeof liveChat>>;
const open: Live[] = [];
afterEach(() => {
  while (open.length > 0) open.pop()?.close();
  temps.cleanup();
});

const bridgeEnv = (turn: AgentTurn | undefined): Record<string, string> =>
  Object.assign({}, ...(turn?.mcpServers ?? []).map((server) => server.env ?? {}));
const offered = (turn: AgentTurn | undefined): boolean =>
  (bridgeEnv(turn)[SUBAGENT_BRIDGE_TOOLS_ENV] ?? '').split(',').includes(TOOL);

/** A chat whose agent can look things up with `lookUp` while its turn runs. */
async function chat() {
  const live = await liveChat({
    root: temps.make('usagii-recall-'),
    subagentBridgePipeName: 'test-pipe',
  });
  open.push(live);
  const lookUp = (args: Record<string, unknown>, turn = live.agentTurns.at(-1)) =>
    live.ask(
      'context.recall.call',
      { token: bridgeEnv(turn)[SUBAGENT_BRIDGE_TOKEN_ENV] ?? '', tool: TOOL, arguments: args },
      'context.recall.result',
    );
  /** Sends a message; the agent makes these lookups in its turn. */
  const sendWith = async (prompt: string, args: readonly object[], harnessId?: string) => {
    const found: { ok: boolean; text: string }[] = [];
    live.onTurn(async () => {
      for (const a of args) found.push(await lookUp({ ...a }));
      return [];
    });
    await live.send(prompt, harnessId);
    return found;
  };
  return { live, lookUp, sendWith, items: live.chat.contextItems, threadId: live.threadId };
}

describe('the chat lookup', () => {
  test('is offered once a session starts without all of the chat, and then stays', async () => {
    const { live, sendWith, items, threadId } = await chat();
    const early = await sendWith('the password hint is walrus', [{ query: 'walrus' }]);
    expect(early).toEqual([{ ok: false, text: `${TOOL} is not available for this turn.` }]);
    await live.send('and again');
    expect(live.agentTurns.map(offered)).toEqual([false, false]);

    await items.reseed(threadId);
    const [found, nothing, wrong] = await sendWith('go on', [
      { query: 'walrus' },
      { query: 'penguin' },
      { query: 3 },
    ]);
    expect(found?.text).toContain('the password hint is walrus');
    expect(nothing).toEqual({ ok: true, text: 'Nothing found.' });
    expect(wrong?.ok).toBe(false);
    await live.send('once more');
    expect(live.agentTurns.map(offered)).toEqual([false, false, true, true]);
  });

  test('is offered after the chat moved to another folder, not after setting the same one', async () => {
    const { live, sendWith, threadId } = await chat();
    const move = (rootPath: string) =>
      live.ask('thread.worktree.set', { threadId, rootPath }, 'thread.worktree.result');
    // The engine takes Windows folders only; elsewhere the name is enough.
    const make = (name: string) =>
      process.platform === 'win32' ? temps.make(`usagii-recall-${name}-`) : `C:\\recall\\${name}`;
    const folder = make('a');
    await move(folder);
    await live.send('the password hint is walrus');
    await move(folder);
    await live.send('and again');
    await move(make('b'));
    const [found] = await sendWith('go on', [{ query: 'walrus' }]);
    expect(live.agentTurns.map(offered)).toEqual([false, false, true]);
    expect(live.agentTurns.map((turn) => turn.resumeSessionId)).toEqual([
      undefined,
      'session-1',
      undefined,
    ]);
    expect(found?.text).toContain('the password hint is walrus');
  });

  test('another agent finds what the first one was told, with secrets masked', async () => {
    const { live, sendWith } = await chat();
    const key = `sk-ant-api03-${'a1B2c3D4'.repeat(12)}`;
    await live.send(`walrus key ${key}`);
    const [found] = await sendWith('take over', [{ query: 'walrus' }], 'gemini-cli');
    expect(offered(live.agentTurns.at(-1))).toBe(true);
    expect(found?.text).toContain('walrus key');
    expect(found?.text).not.toContain(key);
  });

  test('finds a pruned item by the number in its stub, unless the user blocked that', async () => {
    const { live, sendWith, items, threadId } = await chat();
    await live.send('walrus facts');
    const reply = (await items.list(threadId)).items.find((i) => i.kind === 'reply');
    if (!reply) throw new Error('no reply item');
    const prune = (recallPolicy: 'allow_recall' | 'block_recall') =>
      items.exclude({
        threadId,
        eventId: reply.eventId,
        partKey: '',
        recallPolicy,
        forceUnpin: false,
        confirmRootGoal: false,
        applyNow: true,
      });
    await prune('allow_recall');
    await items.reseed(threadId);
    await live.send('go on');
    const eventId = Number(/event_id=(\d+)/.exec(live.agentTurns.at(-1)?.handoffPrefix ?? '')?.[1]);
    expect((await sendWith('look', [{ eventId }]))[0]?.text).toContain('reply to walrus facts');
    await prune('block_recall');
    const blocked = await sendWith('look again', [{ eventId }, { query: 'walrus' }]);
    expect(blocked[0]).toEqual({ ok: true, text: 'Nothing found.' });
    expect(blocked[1]?.text).not.toContain('reply to walrus facts');
  });

  test('a call counts only during its own turn', async () => {
    const { live, lookUp, items, threadId } = await chat();
    await live.send('walrus');
    await items.reseed(threadId);
    await live.send('go on');
    expect(offered(live.agentTurns.at(-1))).toBe(true);
    expect((await lookUp({ query: 'walrus' })).ok).toBe(false);
  });

  test('the bridge lists it in few words, and the harness asks no question about it', async () => {
    const calls: unknown[] = [];
    const handler = createMcpSpawnBridgeHandler(
      async () => ({ ok: true, status: 'completed', summary: '' }),
      {
        tools: [TOOL],
        textToolTransport: async (request) => {
          calls.push(request);
          return { ok: true, text: 'found' };
        },
      },
    );
    const ask = async (method: string, params?: object) =>
      JSON.parse((await handler(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }))) ?? '')
        .result;
    const { tools } = await ask('tools/list');
    expect(tools).toMatchObject([{ name: TOOL, inputSchema: { type: 'object' } }]);
    // About four characters are one token.
    expect(JSON.stringify(tools).length / 4).toBeLessThan(110);
    const call = { name: TOOL, arguments: { query: 'walrus' } };
    expect(await ask('tools/call', call)).toMatchObject({
      isError: false,
      content: [{ text: 'found' }],
    });
    expect(calls).toEqual([{ tool: TOOL, arguments: { query: 'walrus' } }]);
    const allow = { evaluateRules: () => ({ decision: 'allow', rule: null }) } as never;
    expect(bridgeToolAsksItself(`mcp__usagii-subagents__${TOOL}`, allow)).toBe(true);
  });

  test('search_artifact is exposed and dispatched through the same recall bridge', async () => {
    const calls: unknown[] = [];
    const handler = createMcpSpawnBridgeHandler(
      async () => ({ ok: true, status: 'completed', summary: '' }),
      {
        tools: ['search_artifact'],
        textToolTransport: async (request) => {
          calls.push(request);
          return { ok: true, text: 'line 42: matched snippet' };
        },
      },
    );
    const ask = async (method: string, params?: object) =>
      JSON.parse((await handler(JSON.stringify({ jsonrpc: '2.0', id: 2, method, params }))) ?? '')
        .result;
    const { tools } = await ask('tools/list');
    expect(tools).toMatchObject([{ name: 'search_artifact', inputSchema: { type: 'object' } }]);
    const call = {
      name: 'search_artifact',
      arguments: { artifactId: 'art-1', query: 'deadlock' },
    };
    expect(await ask('tools/call', call)).toMatchObject({
      isError: false,
      content: [{ text: 'line 42: matched snippet' }],
    });
    expect(calls).toEqual([
      { tool: 'search_artifact', arguments: { artifactId: 'art-1', query: 'deadlock' } },
    ]);
    const allow = { evaluateRules: () => ({ decision: 'allow', rule: null }) } as never;
    expect(bridgeToolAsksItself('mcp__usagii-subagents__search_artifact', allow)).toBe(true);
  });

  test('routes shell_art_* to shellArtifacts (thread-scoped) and expands outputRef blobs in recall', async () => {
    const digest = 'a'.repeat(64);
    const secret = `sk-ant-api03-${'z9Y8x7W6'.repeat(12)}`;
    const recall = new ThreadRecall(
      {
        contextOp: async () => ({
          content: `tool summary\n[outputRef digest=${digest} bytes=4096]`,
          truncated: false,
          matches: [],
        }),
      } as never,
      { isRegistered: () => true, markCrossHarnessSwitch: () => undefined },
      {
        shellArtifacts: {
          search: ({ threadId, artifactId, query }) =>
            threadId === 't1' && artifactId === 'shell_art_1'
              ? { ok: true, content: `hit for ${query} (${secret})` }
              : null,
        },
        readTextBlob: (d) => (d === digest ? `expanded log body ${secret}` : null),
      },
    );

    const sameThread = await recall.call(
      't1',
      { artifactId: 'shell_art_1', query: 'needle' },
      'search_artifact',
    );
    expect(sameThread.ok).toBe(true);
    expect(sameThread.text).toContain('hit for needle');
    expect(sameThread.text).not.toContain(secret);

    const crossThread = await recall.call(
      't2',
      { artifactId: 'shell_art_1', query: 'needle' },
      'search_artifact',
    );
    expect(crossThread).toEqual({ ok: false, text: 'Artifact not found.' });

    const expanded = await recall.call('t1', { query: 'summary' }, 'recall_thread_history');
    expect(expanded.ok).toBe(true);
    expect(expanded.text).toContain('expanded log body');
    expect(expanded.text).not.toContain('[outputRef digest=');
    expect(expanded.text).not.toContain(secret);
  });
});
