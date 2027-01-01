import { afterEach, expect, spyOn, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import type { PendingApprovalItem, ToolOutputRef } from '@usagii/shared';
import { ChatDetailContext } from '../src/components/chat/chat-detail';
import { ThinkingBlock } from '../src/components/chat/thinking/ThinkingBlock';
import { ReasoningPillBlock } from '../src/features/chat/ChatInlineBlocks';
import type { HydratedActivity } from '../src/lib/chat-session';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';
import { visibleText } from './fixtures/visible-text';

afterEach(cleanup);

type HydratedTool = Extract<HydratedActivity, { kind: 'tool' }>;
const FULL_REF_DIGEST = 'd'.repeat(64);

const executeTool = (overrides: Partial<HydratedTool> = {}): HydratedTool => ({
  kind: 'tool',
  id: 't-1',
  toolCallId: 'c1',
  title: 'shell',
  toolKind: 'execute',
  status: 'completed',
  command: 'bun run build',
  summary: 'short summary',
  exitCode: 0,
  ...overrides,
});

const flushMicrotasks = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
};

/** Unfolds a finished turn that did one thing, and the first row of its group. */
function expandToolsAndRow(view: ReturnType<typeof render>): HTMLButtonElement {
  fireEvent.click(view.getByRole('button', { name: /^Worked/ }));
  const row = view.container.querySelector('.ura-tool-row-btn') as HTMLButtonElement;
  expect(row).toBeTruthy();
  fireEvent.click(row);
  expect(row.getAttribute('aria-expanded')).toBe('true');
  return row;
}

function controlledPre(view: ReturnType<typeof render>, button: HTMLElement): Element | null {
  const controls = button.getAttribute('aria-controls');
  if (!controls) return null;
  return [...view.container.querySelectorAll('pre')].find((pre) => pre.id === controls) ?? null;
}

test('full output button is absent when there is no fuller output', () => {
  const view = render(() => (
    <ThinkingBlock live={false} activity={[executeTool()]} plan={[]} thoughtText="" />
  ));
  expandToolsAndRow(view);
  expect(view.getByText('short summary')).toBeTruthy();
  expect(view.queryByRole('button', { name: /full output/i })).toBeNull();
});

test('full output button is absent when the inline full output equals the summary', () => {
  const view = render(() => (
    <ThinkingBlock
      live={false}
      activity={[executeTool({ summary: 'same text', fullOutput: 'same text' })]}
      plan={[]}
      thoughtText=""
    />
  ));
  expandToolsAndRow(view);
  expect(view.queryByRole('button', { name: /full output/i })).toBeNull();
});

