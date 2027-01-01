import './setup-dom';
import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import type { PendingApprovalItem, SubagentProfile, SubagentRunState } from '@usagii/shared';
import { createSignal, flush } from 'solid-js';
import { InspectorContent } from '../src/features/inspector';
import {
  MAX_COMPACT_CHIPS,
  matchPendingApprovalForRun,
  SubagentInspectorCard,
} from '../src/features/subagents/SubagentInspectorCard';
import { SubagentSideChatPane } from '../src/features/subagents/SubagentSideChatPane';
import { formatSubagentModelLabel } from '../src/features/subagents/subagent-look';
import type { ChatSession } from '../src/lib/chat-session';

/** A fixed clock for the timing tests, so a slow machine can't move the widths they check. */
const FIXED_NOW = Date.UTC(2026, 11, 14, 12, 0, 0);
function freezeClock(): number {
  setSystemTime(new Date(FIXED_NOW));
  return FIXED_NOW;
}

afterEach(() => {
  setSystemTime();
});

const EXPLORE_PROFILE: SubagentProfile = {
  id: 'explore',
  name: 'Explore',
  role: 'Read-only codebase exploration',
  roleKind: 'explore',
  modelTier: 'lightweight',
  harnessId: 'gemini-cli',
  providerId: 'google',
  modelId: 'google/gemini-2.5-flash',
  reasoningEffort: 'low',
  workspaceMode: 'read_only',
  toolPolicies: { read_file: 'allow', grep_search: 'allow' },
  maxTurns: 8,
};

function makeFiveStepRun(overrides: Partial<SubagentRunState> = {}): SubagentRunState {
  return {
    runId: 'sub-01',
    profileId: 'explore',
    profileName: 'Explore',
    roleKind: 'explore',
    executionMode: 'in_process',
    status: 'completed',
    currentStep: 5,
    totalSteps: 5,
    startedAt: 1000,
    finishedAt: 6000,
    returnEnvelope: 'Mapped 2 call sites cleanly.',
    steps: [
      { index: 1, label: 'Scan Inspector files', status: 'completed', summary: 'Found 3 files.' },
      { index: 2, label: 'Read hunk revert flow', status: 'completed' },
      { index: 3, label: 'Trace Rust protocol', status: 'completed' },
      { index: 4, label: 'Verify thread scoping', status: 'completed' },
      { index: 5, label: 'Return 142-token map', status: 'completed', summary: '2 sites mapped' },
    ],
    ...overrides,
  };
}

