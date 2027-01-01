import { afterEach, expect, setSystemTime, test } from 'bun:test';
import { normalizeSessionUpdate } from '../src/acp/normalize';
import { AcpAgentError } from '../src/acp/transport/errors';
import { BackgroundSubagents } from '../src/adapters/acp/background-subagents';

const ROOT = 'ses_main';
const CHILD = 'ses_child';
const main = (update: Record<string, unknown>) => ({ sessionId: ROOT, update });
const launch = main({
  sessionUpdate: 'tool_call_update',
  toolCallId: 'call_1',
  status: 'completed',
  content: [{ type: 'content', content: { type: 'text', text: 'working in the background' } }],
  rawOutput: { metadata: { sessionID: CHILD, status: 'running' } },
});

function setup() {
  const agents = new BackgroundSubagents();
  const status = (value: string, extra: Record<string, unknown> = {}) =>
    agents.read('opencode/session/child_update', {
      rootSessionId: ROOT,
      childSessionId: CHILD,
      type: 'status',
      status: value,
      ...extra,
    });
  const child = (update: Record<string, unknown>) =>
    agents.read('opencode/session/child_update', {
      rootSessionId: ROOT,
      childSessionId: CHILD,
      type: 'update',
      update,
    });
  const say = (messageId: string, text: string) =>
    child({ sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text } });
  return { agents, status, child, say };
}

/** A peer that is busy until `free` is called, as OpenCode answers a steer without a prompt. */
function fakePeer() {
  let busy = true;
  const asked: string[] = [];
  return {
    asked,
    free: () => {
      busy = false;
    },
    peer: {
      terminalError: undefined as Error | undefined,
      async request(method: string): Promise<unknown> {
        asked.push(method);
        if (busy) throw new AcpAgentError(-32602, 'image content has no data or uri');
        return { outcome: 'promptRequired', reason: 'noRunningTurn' };
      },
    },
  };
}
afterEach(() => {
  setSystemTime();
});
const later = (ms: number) => setSystemTime(new Date(Date.now() + ms));
const MINUTE = 60_000;
const turn = { stopped: () => false, asking: () => false };
const after = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('the call that started a subagent runs until the subagent ends, and then holds its report', () => {
  const { agents, status, child, say } = setup();
  expect(status('created')).toEqual([]);
  expect(agents.read('session/update', launch)).toEqual([
    main({ sessionUpdate: 'tool_call_update', toolCallId: 'call_1', status: 'in_progress' }),
  ]);
  // For a steer, the call is over: the main agent goes on.
  const ev = {
    kind: 'tool_call_update',
    sessionId: ROOT,
    toolCallId: 'call_1',
    ordinal: 0,
    status: 'in_progress',
  } as const;
  expect(agents.asSent(ev)).toMatchObject({ status: 'completed' });

  const call = {
    sessionUpdate: 'tool_call',
    toolCallId: `${CHILD}:c`,
    title: 'Find it: shell',
    status: 'pending',
  };
  expect(child(call)).toEqual([main(call)]);
  // What it writes stays out of the main agent's text. Only its last message is the report.
  expect(say('m1', 'Looking.')).toEqual([]);
  expect(say('m2', 'Found ')).toEqual([]);
  expect(say('m2', 'it.')).toEqual([]);
  expect(status('completed')).toEqual([
    main({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_1',
      status: 'completed',
      rawOutput: { output: 'Found it.' },
    }),
  ]);
});

test('the call gets the agent and model of its subagent, asked for once', async () => {
  const { agents, status, child } = setup();
  const asked: unknown[] = [];
  const peer = {
    terminalError: undefined,
    async request(method: string, params: unknown): Promise<unknown> {
      asked.push([method, params]);
      return {
        configOptions: [
          { id: 'model', currentValue: 'zen/deepseek-flash' },
          { id: 'mode', currentValue: 'explore' },
        ],
      };
    },
  };
  agents.attach(peer, 'C:/repo');
  status('created');
  agents.read('session/update', launch);
  await after(0);
  const call = { sessionUpdate: 'tool_call', toolCallId: `${CHILD}:c`, title: 'Find it: grep' };
  const about = { agent: 'explore', model: 'zen/deepseek-flash' };
  expect(child(call)).toEqual([
    main({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_1',
      status: 'in_progress',
      rawInput: about,
    }),
    main(call),
  ]);
  expect(child(call)).toEqual([main(call)]);
  expect(asked).toEqual([['session/resume', { sessionId: CHILD, cwd: 'C:/repo', mcpServers: [] }]]);
  // The question makes OpenCode list the subagent's commands, which are not the main agent's.
  const commands = { sessionId: CHILD, update: { sessionUpdate: 'available_commands_update' } };
  expect(agents.read('session/update', commands)).toEqual([]);
  expect(status('completed')).toMatchObject([{ update: { rawInput: about } }]);
});