test('inline full output reveals a second pre below the summary and hides on second click', () => {
  let fetchCalls = 0;
  const view = render(() => (
    <ThinkingBlock
      live={false}
      activity={[executeTool({ fullOutput: 'FULL INLINE OUTPUT' })]}
      plan={[]}
      thoughtText=""
      onFetchToolOutput={async () => {
        fetchCalls += 1;
        return 'should not be fetched';
      }}
    />
  ));
  expandToolsAndRow(view);

  const button = view.getByRole('button', { name: /Show full output · 18 B/ });
  expect(button.getAttribute('aria-expanded')).toBe('false');
  expect(controlledPre(view, button)).toBeNull();
  expect(view.queryByText('FULL INLINE OUTPUT')).toBeNull();

  fireEvent.click(button);
  expect(fetchCalls).toBe(0);
  expect(button.getAttribute('aria-expanded')).toBe('true');
  const fullPre = controlledPre(view, button);
  expect(fullPre?.textContent).toBe('FULL INLINE OUTPUT');
  expect(view.getByText('short summary')).toBeTruthy();

  // Placement: summary pre -> full-output button -> full pre. A command that worked shows no exit code.
  const summaryPre = [...view.container.querySelectorAll('pre')].find(
    (pre) => pre.textContent === 'short summary',
  );
  expect(summaryPre).toBeTruthy();
  expect(view.container.textContent).not.toContain('Exit code');
  const follows = (from: Node, to: Node): boolean =>
    (from.compareDocumentPosition(to) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  expect(Boolean(summaryPre && follows(summaryPre, button))).toBe(true);
  expect(Boolean(fullPre && follows(button, fullPre))).toBe(true);

  fireEvent.click(view.getByRole('button', { name: /Hide full output/ }));
  expect(view.getByRole('button', { name: /Show full output/ }).getAttribute('aria-expanded')).toBe(
    'false',
  );
  expect(controlledPre(view, button)).toBeNull();
  expect(view.queryByText('FULL INLINE OUTPUT')).toBeNull();
  expect(view.getByText('short summary')).toBeTruthy();
});

test('outputRef full output fetches lazily once, shows loading, then text, and hides on second click', async () => {
  let fetchCalls = 0;
  let resolveFetch: ((text: string | undefined) => void) | undefined;
  const seenDigests: string[] = [];
  const view = render(() => (
    <ThinkingBlock
      live={false}
      activity={[
        executeTool({
          toolKind: 'edit',
          title: 'edit',
          command: undefined,
          paths: ['src/app.ts'],
          summary: 'edit summary',
          fullOutput: undefined,
          outputRef: { digest: FULL_REF_DIGEST, byteLength: 12_345 },
        }),
      ]}
      plan={[]}
      thoughtText=""
      onFetchToolOutput={(ref) => {
        fetchCalls += 1;
        seenDigests.push(ref.digest);
        return new Promise<string | undefined>((resolve) => {
          resolveFetch = resolve;
        });
      }}
    />
  ));
  expandToolsAndRow(view);

  const button = view.getByRole('button', { name: /Show full output · 12\.1 KB/ });
  expect(button.getAttribute('aria-expanded')).toBe('false');
  expect(fetchCalls).toBe(0);

  fireEvent.click(button);
  expect(fetchCalls).toBe(1);
  expect(seenDigests).toEqual([FULL_REF_DIGEST]);
  const loadingButton = view.getByRole('button', { name: /Loading full output/ });
  expect((loadingButton as HTMLButtonElement).disabled).toBe(true);

  resolveFetch?.('LAZY FULL TEXT');
  await flushMicrotasks();
  expect(view.getByText('LAZY FULL TEXT')).toBeTruthy();
  expect(view.getByText('edit summary')).toBeTruthy();
  expect(controlledPre(view, loadingButton)?.textContent).toBe('LAZY FULL TEXT');

  fireEvent.click(view.getByRole('button', { name: /Hide full output/ }));
  expect(view.queryByText('LAZY FULL TEXT')).toBeNull();
  expect(fetchCalls).toBe(1);

  // Re-opening after loading uses the cache and does not fetch again.
  fireEvent.click(view.getByRole('button', { name: /Show full output/ }));
  expect(view.getByText('LAZY FULL TEXT')).toBeTruthy();
  expect(fetchCalls).toBe(1);
});

test('a failing full-output fetch keeps the button usable and a retry succeeds', async () => {
  const errorSpy = spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    let fetchCalls = 0;
    const view = render(() => (
      <ThinkingBlock
        live={false}
        activity={[
          executeTool({
            summary: 'short',
            fullOutput: undefined,
            outputRef: { digest: FULL_REF_DIGEST, byteLength: 2048 },
          }),
        ]}
        plan={[]}
        thoughtText=""
        onFetchToolOutput={async () => {
          fetchCalls += 1;
          if (fetchCalls === 1) throw new Error('boom');
          return 'RECOVERED TEXT';
        }}
      />
    ));
    expandToolsAndRow(view);

    fireEvent.click(view.getByRole('button', { name: /Show full output/ }));
    await flushMicrotasks();
    const retryButton = view.getByRole('button', { name: /Full output unavailable — retry/ });
    expect((retryButton as HTMLButtonElement).disabled).toBe(false);
    expect(retryButton.getAttribute('aria-expanded')).toBe('false');
    expect(retryButton.getAttribute('title')).toBe('boom');
    expect(errorSpy.mock.calls.length).toBeGreaterThan(0);

    fireEvent.click(retryButton);
    await flushMicrotasks();
    expect(fetchCalls).toBe(2);
    expect(view.getByText('RECOVERED TEXT')).toBeTruthy();
    const hideButton = view.getByRole('button', { name: /Hide full output/ });
    expect(hideButton.getAttribute('title')).toBeNull();
  } finally {
    errorSpy.mockRestore();
  }
});