describe('SubagentInspectorCard & SubagentSideChatPane', () => {
  afterEach(() => {
    cleanup();
  });

  test('renders clean model subtitle without internal in-process/sub-01 jargon and opens side chat from header button', () => {
    expect(formatSubagentModelLabel('google/gemini-2.5-flash')).toBe('Gemini 2.5 Flash');
    expect(formatSubagentModelLabel('claude-sonnet-4-5')).toBe('Sonnet 4.5');

    const opened: string[] = [];
    const { container, getByRole } = render(() => (
      <SubagentInspectorCard
        run={makeFiveStepRun()}
        profile={EXPLORE_PROFILE}
        onOpenSideChat={(id) => opened.push(id)}
      />
    ));

    const subtitle = container.querySelector('[data-subagent-model-subtitle="true"]');
    expect(subtitle?.textContent).toBe('Gemini 2.5 Flash');
    expect(container.textContent).not.toContain('in-process');
    expect(container.textContent).not.toContain('sub-01');

    const progress = container.querySelector('[data-subagent-progress="true"]');
    expect(progress?.textContent).toBe('5/5');

    fireEvent.click(getByRole('button', { name: 'Open Explore in side chat' }));
    expect(opened).toEqual(['sub-01']);
  });

  test("an 'inherit' (or legacy 'direct-api') profile shows \"Inherit current\", never its unused model or Direct API", () => {
    const inherit: SubagentProfile = { ...EXPLORE_PROFILE, harnessId: 'inherit' };
    const legacy: SubagentProfile = { ...EXPLORE_PROFILE, harnessId: 'direct-api' };
    expect(formatSubagentModelLabel(undefined, inherit, 'Inherit current')).toBe('Inherit current');
    expect(formatSubagentModelLabel(undefined, legacy, 'Inherit current')).toBe('Inherit current');
    // An explicit run model still wins.
    expect(formatSubagentModelLabel('claude-sonnet-4-5', inherit, 'Inherit current')).toBe(
      'Sonnet 4.5',
    );

    const card = render(() => (
      <SubagentInspectorCard
        run={makeFiveStepRun()}
        profile={inherit}
        onOpenSideChat={() => undefined}
      />
    ));
    const subtitle = card.container.querySelector('[data-subagent-model-subtitle="true"]');
    expect(subtitle?.textContent).toBe('Inherit current');
    expect(card.container.textContent).not.toContain('Gemini 2.5 Flash');
    expect(card.container.textContent).not.toContain('Direct API');
    card.unmount();

    const pane = render(() => (
      <SubagentSideChatPane
        runs={[makeFiveStepRun()]}
        activeRunId="sub-01"
        profiles={[legacy]}
        onSelectRun={() => undefined}
      />
    ));
    expect(pane.container.textContent).toContain('Inherit current');
    expect(pane.container.textContent).not.toContain('Gemini 2.5 Flash');
    expect(pane.container.textContent).not.toContain('direct-api');
  });

  test('caps compact collapsed tile at 3 slots (2 tool chips + right-aligned +N overflow pill)', () => {
    expect(MAX_COMPACT_CHIPS).toBe(3);

    const { container } = render(() => (
      <SubagentInspectorCard
        run={makeFiveStepRun()}
        profile={EXPLORE_PROFILE}
        defaultCollapsed
        onOpenSideChat={() => undefined}
      />
    ));

    const strip = container.querySelector('[data-subagent-compact-chips="sub-01"]');
    expect(strip).not.toBeNull();
    const iconChips = strip?.querySelectorAll('[data-subagent-chip="true"]') ?? [];
    const overflowPill = strip?.querySelector('[data-subagent-overflow-pill="true"]');
    expect(iconChips.length).toBe(2);
    expect(overflowPill?.textContent?.trim()).toBe('+3');
  });

  test('renders Needs you approval gate with full-width Decline and Allow buttons', () => {
    const run = makeFiveStepRun({
      runId: 'run-impl-7',
      profileId: 'implement',
      profileName: 'Implement',
      roleKind: 'implement',
      status: 'running',
      currentStep: 2,
    });
    const approval: PendingApprovalItem = {
      requestId: 'apr-sub-run-impl-7-req-42',
      turnId: 'turn-1',
      toolCallId: 'subagent:run-impl-7:tc-1',
      toolKey: 'write_file',
      title: 'Apply edit to InspectorContent.tsx',
      toolKind: 'edit',
    };

    expect(matchPendingApprovalForRun(run, [approval])?.requestId).toBe(
      'apr-sub-run-impl-7-req-42',
    );

    const responses: Array<{ id: string; decision: string }> = [];
    const { container, getByRole } = render(() => (
      <SubagentInspectorCard
        run={run}
        pendingApproval={approval}
        onOpenSideChat={() => undefined}
        onRespondApproval={(id, decision) => responses.push({ id, decision })}
      />
    ));

    expect(container.querySelector('[data-status="needs_you"]')).not.toBeNull();
    // The header shows the status as a dot; the words stay for screen readers and on hover.
    const badge = container.querySelector<HTMLElement>('.ura-sa-dot-only');
    expect(badge?.getAttribute('title')).toBe('Needs you');
    expect(badge?.nextElementSibling?.textContent).toBe('Needs you');
    fireEvent.click(getByRole('button', { name: 'Decline' }));
    fireEvent.click(getByRole('button', { name: 'Allow' }));
    expect(responses).toEqual([
      { id: 'apr-sub-run-impl-7-req-42', decision: 'reject_once' },
      { id: 'apr-sub-run-impl-7-req-42', decision: 'allow_once' },
    ]);
  });

  test('renders full-width Retry button on failed/cancelled runs', () => {
    const retried: string[] = [];
    const failedRun = makeFiveStepRun({
      runId: 'run-fail-9',
      status: 'cancelled',
      returnEnvelope: 'Declined · worktree cleaned',
    });

    const { getByRole } = render(() => (
      <SubagentInspectorCard
        run={failedRun}
        onOpenSideChat={() => undefined}
        onRetry={(run) => retried.push(run.runId)}
      />
    ));

    const retryBtn = getByRole('button', { name: 'Retry' });
    expect(retryBtn.className).toContain('w-full');
    fireEvent.click(retryBtn);
    expect(retried).toEqual(['run-fail-9']);
  });

  test('SubagentSideChatPane renders roadmap and return envelope with no message box', () => {
    const run = makeFiveStepRun();

    const { container, queryByRole } = render(() => (
      <SubagentSideChatPane
        runs={[run]}
        activeRunId={run.runId}
        profiles={[EXPLORE_PROFILE]}
        onSelectRun={() => undefined}
      />
    ));

    expect(container.querySelectorAll('[data-step-index]').length).toBe(5);
    expect(
      container.querySelector('[data-subagent-sidechat-envelope="true"]')?.textContent,
    ).toContain('Mapped 2 call sites cleanly.');
    // A subagent works from its brief and returns one envelope: the pane takes no messages.
    expect(container.querySelector('textarea')).toBeNull();
    expect(container.querySelector('[data-sidechat-composer]')).toBeNull();
    expect(queryByRole('textbox')).toBeNull();
  });

  function makeLiveRun(overrides: Partial<SubagentRunState> = {}): SubagentRunState {
    return makeFiveStepRun({
      runId: 'run-live',
      status: 'running',
      currentStep: 2,
      finishedAt: undefined,
      returnEnvelope: undefined,
      steps: [
        { index: 1, label: 'Scan Inspector files', status: 'completed' },
        { index: 2, label: 'Read hunk revert flow', status: 'running' },
        { index: 3, label: 'Trace Rust protocol', status: 'pending' },
        { index: 4, label: 'Verify thread scoping', status: 'pending' },
        { index: 5, label: 'Return map', status: 'pending' },
      ],
      ...overrides,
    });
  }

  test('InspectorContent keeps the same card node and collapsed state across live updates', () => {
    const session = new Proxy(
      {},
      {
        // Minimal ChatSession double: list accessors are empty, the rest are falsy.
        get: (_target, key) => {
          if (key === 'activeThreadId') return () => 't-1';
          if (key === 'checklistStale') return () => false;
          if (typeof key === 'string' && /Items$|Approvals$|s$/.test(key)) return () => [];
          return () => undefined;
        },
      },
    ) as unknown as ChatSession;
    const [runs, setRuns] = createSignal<readonly SubagentRunState[]>([makeLiveRun()]);
    const { container, getByRole } = render(() => (
      <InspectorContent session={session} subagentRuns={runs()} />
    ));

    const card = container.querySelector('[data-subagent-worker="run-live"]');
    expect(card).not.toBeNull();
    expect(card?.getAttribute('data-collapsed')).toBe('true');
    fireEvent.click(getByRole('button', { name: 'Expand Explore' }));
    expect(card?.getAttribute('data-collapsed')).not.toBe('true');

    setRuns([makeLiveRun({ activeToolActivity: 'grep revertHunk' })]);
    setRuns([makeLiveRun({ currentStep: 3, activeToolActivity: 'read protocol.rs' })]);

    const after = container.querySelector('[data-subagent-worker="run-live"]');
    expect(after).toBe(card);
    expect(after?.getAttribute('data-collapsed')).not.toBe('true');
  });

  test('a closed card opens when its subagent asks for permission', () => {
    const [approval, setApproval] = createSignal<PendingApprovalItem | undefined>(undefined);
    const { container, queryByRole } = render(() => (
      <SubagentInspectorCard
        run={makeLiveRun()}
        defaultCollapsed
        pendingApproval={approval()}
        onOpenSideChat={() => undefined}
        onRespondApproval={() => undefined}
      />
    ));
    expect(container.querySelector('[data-collapsed="true"]')).not.toBeNull();
    setApproval({
      requestId: 'apr-sub-run-live-1',
      turnId: 'turn-1',
      toolCallId: 'subagent:run-live:tc-1',
      toolKey: 'write_file',
      title: 'Edit a file',
      toolKind: 'edit',
    });
    flush();
    expect(container.querySelector('[data-collapsed="true"]')).toBeNull();
    expect(queryByRole('button', { name: 'Allow' })).not.toBeNull();
  });

  test('a run on a backup model shows that one, not the model of its role', () => {
    const ranOn = { harnessId: 'claude-code', modelId: 'claude-sonnet-4-5' };
    const { container } = render(() => (
      <SubagentInspectorCard
        run={makeLiveRun({ ranOn })}
        profile={EXPLORE_PROFILE}
        defaultCollapsed
        onOpenSideChat={() => undefined}
      />
    ));
    expect(container.querySelector('.ura-sa-subline')?.textContent).toBe('Sonnet 4.5');
    expect(container.querySelector('.ura-role-tint')?.innerHTML).toContain('claude');
  });

  test('a role that follows the chat shows the model that ran, with its own icon', () => {
    const profile = { ...EXPLORE_PROFILE, harnessId: 'inherit' };
    const card = (modelId: string) =>
      render(() => (
        <SubagentInspectorCard
          run={makeLiveRun({ ranOn: { harnessId: 'claude-code', modelId } })}
          profile={profile}
          defaultCollapsed
          onOpenSideChat={() => undefined}
        />
      ));
    const named = card('claude-sonnet-4-5').container;
    expect(named.querySelector('.ura-sa-subline')?.textContent).toBe('Sonnet 4.5');
    expect(named.querySelector('.ura-role-tint')?.hasAttribute('data-role-color')).toBe(true);
    expect(card('default').container.querySelector('.ura-sa-subline')?.textContent).toBe(
      'Inherit current',
    );
  });

  test('a subagent of the harness shows its agent, model, icon and colour', () => {
    const run = {
      ...makeLiveRun({ runId: 'call:t:1', profileId: 'explore', profileName: 'Read the README' }),
      roleKind: undefined,
      harnessId: 'opencode',
      model: 'zen/deepseek-flash',
      modelName: 'DeepSeek Flash',
    } as SubagentRunState;
    const { container } = render(() => (
      <SubagentInspectorCard run={run} defaultCollapsed onOpenSideChat={() => undefined} />
    ));
    expect(container.querySelector('.ura-sa-role')?.textContent).toBe('Read the README');
    expect(container.querySelector('.ura-sa-subline')?.textContent).toBe(
      'Explore · DeepSeek Flash',
    );
    expect(container.querySelector('.ura-role-tint')?.getAttribute('data-role-color')).toBe(
      'honey',
    );
  });

  test('step tooltip shows the state, the step slice of the run and a facts line', () => {
    const { container } = render(() => (
      <SubagentInspectorCard run={makeLiveRun()} onOpenSideChat={() => undefined} />
    ));
    const row = container.querySelector('.ura-sa-step-item');
    fireEvent.pointerEnter(row as Element);
    const tooltip = document.querySelector('[role="tooltip"]');
    expect(tooltip?.querySelector('.ura-sa-pop-state')?.getAttribute('data-tone')).toBe(
      'completed',
    );
    const slices = tooltip?.querySelectorAll('.ura-sa-pop-track-seg') ?? [];
    expect(slices.length).toBe(container.querySelectorAll('.ura-sa-seg-hit').length);
    expect(tooltip?.querySelectorAll('.ura-sa-pop-track-seg[data-current="true"]').length).toBe(1);
    expect(tooltip?.querySelectorAll('.ura-sa-pop-facts > div').length).toBe(3);
  });

  test('the live tool word shows capitalised and bold in the current-step box', () => {
    const { container } = render(() => (
      <SubagentInspectorCard
        run={makeLiveRun({ activeToolActivity: 'read chat-session.ts' })}
        onOpenSideChat={() => undefined}
      />
    ));
    const well = container.querySelector('.ura-sa-well-text');
    expect(well?.querySelector('.ura-sa-well-verb')?.textContent).toBe('Read');
    expect(well?.textContent).toBe('Read chat-session.ts');
  });

  test('bar segments carry their step index for the drop into the list', () => {
    const { container } = render(() => (
      <SubagentInspectorCard run={makeLiveRun()} onOpenSideChat={() => undefined} />
    ));
    const indexes = [...container.querySelectorAll('.ura-sa-seg-hit')].map((el) =>
      el.getAttribute('data-step-index'),
    );
    expect(indexes).toEqual(['1', '2']);
  });

  test('step tooltip is role="tooltip", described-by its anchor, and closes on collapse', () => {
    const { container, getByRole } = render(() => (
      <SubagentInspectorCard run={makeLiveRun()} onOpenSideChat={() => undefined} />
    ));

    const row = container.querySelector('.ura-sa-step-item');
    expect(row).not.toBeNull();
    fireEvent.pointerEnter(row as Element);
    const tooltip = document.querySelector('[role="tooltip"]');
    expect(tooltip).not.toBeNull();
    const tooltipId = tooltip?.getAttribute('id');
    expect(tooltipId).toBeTruthy();
    expect(tooltip?.getAttribute('data-glide')).toBe('true');
    expect(row?.querySelector('button')?.getAttribute('aria-describedby')).toBe(tooltipId);

    fireEvent.click(getByRole('button', { name: 'Collapse Explore' }));
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
  });

  test('the bar draws only started steps; steps that have not started get no segment', () => {
    const opened: string[] = [];
    const { container } = render(() => (
      <SubagentInspectorCard run={makeLiveRun()} onOpenSideChat={(id) => opened.push(id)} />
    ));

    const segments = container.querySelectorAll('.ura-sa-seg-hit');
    // makeLiveRun has 1 finished step, 1 running and 3 not started.
    expect(segments.length).toBe(2);
    expect(container.querySelectorAll('.ura-sa-seg-hit[data-interactive="false"]').length).toBe(0);
    for (const seg of segments) {
      expect(seg.querySelector('button')?.disabled).toBe(false);
    }
    expect(container.querySelector('.ura-sa-seg-hit:last-child')?.getAttribute('data-state')).toBe(
      'running',
    );
    expect(opened).toEqual([]);
  });

  test('a run whose first step is running shows one full-width segment', () => {
    const now = freezeClock();
    const run = makeFiveStepRun({
      status: 'running',
      currentStep: 1,
      steps: [
        { index: 1, label: 'a', status: 'running', startedAt: now - 1_000 },
        { index: 2, label: 'b', status: 'pending' },
        { index: 3, label: 'c', status: 'pending' },
      ],
    });
    const { container } = render(() => (
      <SubagentInspectorCard run={run} onOpenSideChat={() => undefined} />
    ));
    const segments = container.querySelectorAll<HTMLElement>('.ura-sa-seg-hit');
    expect(segments.length).toBe(1);
    expect(segments[0]?.getAttribute('data-state')).toBe('running');
    // A just-started step is scaled up so the lone segment fills the track, not a quarter of it.
    expect(
      Number(segments[0]?.style.getPropertyValue('--ura-sa-seg-weight')),
    ).toBeGreaterThanOrEqual(1);
    expect(container.querySelectorAll('.ura-sa-well-viewport > .ura-sa-well-slot').length).toBe(1);
  });

  test('segments take widths from how long each step ran, and the active one grows with its clock', () => {
    const now = freezeClock();
    const run = makeFiveStepRun({
      status: 'running',
      currentStep: 3,
      steps: [
        {
          index: 1,
          label: 'a',
          status: 'completed',
          startedAt: now - 40_000,
          finishedAt: now - 30_000,
        },
        {
          index: 2,
          label: 'b',
          status: 'completed',
          startedAt: now - 30_000,
          finishedAt: now - 10_000,
        },
        { index: 3, label: 'c', status: 'running', startedAt: now - 7_500 },
        { index: 4, label: 'd', status: 'pending' },
        { index: 5, label: 'e', status: 'pending' },
      ],
    });
    const { container } = render(() => (
      <SubagentInspectorCard run={run} onOpenSideChat={() => undefined} />
    ));
    const weights = [...container.querySelectorAll<HTMLElement>('.ura-sa-seg-hit')].map((seg) =>
      Number(seg.style.getPropertyValue('--ura-sa-seg-weight')),
    );
    // Only the 3 started steps are drawn. Usual step = (10 s + 20 s) / 2 = 15 s.
    expect(weights.length).toBe(3);
    // A 10 s step is shorter than usual, so it keeps the smallest finished share.
    expect(weights[0]).toBeCloseTo(0.75);
    expect(weights[1]).toBeCloseTo(20 / 15, 1);
    // The running step has run 7.5 s of a usual 15 s.
    expect(weights[2]).toBeCloseTo(7.5 / 15, 1);
    expect(weights[1]).toBeGreaterThan(weights[0] ?? 0);
  });

  test('the whole header closes the card and the whole collapsed row opens it', () => {
    const sideChats: string[] = [];
    const { container, getByRole } = render(() => (
      <SubagentInspectorCard
        run={makeFiveStepRun({ runId: 'run-toggle', profileName: 'Explore' })}
        onOpenSideChat={(runId) => sideChats.push(runId)}
      />
    ));
    const header = container.querySelector('header.ura-sa-top');
    expect(header?.getAttribute('data-row-toggle')).toBe('true');
    expect(header?.querySelector('.ura-sa-row-toggle button')).toBe(
      getByRole('button', { name: 'Collapse Explore' }),
    );
    // The side chat button stays its own button above the toggle.
    fireEvent.click(getByRole('button', { name: /side chat/i }));
    expect(sideChats).toEqual(['run-toggle']);
    expect(container.querySelector('header.ura-sa-top')).not.toBeNull();

    fireEvent.click(getByRole('button', { name: 'Collapse Explore' }));
    const row = container.querySelector('.ura-sa-compact-body');
    expect(row?.getAttribute('data-row-toggle')).toBe('true');
    fireEvent.click(getByRole('button', { name: 'Expand Explore' }));
    expect(container.querySelector('header.ura-sa-top')).not.toBeNull();
  });

  test('SubagentSideChatPane bottom bar says why it takes no messages and holds Stop and the permission', () => {
    const aborted: string[] = [];
    const run = makeLiveRun();
    const approval: PendingApprovalItem = {
      requestId: 'req-bottom',
      turnId: 'turn-1',
      toolCallId: 'subagent:run-live:tc-1',
      toolKey: 'write_file',
      title: 'Apply edit',
      toolKind: 'edit',
    };
    const { container, getByRole } = render(() => (
      <SubagentSideChatPane
        runs={[run]}
        activeRunId="run-live"
        profiles={[EXPLORE_PROFILE]}
        pendingApprovals={[approval]}
        onSelectRun={() => undefined}
        onAbort={(target) => aborted.push(target.runId)}
      />
    ));

    const footer = container.querySelector('.ura-sa-sidechat-footer') as HTMLElement;
    const bar = footer.querySelector('[data-subagent-sidechat-readonly="true"]');
    expect(bar?.textContent).toContain("you can't message them");
    // The permission waits at the bottom, just above the bar, not in the scrolling feed.
    expect(footer.querySelector('[data-subagent-sidechat-approval="req-bottom"]')).not.toBeNull();
    expect(
      container.querySelector('.ura-sidechat-feed [data-subagent-sidechat-approval]'),
    ).toBeNull();
    // Stop sits on the bar's right, not in the header.
    expect(container.querySelector('.ura-sa-sidechat-header button')).toBeNull();
    const stop = getByRole('button', { name: 'Stop' });
    expect(bar?.contains(stop)).toBe(true);
    fireEvent.click(stop);
    expect(aborted).toEqual(['run-live']);
  });

  test('SubagentSideChatPane lists steps oldest first, with the live step below them', () => {
    const run = makeLiveRun();
    const reversed = { ...run, steps: [...run.steps].reverse() };
    const { container } = render(() => (
      <SubagentSideChatPane
        runs={[reversed]}
        activeRunId="run-live"
        profiles={[EXPLORE_PROFILE]}
        onSelectRun={() => undefined}
      />
    ));
    const indexes = Array.from(container.querySelectorAll('[data-step-index]')).map((el) =>
      el.getAttribute('data-step-index'),
    );
    expect(indexes).toEqual(['1', '2', '3', '4', '5']);
    const list = container.querySelector('.ura-sidechat-tools') as HTMLElement;
    const live = container.querySelector('.ura-sidechat-feed .ura-live-status-pill') as HTMLElement;
    expect(list.compareDocumentPosition(live) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test('SubagentSideChatPane patches its step rows in place across live updates', () => {
    const [runs, setRuns] = createSignal<readonly SubagentRunState[]>([makeLiveRun()]);
    const { container } = render(() => (
      <SubagentSideChatPane
        runs={runs()}
        activeRunId="run-live"
        profiles={[EXPLORE_PROFILE]}
        onSelectRun={() => undefined}
      />
    ));

    const firstRow = container.querySelector('[data-step-index]');
    expect(firstRow).not.toBeNull();

    setRuns([makeLiveRun({ activeToolActivity: 'grep revertHunk' })]);
    flush();
    setRuns([
      makeLiveRun({
        currentStep: 3,
        steps: makeLiveRun().steps.map((step) =>
          step.index === 1 ? { ...step, label: 'Scanned Inspector files' } : step,
        ),
      }),
    ]);
    flush();

    expect(container.querySelector('[data-step-index]')).toBe(firstRow);
    expect(firstRow?.textContent).toContain('Scanned Inspector files');
  });

  test('SubagentSideChatPane shows the empty state when the selected run is not in this thread', () => {
    const { container } = render(() => (
      <SubagentSideChatPane
        runs={[makeLiveRun()]}
        activeRunId="run-from-other-thread"
        onSelectRun={() => undefined}
      />
    ));
    expect(container.querySelector('.ura-sa-sidechat-empty')).not.toBeNull();
    expect(container.querySelector('.ura-sa-sidechat-header')).toBeNull();
  });

  test('SubagentSideChatPane run switcher is a labelled group of pressed toggles', () => {
    const { container } = render(() => (
      <SubagentSideChatPane
        runs={[makeLiveRun(), makeLiveRun({ runId: 'run-two', profileName: 'Review' })]}
        activeRunId="run-live"
        onSelectRun={() => undefined}
      />
    ));
    const switcher = container.querySelector('.ura-sa-sidechat-switcher');
    // <fieldset> carries the implicit role="group".
    expect(switcher?.tagName).toBe('FIELDSET');
    expect(switcher?.getAttribute('aria-label')).toBeTruthy();
    expect(container.querySelector('[role="tablist"]')).toBeNull();
  });
});

test('a step that has just started grows in from a sliver instead of appearing at full share', () => {
  const now = freezeClock();
  const run = makeFiveStepRun({
    status: 'running',
    currentStep: 2,
    steps: [
      { index: 1, label: 'a', status: 'completed', startedAt: now - 12_000, finishedAt: now - 100 },
      { index: 2, label: 'b', status: 'running', startedAt: now - 50 },
      { index: 3, label: 'c', status: 'pending' },
    ],
  });
  const { container } = render(() => (
    <SubagentInspectorCard run={run} onOpenSideChat={() => undefined} />
  ));
  const segments = [...container.querySelectorAll<HTMLElement>('.ura-sa-seg-hit')];
  expect(segments.length).toBe(2);
  const weights = segments.map((seg) => Number(seg.style.getPropertyValue('--ura-sa-seg-weight')));
  expect(weights[1]).toBeLessThan(0.25);
  // Every segment keeps its fill, so a finishing step can fade from its colour to grey.
  for (const seg of segments) expect(seg.querySelector('.ura-sa-seg-fill')).not.toBeNull();
});

test('a timed run draws only steps that started: a jumped step stays off, a cancelled one stays on', () => {
  const now = freezeClock();
  const run = makeFiveStepRun({
    status: 'cancelled',
    currentStep: 3,
    steps: [
      {
        index: 1,
        label: 'a',
        status: 'completed',
        startedAt: now - 9_000,
        finishedAt: now - 6_000,
      },
      { index: 2, label: 'b', status: 'completed' },
      { index: 3, label: 'c', status: 'skipped', startedAt: now - 6_000, finishedAt: now - 1_000 },
      { index: 4, label: 'd', status: 'skipped' },
    ],
  });
  const { container } = render(() => (
    <SubagentInspectorCard run={run} onOpenSideChat={() => undefined} />
  ));
  const segments = container.querySelectorAll<HTMLElement>('.ura-sa-seg-hit');
  expect(segments.length).toBe(2);
  // The cancelled step ran, so its segment opens its details like any other.
  expect(segments[1]?.getAttribute('data-interactive')).toBe('true');
  expect(segments[1]?.querySelector('button')?.disabled).toBe(false);
});

test('an older run without step times still draws its finished steps', () => {
  const run = makeFiveStepRun({
    status: 'running',
    currentStep: 3,
    steps: [
      { index: 1, label: 'a', status: 'completed' },
      { index: 2, label: 'b', status: 'completed' },
      { index: 3, label: 'c', status: 'running' },
      { index: 4, label: 'd', status: 'pending' },
    ],
  });
  const { container } = render(() => (
    <SubagentInspectorCard run={run} onOpenSideChat={() => undefined} />
  ));
  expect(container.querySelectorAll('.ura-sa-seg-hit').length).toBe(3);
});

test('Escape declines a waiting permission only from the Allow/Decline controls', () => {
  const decisions: string[] = [];
  const run = makeFiveStepRun({ status: 'running', currentStep: 2 });
  const approval: PendingApprovalItem = {
    requestId: 'req-esc',
    turnId: 'turn-1',
    toolCallId: 'subagent:run-esc:tc-1',
    toolKey: 'write_file',
    title: 'Apply edit',
    toolKind: 'edit',
  };
  const { container } = render(() => (
    <SubagentInspectorCard
      run={run}
      pendingApproval={approval}
      onRespondApproval={(_id, decision) => decisions.push(decision)}
      onOpenSideChat={() => undefined}
    />
  ));
  const shell = container.querySelector('.ura-sa-worker-shell') as HTMLElement;
  fireEvent.keyDown(shell, { key: 'Escape' });
  expect(decisions).toEqual([]);
  const gateButton = container.querySelector(
    '[data-subagent-approval-gate] button',
  ) as HTMLButtonElement;
  fireEvent.keyDown(gateButton, { key: 'Escape' });
  expect(decisions).toEqual(['reject_once']);
});