test('a subagent that ended before its agent was known gets it with the next update', async () => {
  const { agents, status } = setup();
  let answer: (value: unknown) => void = () => undefined;
  const request = () =>
    new Promise<unknown>((resolve) => {
      answer = resolve;
    });
  agents.attach({ terminalError: undefined, request }, 'C:/repo');
  status('created');
  agents.read('session/update', launch);
  expect(status('completed')).toHaveLength(1);
  answer({ configOptions: [{ id: 'mode', currentValue: 'explore' }] });
  await after(0);
  const thought = main({ sessionUpdate: 'agent_thought_chunk' });
  expect(agents.read('session/update', thought)).toEqual([
    main({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_1',
      status: 'completed',
      rawInput: { agent: 'explore', model: '' },
    }),
    thought,
  ]);
  expect(agents.read('session/update', thought)).toEqual([thought]);
});

test('a subagent that failed or was cut off marks its call as failed', () => {
  const { agents, status } = setup();
  status('created');
  agents.read('session/update', launch);
  expect(status('failed', { error: { message: 'No credits' } })).toEqual([
    main({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_1',
      status: 'failed',
      rawOutput: { output: 'No credits' },
    }),
  ]);
});

test('an agent without child updates is left alone, and its turn ends at once', async () => {
  const { agents } = setup();
  expect(agents.read('session/update', launch)).toEqual([launch]);
  expect(agents.read('some/other', {})).toEqual([]);
  const { peer, asked } = fakePeer();
  await agents.settle(peer, ROOT, turn);
  expect(asked).toEqual([]);
});

test('the turn waits for the subagent and for what the main agent makes of it', async () => {
  const { agents, status } = setup();
  const { peer, asked, free } = fakePeer();
  status('created');
  let ended = false;
  const settled = agents.settle(peer, ROOT, turn).then(() => {
    ended = true;
  });
  await after(600);
  // While the subagent runs there is nothing to ask.
  expect(asked).toEqual([]);
  status('completed');
  await after(2_200);
  expect(asked.length).toBeGreaterThan(0);
  expect(ended).toBe(false);
  free();
  await settled;
  expect(ended).toBe(true);
}, 10_000);

test('a result the main agent already used in its prompt needs no waiting', async () => {
  const { agents, status } = setup();
  const { peer, asked } = fakePeer();
  status('created');
  status('completed');
  agents.read('session/update', main({ sessionUpdate: 'agent_message_chunk' }));
  await agents.settle(peer, ROOT, turn);
  expect(asked).toEqual([]);
});

test('a stop ends the wait, and a lost connection fails the turn', async () => {
  const { agents, status } = setup();
  const { peer } = fakePeer();
  status('created');
  let stopped = false;
  const settled = agents.settle(peer, ROOT, { stopped: () => stopped, asking: () => false });
  stopped = true;
  await settled;
  peer.terminalError = new Error('closed');
  await expect(agents.settle(peer, ROOT, turn)).rejects.toThrow('closed');
});

test('what the main agent writes after a result starts a new paragraph', () => {
  const { agents, status } = setup();
  const write = (messageId: string, text: string) => {
    const update = { sessionUpdate: 'agent_message_chunk', messageId, content: { text } };
    const [read] = agents.read('session/update', main(update)) as ReturnType<typeof main>[];
    return (read?.update.content as { text: string } | undefined)?.text;
  };
  expect(write('m1', 'I will wait')).toBe('I will wait');
  status('created');
  status('completed');
  // Still the same message: the result came while it was being written.
  expect(write('m1', ' for it.')).toBe(' for it.');
  expect(write('m2', 'Done')).toBe('\n\nDone');
  expect(write('m2', '.')).toBe('.');
});