test('a step with only an outputRef (no summary) is expandable and reveals the fetched output', async () => {
  const view = render(() => (
    <ThinkingBlock
      live={false}
      activity={[
        executeTool({
          toolKind: 'edit',
          title: 'edit',
          command: undefined,
          paths: ['src/app.ts'],
          summary: undefined,
          fullOutput: undefined,
          outputRef: { digest: FULL_REF_DIGEST, byteLength: 512 },
          exitCode: undefined,
        }),
      ]}
      plan={[]}
      thoughtText=""
      onFetchToolOutput={async () => 'ONLY REF TEXT'}
    />
  ));
  expandToolsAndRow(view);
  expect(view.container.querySelectorAll('pre').length).toBe(0);

  fireEvent.click(view.getByRole('button', { name: /Show full output · 512 B/ }));
  await flushMicrotasks();
  expect(view.getByText('ONLY REF TEXT')).toBeTruthy();
  expect(view.container.querySelectorAll('pre').length).toBe(1);
});

test('an undefined full-output fetch result switches to the failed label and a retry succeeds', async () => {
  const errorSpy = spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    let fetchCalls = 0;
    const view = render(() => (
      <ThinkingBlock
        live={false}
        activity={[
          executeTool({
            summary: 'short',
            fullOutput: undefined,
            outputRef: { digest: FULL_REF_DIGEST, byteLength: 1024 },
          }),
        ]}
        plan={[]}
        thoughtText=""
        onFetchToolOutput={async () => {
          fetchCalls += 1;
          return fetchCalls === 1 ? undefined : 'UNDEFINED RETRY TEXT';
        }}
      />
    ));
    expandToolsAndRow(view);

    fireEvent.click(view.getByRole('button', { name: /Show full output · 1 KB/ }));
    await flushMicrotasks();
    const failedButton = view.getByRole('button', { name: /Full output unavailable — retry/ });
    expect((failedButton as HTMLButtonElement).disabled).toBe(false);
    expect(failedButton.getAttribute('aria-expanded')).toBe('false');
    expect(failedButton.getAttribute('title')).toBeNull();

    fireEvent.click(failedButton);
    await flushMicrotasks();
    expect(fetchCalls).toBe(2);
    expect(view.getByText('UNDEFINED RETRY TEXT')).toBeTruthy();
  } finally {
    errorSpy.mockRestore();
  }
});

test('a missing full-output fetcher switches to the failed label and a later click retries', async () => {
  const errorSpy = spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    const [fetcher, setFetcher] = createSignal<
      ((ref: ToolOutputRef) => Promise<string | undefined>) | undefined
    >(undefined);
    const view = render(() => (
      <ThinkingBlock
        live={false}
        activity={[
          executeTool({
            summary: 'short',
            fullOutput: undefined,
            outputRef: { digest: FULL_REF_DIGEST, byteLength: 1024 },
          }),
        ]}
        plan={[]}
        thoughtText=""
        onFetchToolOutput={fetcher()}
      />
    ));
    expandToolsAndRow(view);

    fireEvent.click(view.getByRole('button', { name: /Show full output · 1 KB/ }));
    await flushMicrotasks();
    const failedButton = view.getByRole('button', { name: /Full output unavailable — retry/ });
    expect((failedButton as HTMLButtonElement).disabled).toBe(false);

    setFetcher(() => async () => 'LATE FETCHER TEXT');
    fireEvent.click(view.getByRole('button', { name: /Full output unavailable — retry/ }));
    await flushMicrotasks();
    expect(view.getByText('LATE FETCHER TEXT')).toBeTruthy();
  } finally {
    errorSpy.mockRestore();
  }
});

