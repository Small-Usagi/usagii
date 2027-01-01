import { expect, test } from 'bun:test';
import type { HarnessSummary } from '@usagii/shared';
import { createRoot, createSignal, flush } from 'solid-js';
import type { HydratedActivity, HydratedThread, HydratedTurn } from '../src/lib/chat-session/types';
import { createActiveSubagentRuns, isHarnessRun } from '../src/lib/harness-subagents';

type Tool = Extract<HydratedActivity, { kind: 'tool' }>;
const tool = (toolCallId: string, extra: Partial<Tool>): Tool => ({
  kind: 'tool',
  id: toolCallId,
  toolCallId,
  title: toolCallId,
  toolKind: 'other',
  status: 'completed',
  ...extra,
});
const agent = (extra: Partial<Tool> = {}): Tool =>
  tool('call_1', {
    title: 'subagent',
    toolKind: 'think',
    description: 'Find the composer',
    createdAt: 10,
    updatedAt: 50,
    ...extra,
  });
const turn = (
  status: HydratedTurn['status'],
  activity: readonly HydratedActivity[],
): HydratedTurn => ({ turnId: 't', status, activity }) as unknown as HydratedTurn;

const harnesses = [
  {
    harnessId: 'opencode',
    models: [{ modelId: 'zen/deepseek-flash', displayName: 'OpenCode Zen / DeepSeek Flash' }],
  },
] as unknown as readonly HarnessSummary[];

function runsOf(...turns: HydratedTurn[]) {
  return createRoot((dispose) => {
    const runs = createActiveSubagentRuns(
      { runsForThread: () => [] },
      {
        activeThreadId: () => 'th',
        activeThread: () => ({ turns }) as unknown as HydratedThread,
        harnesses: () => harnesses,
      },
    )();
    dispose();
    return runs;
  });
}

test("the overview lists the subagents of the agent's own program, with their latest steps", () => {
  const calls = Array.from({ length: 6 }, (_, at) =>
    tool(`ses_a:${at}`, {
      title: 'Find the composer: read',
      toolKind: 'read',
      paths: [`src/f${at}.ts`],
      status: at === 5 ? 'in_progress' : 'completed',
    }),
  );
  const [run, ...others] = runsOf(turn('open', [agent({ status: 'in_progress' }), ...calls]));
  expect(others).toEqual([]);
  expect(run).toMatchObject({
    runId: 'call:t:call_1',
    profileName: 'Find the composer',
    status: 'running',
    startedAt: 10,
    totalSteps: 5,
  });
  expect(run?.finishedAt).toBeUndefined();
  expect(run?.steps.map((step) => step.label)).toEqual(
    [1, 2, 3, 4, 5].map((at) => `Read f${at}.ts`),
  );
  expect(run?.steps.at(-1)?.status).toBe('running');
  expect(run && isHarnessRun(run)).toBe(true);
});

test('a finished one has its report; one its turn left behind was stopped', () => {
  const [done] = runsOf(turn('completed', [agent({ summary: 'It is in Composer.tsx.' })]));
  expect(done).toMatchObject({
    status: 'completed',
    finishedAt: 50,
    returnEnvelope: 'It is in Composer.tsx.',
    steps: [{ index: 1, label: 'Find the composer', status: 'completed' }],
  });
  const [cut] = runsOf(turn('stopped', [agent({ status: 'in_progress' })]));
  expect(cut).toMatchObject({ status: 'cancelled', steps: [{ status: 'skipped' }] });
});

test('a run says which agent and model it is, and why a step failed', () => {
  const failed = tool('ses_a:1', {
    title: 'Find the composer: grep',
    status: 'failed',
    summary: 'Search path does not exist: README',
  });
  const started = agent({ agent: 'explore', model: 'zen/deepseek-flash' });
  const [run] = runsOf({ ...turn('completed', [started, failed]), harnessId: 'opencode' });
  expect(run).toMatchObject({
    profileId: 'explore',
    model: 'zen/deepseek-flash',
    modelName: 'DeepSeek Flash',
    steps: [{ status: 'failed', summary: 'Search path does not exist: README' }],
  });
});

test('two turns that use the same call id stay two subagents', () => {
  const ids = ['a', 'b'].map((turnId) => ({ ...turn('completed', [agent()]), turnId }));
  expect(runsOf(...ids).map((run) => run.runId)).toEqual(['call:a:call_1', 'call:b:call_1']);
});

test('the list stays the same object while only text is added', () => {
  const first = turn('completed', [agent()]);
  const { runs, setThread, dispose } = createRoot((end) => {
    const [thread, set] = createSignal({ turns: [first] } as unknown as HydratedThread);
    const list = createActiveSubagentRuns(
      { runsForThread: () => [] },
      { activeThreadId: () => 'th', activeThread: thread, harnesses: () => harnesses },
    );
    return { runs: list, setThread: set, dispose: end };
  });
  const before = runs();
  setThread({ turns: [first, turn('open', [])] } as unknown as HydratedThread);
  flush();
  expect(runs()).toBe(before);
  dispose();
});