test('a connection lost while asking fails the turn, also after a long silence', async () => {
  const { agents, status } = setup();
  status('created');
  status('completed');
  later(21_000);
  const peer = {
    terminalError: undefined as Error | undefined,
    async request(): Promise<unknown> {
      peer.terminalError = new Error('closed');
      throw peer.terminalError;
    },
  };
  await expect(agents.settle(peer, ROOT, turn)).rejects.toThrow('closed');
});

test('a subagent that starts while asking keeps the turn open', async () => {
  const { agents, status } = setup();
  status('created');
  status('completed');
  later(21_000);
  let stopped = false;
  let ended = false;
  const peer = {
    terminalError: undefined,
    async request(): Promise<unknown> {
      status('running');
      throw new Error('unknown method');
    },
  };
  const settled = agents
    .settle(peer, ROOT, { stopped: () => stopped, asking: () => false })
    .then(() => {
      ended = true;
    });
  await after(400);
  expect(ended).toBe(false);
  stopped = true;
  await settled;
});

test("a running tool of the main agent gets an hour, and one that is over doesn't", async () => {
  const { agents, status } = setup();
  const { peer } = fakePeer();
  const tool = (sessionUpdate: string, state: string) =>
    agents.read(
      'session/update',
      main({ sessionUpdate, toolCallId: 'build', title: 'shell', status: state }),
    );
  status('created');
  tool('tool_call', 'pending');
  later(11 * MINUTE);
  let stopped = false;
  const settled = agents.settle(peer, ROOT, { stopped: () => stopped, asking: () => false });
  await after(400);
  stopped = true;
  await settled;
  tool('tool_call_update', 'completed');
  later(11 * MINUTE);
  await expect(agents.settle(peer, ROOT, turn)).rejects.toThrow('timed out');
});

test('a main agent that hangs after the last result gets ten minutes', async () => {
  const { agents, status, child } = setup();
  const { peer } = fakePeer();
  status('created');
  // Cut off in the middle of a tool: that tool doesn't count any more.
  child({ sessionUpdate: 'tool_call', toolCallId: `${CHILD}:c`, status: 'in_progress' });
  status('interrupted');
  later(11 * MINUTE);
  let stopped = false;
  const giveUp = setTimeout(() => {
    stopped = true;
  }, 1_000);
  await expect(
    agents.settle(peer, ROOT, { stopped: () => stopped, asking: () => false }),
  ).rejects.toThrow('timed out');
  clearTimeout(giveUp);
});

test('an answer that is older than the last update is asked again', async () => {
  const { agents, status } = setup();
  status('created');
  status('completed');
  later(2_000);
  let asked = 0;
  const peer = {
    terminalError: undefined,
    async request(): Promise<unknown> {
      asked += 1;
      if (asked === 1)
        agents.read('session/update', main({ sessionUpdate: 'agent_message_chunk' }));
      later(2_000);
      return { outcome: 'promptRequired' };
    },
  };
  await agents.settle(peer, ROOT, turn);
  expect(asked).toBe(2);
});

test('a running tool keeps the turn open when the agent cannot say whether it is busy', async () => {
  const { agents, status } = setup();
  const tool = { toolCallId: 'build', title: 'shell' };
  agents.read('session/update', main({ sessionUpdate: 'tool_call', ...tool, status: 'pending' }));
  status('created');
  status('completed');
  later(21_000);
  let stopped = false;
  let ended = false;
  const peer = {
    terminalError: undefined,
    async request(): Promise<unknown> {
      throw new Error('unknown method');
    },
  };
  const settled = agents
    .settle(peer, ROOT, { stopped: () => stopped, asking: () => false })
    .then(() => {
      ended = true;
    });
  await after(400);
  expect(ended).toBe(false);
  stopped = true;
  await settled;
});

test('a failed call keeps its error, also next to an empty output', () => {
  const update = {
    sessionUpdate: 'tool_call_update',
    toolCallId: 'c',
    status: 'failed',
    rawOutput: { output: '', error: 'Search path does not exist: README' },
  };
  expect(normalizeSessionUpdate(main(update), { tokenIndex: 0, ordinal: 0 })).toMatchObject({
    status: 'failed',
    summary: 'Search path does not exist: README',
  });
});