test('grouped read tools render one full-output block per outputRef, toggled independently', async () => {
  const refA = 'a'.repeat(64);
  const refB = 'b'.repeat(64);
  const texts: Record<string, string> = {
    [refA]: 'FULL OUTPUT A',
    [refB]: 'FULL OUTPUT B',
  };
  const seenDigests: string[] = [];
  const view = render(() => (
    <ThinkingBlock
      live={false}
      activity={[
        executeTool({
          id: 't-1',
          toolCallId: 'c1',
          title: 'read',
          toolKind: 'read',
          command: undefined,
          summary: undefined,
          exitCode: undefined,
          paths: ['src/a.ts'],
          outputRef: { digest: refA, byteLength: 1024 },
        }),
        executeTool({
          id: 't-2',
          toolCallId: 'c2',
          title: 'read',
          toolKind: 'read',
          command: undefined,
          summary: undefined,
          exitCode: undefined,
          paths: ['src/b.ts'],
          outputRef: { digest: refB, byteLength: 2048 },
        }),
      ]}
      plan={[]}
      thoughtText=""
      onFetchToolOutput={async (ref) => {
        seenDigests.push(ref.digest);
        return texts[ref.digest];
      }}
    />
  ));
  expandToolsAndRow(view);

  const buttons = view.getAllByRole('button', { name: /Show full output/ });
  expect(buttons).toHaveLength(2);
  expect(buttons[0]?.textContent).toContain('· 1 KB');
  expect(buttons[1]?.textContent).toContain('· 2 KB');
  expect(visibleText(view.container)).toContain('Read a.ts, b.ts');
  expect(view.queryByText('FULL OUTPUT A')).toBeNull();
  expect(view.queryByText('FULL OUTPUT B')).toBeNull();
  expect(seenDigests).toEqual([]);

  // Revealing the second ref fetches only that digest and shows only its text.
  const buttonB = buttons[1] as HTMLButtonElement;
  fireEvent.click(buttonB);
  await flushMicrotasks();
  expect(seenDigests).toEqual([refB]);
  expect(view.getByText('FULL OUTPUT B')).toBeTruthy();
  expect(view.queryByText('FULL OUTPUT A')).toBeNull();
  expect(controlledPre(view, buttonB)?.textContent).toBe('FULL OUTPUT B');

  // The first ref then fetches and reveals independently of the second.
  const buttonA = view.getByRole('button', { name: /Show full output · 1 KB/ });
  fireEvent.click(buttonA);
  await flushMicrotasks();
  expect(seenDigests).toEqual([refB, refA]);
  expect(view.getByText('FULL OUTPUT A')).toBeTruthy();
  expect(controlledPre(view, buttonA)?.textContent).toBe('FULL OUTPUT A');

  // Placement: button A -> button B -> B's pre, in ref order.
  const fullBPre = [...view.container.querySelectorAll('pre')].find(
    (pre) => pre.textContent === 'FULL OUTPUT B',
  );
  const follows = (from: Node, to: Node): boolean =>
    (from.compareDocumentPosition(to) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  expect(Boolean(buttonA && buttonB && follows(buttonA, buttonB))).toBe(true);
  expect(Boolean(buttonB && fullBPre && follows(buttonB, fullBPre))).toBe(true);

  // Hiding the first ref leaves the second revealed and does not refetch.
  fireEvent.click(view.getByRole('button', { name: /Hide full output · 1 KB/ }));
  expect(view.queryByText('FULL OUTPUT A')).toBeNull();
  expect(view.getByText('FULL OUTPUT B')).toBeTruthy();
  expect(seenDigests).toEqual([refB, refA]);
});

test('a step with both inline and ref outputs renders both reveal blocks', async () => {
  let fetchCalls = 0;
  const view = render(() => (
    <ThinkingBlock
      live={false}
      activity={[
        executeTool({
          summary: 'both summary',
          fullOutput: 'INLINE FULL',
          outputRef: { digest: FULL_REF_DIGEST, byteLength: 2048 },
        }),
      ]}
      plan={[]}
      thoughtText=""
      onFetchToolOutput={async () => {
        fetchCalls += 1;
        return 'REF FULL';
      }}
    />
  ));
  expandToolsAndRow(view);

  const buttons = view.getAllByRole('button', { name: /Show full output/ });
  expect(buttons).toHaveLength(2);
  expect(buttons[0]?.textContent).toContain('· 11 B');
  expect(buttons[1]?.textContent).toContain('· 2 KB');

  fireEvent.click(buttons[0] as HTMLButtonElement);
  expect(view.getByText('INLINE FULL')).toBeTruthy();
  expect(fetchCalls).toBe(0);

  fireEvent.click(view.getByRole('button', { name: /Show full output · 2 KB/ }));
  await flushMicrotasks();
  expect(fetchCalls).toBe(1);
  expect(view.getByText('REF FULL')).toBeTruthy();
});

test('ReasoningPillPayload onFetchToolOutput reaches the tool row', async () => {
  let fetchCalls = 0;
  const view = render(() => (
    <ReasoningPillBlock
      id="reasoning-test"
      kind="reasoning-pill"
      payload={{
        live: false,
        activity: [
          executeTool({
            summary: 'payload summary',
            fullOutput: undefined,
            outputRef: { digest: FULL_REF_DIGEST, byteLength: 1024 },
          }),
        ],
        plan: [],
        thoughtText: '',
        onFetchToolOutput: async (ref) => {
          fetchCalls += 1;
          expect(ref.digest).toBe(FULL_REF_DIGEST);
          return 'PAYLOAD FULL TEXT';
        },
      }}
    />
  ));
  expandToolsAndRow(view);

  fireEvent.click(view.getByRole('button', { name: /Show full output · 1 KB/ }));
  await flushMicrotasks();
  expect(fetchCalls).toBe(1);
  expect(view.getByText('PAYLOAD FULL TEXT')).toBeTruthy();
});

test('a running tool counts whole seconds and a finished one shows its exact time', async () => {
  const tool = (
    id: string,
    status: 'in_progress' | 'completed',
    createdAt: number,
    updatedAt: number,
  ) => ({
    kind: 'tool' as const,
    id,
    toolCallId: id,
    title: `run ${id}`,
    toolKind: 'execute' as const,
    status,
    command: `run ${id}`,
    createdAt,
    updatedAt,
  });
  const started = Date.now() - 7300;
  const view = render(() => (
    <ThinkingBlock
      live={true}
      activity={[
        tool('a', 'completed', started - 316, started),
        tool('b', 'in_progress', started, started + 316),
      ]}
      plan={[]}
      thoughtText=""
      startedAt={started - 316}
    />
  ));
  const labels = () =>
    [...view.container.querySelectorAll('.ura-tool-dur-label')].map((el) => el.textContent);
  expect(labels()).toEqual(['0.3s', '7s']);
  await waitFor(() => expect(labels()).toEqual(['0.3s', '8s']), { timeout: 2500 });
});

type Block = ReturnType<typeof render>;
const read = (overrides: Partial<HydratedTool> = {}): HydratedTool => ({
  kind: 'tool',
  id: 'r-1',
  toolCallId: 'r1',
  title: 'read',
  toolKind: 'read',
  status: 'completed',
  paths: ['src/app.ts'],
  ...overrides,
});
const approval = (requestId: string): PendingApprovalItem => ({
  requestId,
  turnId: 'turn-1',
  toolCallId: `tc-${requestId}`,
  toolKind: 'edit',
  title: 'Apply palette tokens',
  toolKey: 'edit_file',
});
const groups = (view: Block) => [...view.container.querySelectorAll('.ura-tools-card')];
const groupHeader = (view: Block, index = 0) =>
  groups(view)[index]?.querySelector('.ura-tools-hdr') as HTMLButtonElement;
const isOpen = (el: Element | null | undefined) => el?.getAttribute('aria-expanded');

test('a finished turn folds to how long it worked, and opens to what it did', () => {
  const [live, setLive] = createSignal(true);
  const view = render(() => (
    <ThinkingBlock
      live={live()}
      activity={[
        { kind: 'thought', id: 'th-1', text: 'Plan the edit.' },
        read(),
        { kind: 'message', id: 'm-1', text: 'Found the **bug**.' },
        executeTool(),
      ]}
      plan={[]}
      thoughtText=""
      duration={252_000}
    />
  ));
  expect(view.queryByRole('button', { name: /^Worked/ })).toBeNull();
  expect(view.container.querySelector('.ura-thinking-stack')?.getAttribute('aria-busy')).toBe(
    'true',
  );
  setLive(false);
  const fold = view.getByRole('button', { name: /^Worked for 4m 12s/ });
  expect(fold.textContent).toContain('3 steps');
  expect(isOpen(fold)).toBe('false');
  expect(view.container.querySelector('.ura-work-message')?.closest('[hidden]')).toBeTruthy();

  fireEvent.click(fold);
  expect(isOpen(fold)).toBe('true');
  const message = view.container.querySelector('.ura-work-message');
  expect(message?.closest('[hidden]')).toBeNull();
  expect(message?.querySelector('strong')?.textContent).toBe('bug');
  expect(groups(view).map((_, index) => isOpen(groupHeader(view, index)))).toEqual([
    'false',
    'false',
  ]);
  expect(groupHeader(view).textContent).toContain('Thought, read 1 file');
  expect(groupHeader(view).querySelectorAll('.ura-tool-icon-badge')).toHaveLength(2);
  expect(groupHeader(view, 1).textContent).toContain('Ran 1 command');
});

test('a finished turn that is still folded builds none of its steps', () => {
  const view = render(() => (
    <ThinkingBlock live={false} activity={[read(), executeTool()]} plan={[]} thoughtText="" />
  ));
  expect(groups(view)).toHaveLength(0);
  expect(view.getByRole('button', { name: /^Worked/ })).toBeTruthy();
});

test('a group is open while it is worked on and folds when the agent writes, unless the reader chose', () => {
  const [replying, setReplying] = createSignal(false);
  const view = render(() => (
    <ThinkingBlock live replying={replying()} activity={[read()]} plan={[]} thoughtText="" />
  ));
  const header = groupHeader(view);
  expect([isOpen(header), groups(view)[0]?.getAttribute('data-live')]).toEqual(['true', 'true']);
  setReplying(true);
  expect([isOpen(header), groups(view)[0]?.getAttribute('data-live')]).toEqual(['false', 'false']);
  fireEvent.click(header);
  setReplying(false);
  setReplying(true);
  expect(isOpen(header)).toBe('true');
});

test('a thought renders its markdown, is open while it is written and then shows a preview', () => {
  const [items, setItems] = createSignal<HydratedActivity[]>([
    { kind: 'thought', id: 'th', text: 'Compare `both`.\n\n```ts\nconst a = 1;\n```' },
  ]);
  const view = render(() => <ThinkingBlock live activity={items()} plan={[]} thoughtText="" />);
  const row = () => view.container.querySelector('.ura-tool-row-btn');
  expect(isOpen(row())).toBe('true');
  expect(view.container.querySelector('.ura-work-thought pre')?.textContent).toContain(
    'const a = 1;',
  );
  expect(view.container.querySelector('.ura-work-preview')).toBeNull();
  setItems((before) => [...before, read()]);
  expect(isOpen(row())).toBe('false');
  expect(view.container.querySelector('.ura-work-preview')?.textContent).toBe('Compare both.');
});

test('a failed step gets a warning mark, its group counts it and still ends with a tick', () => {
  const view = render(() => (
    <ThinkingBlock
      live
      replying
      activity={[executeTool({ exitCode: 1 }), read()]}
      plan={[]}
      thoughtText=""
    />
  ));
  const header = groupHeader(view);
  expect(header.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe('1 step failed');
  expect(header.querySelector('.ura-tool-status-slot svg')).not.toBeNull();
  fireEvent.click(header);
  const row = view.container.querySelector('.ura-tool-row');
  expect(row?.getAttribute('data-state')).toBe('failed');
  expect(row?.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe(
    'Failed, exit code 1',
  );
});

test('a command shows once: beside its name while closed, in the terminal panel while open', () => {
  const view = render(() => (
    <ThinkingBlock
      live
      activity={[executeTool({ command: 'git log "--oneline" -8', description: 'See commits' })]}
      plan={[]}
      thoughtText=""
    />
  ));
  const row = view.container.querySelector('.ura-tool-row-btn') as HTMLElement;
  expect(view.container.querySelector('.ura-tool-row-cmd-inline')?.textContent).toBe(
    'git log "--oneline" -8',
  );
  fireEvent.click(row);
  expect(view.container.querySelector('.ura-tool-row-cmd-inline')).toBeNull();
  const panel = view.container.querySelector('.ura-cmd-panel');
  expect(panel?.querySelector('code')?.textContent).toBe('git log "--oneline" -8');
  expect(panel?.querySelector('[data-part="program"]')?.textContent).toBe('git');
  expect(view.getByRole('button', { name: 'Copy command' })).toBeTruthy();
});

test('a subagent opens to the steps it took', () => {
  const view = render(() => (
    <ThinkingBlock
      live
      activity={[
        read({ toolCallId: 'agent', title: 'subagent', toolKind: 'think', description: 'Map it' }),
        read({ id: 'r-2', toolCallId: 'ses_1:a', title: 'Map it: read' }),
      ]}
      plan={[]}
      thoughtText=""
    />
  ));
  const row = view.container.querySelector('.ura-tool-row-btn') as HTMLElement;
  expect(row.textContent).toContain('SubagentMap it1 step');
  expect(view.container.querySelectorAll('.ura-tool-row')).toHaveLength(1);
  fireEvent.click(row);
  expect(view.container.querySelector('.ura-work-subagent')?.textContent).toContain('app.ts');
});

test('approvals show in the newest group and can be answered', () => {
  const decisions: string[] = [];
  const view = render(() => (
    <ThinkingBlock
      live
      activity={[]}
      plan={[]}
      thoughtText=""
      pendingApprovals={[approval('req-1')]}
      onRespondApproval={(requestId, decision) => decisions.push(`${requestId}:${decision}`)}
    />
  ));
  expect(isOpen(view.getByRole('button', { name: /Awaiting approval/ }))).toBe('true');
  expect(view.getByText('Apply palette tokens')).toBeTruthy();
  fireEvent.click(view.getByRole('button', { name: /Allow once/i }));
  expect(decisions).toEqual(['req-1:allow_once']);
});

test('a new approval opens a group the reader closed, once', () => {
  const [approvals, setApprovals] = createSignal<PendingApprovalItem[]>([]);
  const view = render(() => (
    <ThinkingBlock
      live
      activity={[read({ status: 'in_progress' })]}
      plan={[]}
      thoughtText=""
      pendingApprovals={approvals()}
    />
  ));
  const header = groupHeader(view);
  fireEvent.click(header);
  expect(isOpen(header)).toBe('false');
  setApprovals([approval('req-new')]);
  expect(isOpen(header)).toBe('true');
  expect(view.getByRole('button', { name: /Allow once/i })).toBeTruthy();
  fireEvent.click(header);
  expect(isOpen(header)).toBe('false');
});

test('an approval after a message opens a group of its own below it', () => {
  const view = render(() => (
    <ThinkingBlock
      live
      activity={[executeTool(), { kind: 'message', id: 'm', text: 'Needs a permission.' }]}
      plan={[]}
      thoughtText=""
      pendingApprovals={[approval('req-1')]}
    />
  ));
  expect(groups(view)).toHaveLength(2);
  expect(groups(view)[1]?.textContent).toContain('Apply palette tokens');
});

test('new steps leave the groups and rows before them alone', () => {
  const [items, setItems] = createSignal<HydratedActivity[]>([executeTool()]);
  const view = render(() => <ThinkingBlock live activity={items()} plan={[]} thoughtText="" />);
  const [first] = groups(view);
  const row = view.container.querySelector('.ura-tool-row');
  setItems((before) => [...before, { kind: 'message', id: 'm', text: 'Next.' }]);
  setItems((before) => [...before, read({ status: 'in_progress' })]);
  expect(groups(view)).toHaveLength(2);
  expect(groups(view)[0]).toBe(first as Element);
  expect(view.container.querySelector('.ura-tool-row')).toBe(row as Element);
  expect(groups(view).map((card) => card.getAttribute('data-live'))).toEqual(['false', 'true']);
});

test('groups show their own time', () => {
  const view = render(() => (
    <ThinkingBlock
      live
      replying
      activity={[
        { kind: 'thought', id: 'th-1', text: 'Plan.', createdAt: 1000 },
        executeTool({ createdAt: 5000, updatedAt: 7000 }),
        { kind: 'message', id: 'm', text: 'Next.', createdAt: 8000 },
        executeTool({ id: 't-2', toolCallId: 'c2', createdAt: 9000, updatedAt: 12_000 }),
      ]}
      plan={[]}
      thoughtText=""
      startedAt={1000}
    />
  ));
  expect(
    [...view.container.querySelectorAll('.ura-thinking-time')].map((el) => el.textContent),
  ).toEqual(['6s', '3s']);
});

test('compact keeps groups closed while they run, verbose keeps everything open, an approval always shows', () => {
  const [level, setLevel] = createSignal<'compact' | 'normal' | 'verbose'>('compact');
  const [live, setLive] = createSignal(true);
  const [approvals, setApprovals] = createSignal<readonly PendingApprovalItem[]>([]);
  const view = render(() => (
    <ChatDetailContext
      value={() => ({
        chatDetail: level(),
        showReplyModel: true,
        showReplyTime: true,
        showReplySpeed: false,
      })}
    >
      <ThinkingBlock
        live={live()}
        activity={[executeTool({ status: live() ? 'in_progress' : 'completed' })]}
        plan={[]}
        thoughtText=""
        pendingApprovals={approvals()}
      />
    </ChatDetailContext>
  ));
  const row = () => view.container.querySelector('.ura-tool-row-btn');
  expect(isOpen(groupHeader(view))).toBe('false');
  setLevel('normal');
  expect([isOpen(groupHeader(view)), isOpen(row())]).toEqual(['true', 'false']);
  setLive(false);
  expect(isOpen(view.getByRole('button', { name: /^Worked/ }))).toBe('false');
  setLevel('verbose');
  expect(isOpen(view.getByRole('button', { name: /^Worked/ }))).toBe('true');
  expect([isOpen(groupHeader(view)), isOpen(row())]).toEqual(['true', 'true']);
  // A row the reader closed stays closed.
  fireEvent.click(row() as HTMLElement);
  expect(isOpen(row())).toBe('false');
  setLive(true);
  setLevel('compact');
  setApprovals([approval('r1')]);
  expect(isOpen(groupHeader(view))).toBe('true');
});

test('unfinished plans stay neutral after a turn stops, and only fully completed plans show a checkmark', () => {
  const [plan, setPlan] = createSignal([
    { content: 'Read code', status: 'completed', priority: 'high' },
    { content: 'Apply fix', status: 'in_progress', priority: 'high' },
  ]);
  const view = render(() => (
    <ThinkingBlock live={false} activity={[]} plan={plan()} thoughtText="" />
  ));
  fireEvent.click(view.getByRole('button', { name: /^Worked/ }));
  const statusSlot = () => view.container.querySelector('.ura-tool-row .ura-tool-status-slot');
  expect(Boolean(statusSlot()?.querySelector('svg'))).toBe(false);
  expect(statusSlot()?.textContent?.trim()).toBe('');

  setPlan([
    { content: 'Read code', status: 'completed', priority: 'high' },
    { content: 'Apply fix', status: 'completed', priority: 'high' },
  ]);
  expect(Boolean(statusSlot()?.querySelector('svg'))).toBe(true);
});

test('an open PlanRow stays open when new activity is appended', () => {
  const [items, setItems] = createSignal<HydratedActivity[]>([read()]);
  const plan = [{ content: 'Step 1', status: 'pending', priority: 'medium' }];
  const view = render(() => <ThinkingBlock live activity={items()} plan={plan} thoughtText="" />);
  const planButton = () =>
    [...view.container.querySelectorAll<HTMLButtonElement>('.ura-tool-row-btn')].find((btn) =>
      btn.textContent?.includes('0/1'),
    );
  expect(isOpen(planButton())).toBe('false');
  fireEvent.click(planButton() as HTMLElement);
  expect(isOpen(planButton())).toBe('true');

  setItems((before) => [...before, executeTool({ id: 't-next', toolCallId: 'c-next' })]);
  expect(isOpen(planButton())).toBe('true');
});

test('a subagent row with no child calls exposes its own summary and full output ref', async () => {
  const task: HydratedTool = {
    kind: 'tool',
    id: 'task-1',
    toolCallId: 'task-1',
    title: 'task',
    toolKind: 'think',
    status: 'completed',
    description: 'Check logs',
    summary: 'Task summary text',
    outputRef: { digest: FULL_REF_DIGEST, byteLength: 512 },
  };
  const view = render(() => (
    <ThinkingBlock
      live={false}
      activity={[task]}
      plan={[]}
      thoughtText=""
      onFetchToolOutput={async () => 'SUBAGENT FULL OUTPUT'}
    />
  ));
  fireEvent.click(view.getByRole('button', { name: /^Worked/ }));
  const rowBtn = view.container.querySelector('.ura-tool-row-btn') as HTMLButtonElement;
  expect(rowBtn.getAttribute('data-expandable')).toBe('true');
  fireEvent.click(rowBtn);
  expect(view.container.textContent).toContain('Task summary text');
  fireEvent.click(view.getByRole('button', { name: /Show full output/ }));
  await flushMicrotasks();
  expect(view.getByText('SUBAGENT FULL OUTPUT')).toBeTruthy();
});

test('a turn that has done nothing yet is a header without an empty body under it', () => {
  const [items, setItems] = createSignal<readonly HydratedActivity[]>([]);
  const view = render(() => <ThinkingBlock live activity={items()} plan={[]} thoughtText="" />);
  const header = view.container.querySelector('.ura-tools-hdr') as HTMLButtonElement;
  expect(header.disabled).toBe(true);
  expect(header.getAttribute('aria-expanded')).toBe('false');
  expect(view.container.querySelector('.ura-tools-body')).toBeNull();
  expect(view.container.querySelector('.ura-work-arrow')).toBeNull();

  setItems([executeTool({ status: 'in_progress' })]);
  expect(view.container.querySelector('.ura-tools-hdr')).toBe(header);
  expect(header.disabled).toBe(false);
  expect(header.getAttribute('aria-expanded')).toBe('true');
  expect(view.container.querySelectorAll('.ura-tools-body .ura-tool-row')).toHaveLength(1);
});
