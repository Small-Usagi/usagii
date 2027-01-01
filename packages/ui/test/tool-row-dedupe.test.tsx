import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { Timeline } from '../src/components/chat/Timeline';
import { ThinkingBlock } from '../src/components/chat/thinking/ThinkingBlock';
import { registerDefaultChatInlineBlocks } from '../src/features/chat/ChatInlineBlocks';
import { createI18n } from '../src/i18n/catalog';
import type { ChatSession, HydratedActivity, HydratedTurn } from '../src/lib/chat-session';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';
import type { WorkspaceSession } from '../src/lib/workspace-session';
import { PrimitiveI18nProvider } from '../src/primitives/shared';
import { createInlineBlockRegistry } from '../src/registries/inlineBlockRegistry';
import { makeFakeChatSession, makeHydratedTurn } from './helpers/chat-session';

function makeTurn(overrides: Partial<HydratedTurn> = {}): HydratedTurn {
  return makeHydratedTurn(1, {
    prompt: 'Run tests and edit',
    parts: [{ ordinal: 0, kind: 'text', text: 'Run tests and edit' }],
    assistantText: 'Done.',
    thoughtText: 'Check the suite.',
    tools: [
      {
        toolCallId: 'tc-run',
        title: 'npm test',
        toolKind: 'execute',
        status: 'completed',
        summary: 'All green',
        exitCode: 0,
      },
      {
        toolCallId: 'tc-edit',
        title: 'Patch',
        toolKind: 'edit',
        status: 'completed',
        summary: '+1 -1 src/app.ts',
      },
    ],
    activity: [
      { kind: 'thought', id: 'thought-1', text: 'Check the suite.' },
      {
        kind: 'tool',
        id: 'tool:tc-run',
        toolCallId: 'tc-run',
        title: 'npm test',
        toolKind: 'execute',
        status: 'completed',
        summary: 'All green',
        exitCode: 0,
        command: 'npm test',
      },
      {
        kind: 'tool',
        id: 'tool:tc-edit',
        toolCallId: 'tc-edit',
        title: 'Patch',
        toolKind: 'edit',
        status: 'completed',
        summary: '+1 -1 src/app.ts',
        paths: ['src/app.ts'],
      },
    ],
    startedAt: 1_700_000_000_000,
    endedAt: 1_700_000_000_500,
    ...overrides,
  });
}

function makeSession(turn: HydratedTurn): ChatSession {
  return makeFakeChatSession({ turns: [turn], harnesses: [] });
}

afterEach(cleanup);

/** Unfolds a finished turn that did one stretch of work. */
const openWork = (view: ReturnType<typeof render>): void => {
  fireEvent.click(view.getByRole('button', { name: /^Worked/ }));
};

test.each([
  ['git commit -m example', false],
  ['cd C:/other && git commit -m example', false],
  ['git -C C:/other commit -m example', false],
  ['git -C "C:/my repo" commit -m example && git -C C:/other push', false],
  ['git -C "C:/my repo" commit -m example', true],
])(
  'shows the inline Git graph only for an explicit active-worktree command: %s',
  (command, show) => {
    const registry = createInlineBlockRegistry();
    registerDefaultChatInlineBlocks(registry);
    const workspaceSession = {
      activeWorktreePath: () => 'C:\\my repo',
      gitStatus: () => ({ branch: 'main' }),
      commits: () => [
        {
          oid: 'abcdef1234567890',
          shortOid: 'abcdef1',
          author: 'Alice',
          dateIso: '2026-11-22T10:00:00Z',
          subject: 'Active worktree commit',
        },
      ],
    } as unknown as WorkspaceSession;
    const tool = {
      kind: 'tool',
      id: 'tool:git',
      toolCallId: 'git',
      toolKind: 'execute',
      status: 'completed',
      command,
      title: 'git commit',
    } as const;
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <Timeline
          session={makeSession(makeTurn({ tools: [tool], activity: [tool] }))}
          workspaceSession={workspaceSession}
          inlineBlocks={registry}
        />
      </PrimitiveI18nProvider>
    ));

    expect(Boolean(view.queryByText('Active worktree commit'))).toBe(show);
    expect(Boolean(view.queryByRole('button', { name: /Active worktree commit/ }))).toBe(false);
  },
);

describe('tool rows render once, at their chronological place', () => {
  test('activity-backed tools do not also render as standalone inline-diff rows', () => {
    const registry = createInlineBlockRegistry();
    registerDefaultChatInlineBlocks(registry);
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <Timeline session={makeSession(makeTurn())} inlineBlocks={registry} />
      </PrimitiveI18nProvider>
    ));

    expect(view.container.querySelectorAll('[data-inline-block-kind="inline-diff"]').length).toBe(
      0,
    );
    expect(view.container.querySelectorAll('[data-tool-call]').length).toBe(0);
    openWork(view);
    expect(view.container.querySelectorAll('.ura-tool-row')).toHaveLength(3);
  });

  test('a command row opens to its command and output, and a clean exit is not worth a line', () => {
    const registry = createInlineBlockRegistry();
    registerDefaultChatInlineBlocks(registry);
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <Timeline session={makeSession(makeTurn())} inlineBlocks={registry} />
      </PrimitiveI18nProvider>
    ));

    openWork(view);
    const runRow = [...view.container.querySelectorAll<HTMLElement>('.ura-tool-row')].find((row) =>
      row.textContent?.includes('npm test'),
    );
    expect(runRow).toBeTruthy();
    const rowBtn = runRow?.querySelector('.ura-tool-row-btn') as HTMLElement;
    fireEvent.click(rowBtn);
    expect(runRow?.querySelector('.ura-cmd-panel code')?.textContent).toBe('npm test');
    expect(runRow?.textContent).not.toContain('Exit code');
    expect(runRow?.querySelector('pre')?.textContent).toBe('All green');
  });

  test.each([1, 2])('keeps expanded output during live updates with %i tool rows', (rowCount) => {
    const [activity, setActivity] = createSignal<readonly HydratedActivity[]>(
      makeTurn().activity.slice(0, 1 + rowCount),
    );
    const view = render(() => (
      <ThinkingBlock live activity={activity()} plan={[]} thoughtText="" />
    ));
    // By its row: an open row shows its command below, not in its name.
    const runButton = () =>
      view.container.querySelectorAll('.ura-tool-row-btn')[1] as HTMLButtonElement;
    const button = runButton();
    fireEvent.click(button);
    expect(view.getByText('All green')).toBeTruthy();

    setActivity((items) => [...items, { kind: 'thought', id: 'thought-2', text: 'Next step.' }]);
    expect(runButton()).toBe(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(view.getByText('All green')).toBeTruthy();

    setActivity((items) =>
      items.map((item) =>
        item.kind === 'tool' && item.toolCallId === 'tc-run'
          ? { ...item, summary: 'Updated output' }
          : item,
      ),
    );
    expect(runButton()).toBe(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(view.getByText('Updated output')).toBeTruthy();
  });
});
