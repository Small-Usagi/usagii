import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, within } from '@solidjs/testing-library';
import { type AutomationRuleDraft, TRIGGER_SESSION } from '@usagii/shared';
import { createSignal, flush } from 'solid-js';
import { AutomationBuilder } from '../src/features/automations/AutomationBuilder';
import { AutomationProposals } from '../src/features/automations/AutomationProposalCard';
import {
  AutomationsDrawer,
  AutomationsHeaderActions,
} from '../src/features/automations/AutomationsDrawer';
import { newForm, withProject, withTrigger } from '../src/features/automations/form';
import { draftOf, formOf, previewRuns, problemsOf } from '../src/features/automations/form-rule';
import { AppCallError } from '../src/lib/app-rpc';
import { SecondaryDrawerHost } from '../src/primitives';
import { createDrawerRegistry } from '../src/registries';
import {
  automationsBench,
  draft,
  OTHER_PROJECT,
  PROJECT,
  proposal,
  REVIEWER,
  rule,
  runOf,
  THREAD,
} from './fixtures/automations';
import { readStyles } from './helpers/read-styles';
import { flushMacrotasks } from './helpers/timing';

const settle = (): Promise<void> => flushMacrotasks(3);

function openBuilder(
  view = rule(),
  options: Omit<NonNullable<Parameters<typeof automationsBench>[0]>, 'rules'> = {},
) {
  const bench = automationsBench({ ...options, rules: [view] });
  bench.store.openRule(view);
  const page = render(() => bench.provide(() => <AutomationBuilder />));
  const saved = (): AutomationRuleDraft =>
    bench.calls.findLast((call) => call.method === 'automations.upsert')?.params
      .rule as AutomationRuleDraft;
  const save = async (): Promise<void> => {
    fireEvent.click(page.getByRole('button', { name: /^(Save|Create)$/ }));
    await settle();
  };
  const choose = async (field: string, option: RegExp | string): Promise<void> => {
    fireEvent.click(page.getByRole('combobox', { name: new RegExp(field) }));
    await settle();
    fireEvent.click(page.getByRole('option', { name: option }));
    await settle();
  };
  return { ...bench, page, save, saved, choose };
}

afterEach(() => cleanup());

describe('the automation form', () => {
  test('a rule survives being opened and saved', () => {
    const targets: AutomationRuleDraft[] = [
      draft(),
      draft({
        trigger: { kind: 'hook', hook: 'hook.before_tool', toolMatcher: 'fs_*' },
        target: {
          projectScope: { type: 'trigger_project' },
          sessionTarget: { type: 'ephemeral' },
          agentAssignment: { type: 'default' },
          workspaceMode: 'read-only',
        },
        action: { type: 'shell', command: 'bun test', blocking: true, timeoutMs: 5000 },
      }),
      draft({
        trigger: {
          kind: 'schedule',
          schedule: {
            type: 'monthly',
            daysOfMonth: [1, 31],
            lastDayOfMonth: true,
            time: '08:15',
          },
          timezone: 'Asia/Tokyo',
          missedRunPolicy: 'skip',
        },
        target: {
          projectScope: { type: 'pinned', projectId: PROJECT },
          sessionTarget: {
            type: 'existing_session',
            threadId: THREAD,
            onMissingSession: 'create_new',
          },
          agentAssignment: { type: 'settings_agent', agentId: REVIEWER.id },
          workspaceMode: 'full-access',
          model: { harnessId: 'codex', providerId: null, modelId: 'gpt', effort: 'high' },
        },
        conditions: {
          matchMode: 'any',
          predicates: [{ type: 'only_when_idle' }, { type: 'git_branch', value: 'main' }],
        },
        concurrencyPolicy: 'queue_one',
      }),
    ];
    for (const entry of targets) expect(draftOf(formOf(entry), 'x')).toEqual(entry);
  });

  test('a moment with an offset is shown in the time zone of the rule', () => {
    const form = formOf(
      draft({
        trigger: {
          kind: 'schedule',
          schedule: { type: 'once', at: '2030-05-01T22:30:00Z' },
          timezone: 'Asia/Tokyo',
        },
      }),
    );
    expect([form.date, form.time]).toEqual(['2030-05-02', '07:30']);
  });

  test('another project clears the chosen session', () => {
    const form = { ...newForm(PROJECT), session: 'existing_session' as const, threadId: THREAD };
    expect(withProject(form, PROJECT).threadId).toBe(THREAD);
    expect(withProject(form, OTHER_PROJECT).threadId).toBe('');
    expect(problemsOf(withProject(form, OTHER_PROJECT)).session).toBe(
      'automation.problem.no_session',
    );
  });

  test('a trigger takes its project and session along, and lets go of them again', () => {
    const hook = withTrigger(newForm(PROJECT), { kind: 'hook' }, PROJECT);
    expect(hook.project).toBe('trigger');
    const continued = { ...hook, session: 'existing_session' as const, threadId: TRIGGER_SESSION };
    const schedule = withTrigger(continued, { kind: 'schedule' }, PROJECT);
    expect([schedule.project, schedule.threadId]).toEqual([PROJECT, '']);
  });

  test('the 31st only runs in long months; the last day runs in every month', () => {
    const now = Date.parse('2031-01-31T12:00:00Z');
    const months = (lastDay: boolean): number[] =>
      previewRuns(
        {
          ...newForm(PROJECT),
          repeat: 'monthly',
          daysOfMonth: [31],
          lastDay,
          time: '09:00',
          timezone: 'UTC',
        },
        now,
      ).map((at) => new Date(at).getUTCMonth() + 1);
    expect(months(false)).toEqual([3, 5, 7]);
    expect(months(true)).toEqual([2, 3, 4]);
  });
});

describe('AutomationBuilder', () => {
  test('shows the rule as tabs with a live summary and delete in the footer', async () => {
    const { page } = openBuilder();
    expect(page.getByRole('tab', { name: 'When' }).getAttribute('aria-selected')).toBe('true');
    expect(page.getByRole('tab', { name: 'Where' })).toBeTruthy();
    expect(page.getByRole('tab', { name: 'Prompt' })).toBeTruthy();
    expect(page.getByRole('tab', { name: /Advanced/ })).toBeTruthy();
    expect(page.getByRole('button', { name: /Weekdays at 09:00/ })).toBeTruthy();
    expect(page.getByRole('button', { name: /usagii/ })).toBeTruthy();
    expect(page.getByRole('button', { name: /Temporary/ })).toBeTruthy();
    expect(page.getByRole('button', { name: 'Hold to delete' })).toBeTruthy();
    expect(page.getByText('Saved')).toBeTruthy();
    expect(page.queryByRole('heading', { name: 'Only run if' })).toBeNull();
    const save = page.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.input(page.getByRole('textbox', { name: 'Name' }), { target: { value: 'Changed' } });
    await settle();
    expect(save.disabled).toBe(false);

    fireEvent.click(page.getByRole('tab', { name: 'Where' }));
    await settle();
    expect(page.getByRole('combobox', { name: /Project/ }).textContent).toContain('usagii');
    expect(page.getByRole('combobox', { name: /^Agent/ }).textContent).toContain('Default agent');
    fireEvent.click(page.getByRole('tab', { name: 'Prompt' }));
    await settle();
    expect(page.getByRole('textbox', { name: 'Prompt' })).toBeTruthy();
    fireEvent.click(page.getByRole('tab', { name: /Advanced/ }));
    await settle();
    expect(page.getByRole('heading', { name: 'Only run if' })).toBeTruthy();
    expect(page.getByRole('button', { name: 'Hold to delete' })).toBeTruthy();
  });

  test('counts the advanced options in use', async () => {
    const { page } = openBuilder(
      rule({
        conditions: { matchMode: 'all', predicates: [{ type: 'only_when_idle' }] },
        concurrencyPolicy: 'queue_one',
      }),
    );
    const advanced = page.getByRole('tab', { name: /Advanced/ });
    expect(advanced.textContent).toContain('2');
    fireEvent.click(advanced);
    await settle();
    expect(advanced.getAttribute('aria-selected')).toBe('true');
    expect(page.getByRole('heading', { name: 'Only run if' })).toBeTruthy();
  });

  test('opens the advanced tab for an error in one of its fields', async () => {
    const { page, save, calls } = openBuilder(
      rule({
        conditions: { matchMode: 'all', predicates: [{ type: 'git_branch', value: 'main' }] },
      }),
    );
    const advanced = page.getByRole('tab', { name: /Advanced/ });
    fireEvent.click(advanced);
    await settle();
    fireEvent.input(page.getByRole('textbox', { name: 'Value' }), { target: { value: '' } });
    fireEvent.click(page.getByRole('tab', { name: 'When' }));
    await settle();
    expect(advanced.getAttribute('aria-selected')).toBe('false');
    await save();
    expect(advanced.getAttribute('aria-selected')).toBe('true');
    expect(page.getByText('Fill in every condition.')).toBeTruthy();
    expect(calls.some((call) => call.method === 'automations.upsert')).toBe(false);
  });

  test('switches between schedules, events and hooks', async () => {
    const { page, save, saved } = openBuilder();
    fireEvent.click(page.getByRole('button', { name: 'Events' }));
    fireEvent.click(page.getByRole('radio', { name: 'Agent failed' }));
    expect(page.getByText(/^When an agent stops because of an error/)).toBeTruthy();
    fireEvent.click(page.getByRole('radio', { name: 'Merge' }));
    expect(page.getByText(/^When a branch has been merged/)).toBeTruthy();
    await save();
    expect(saved().trigger).toEqual({ kind: 'event', event: 'git.merge' });
    expect(saved().target.projectScope).toEqual({ type: 'trigger_project' });

    fireEvent.click(page.getByRole('button', { name: 'Agent hooks' }));
    fireEvent.click(page.getByRole('radio', { name: 'After a tool ran' }));
    expect(page.getByText('After each tool that worked.')).toBeTruthy();
    expect(page.getByText('Every tool')).toBeTruthy();
    fireEvent.click(page.getByRole('button', { name: 'fs_write' }));
    await save();
    expect(saved().trigger).toEqual({
      kind: 'hook',
      hook: 'hook.after_tool',
      toolMatcher: 'fs_write',
    });
  });

  test('a hook takes tools typed by hand', async () => {
    const { page, save, saved } = openBuilder();
    fireEvent.click(page.getByRole('button', { name: 'Agent hooks' }));
    fireEvent.click(page.getByRole('radio', { name: 'After a tool ran' }));
    fireEvent.click(page.getByRole('button', { name: 'Other' }));
    const field = page.getByRole('textbox', { name: 'Tool name or pattern' });
    fireEvent.input(field, { target: { value: 'web_*, fs_read' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(page.getByText('2 chosen')).toBeTruthy();
    const typed = page.getByRole('button', { name: 'web_*' });
    fireEvent.click(typed);
    expect(page.getByRole('button', { name: 'web_*' }).getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(page.getByRole('button', { name: 'web_*' }));
    fireEvent.input(field, { target: { value: 'dropped' } });
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(page.queryByRole('button', { name: 'dropped' })).toBeNull();
    await save();
    expect(saved().trigger).toEqual({
      kind: 'hook',
      hook: 'hook.after_tool',
      toolMatcher: 'fs_read|web_*',
    });
  });

  test('neighbouring weekdays join, and quick picks set them', async () => {
    const { page, save, saved } = openBuilder();
    fireEvent.click(page.getByRole('button', { name: 'Weekly' }));
    const day = (name: string): HTMLElement => page.getByRole('button', { name });
    fireEvent.click(day('Weekends'));
    expect(day('Weekends').getAttribute('aria-pressed')).toBe('true');
    expect(day('Saturday').hasAttribute('data-join-end')).toBe(true);
    expect(day('Sunday').hasAttribute('data-join-start')).toBe(true);
    expect(day('Sunday').hasAttribute('data-join-end')).toBe(false);
    fireEvent.click(day('Sunday'));
    expect(day('Saturday').hasAttribute('data-join-end')).toBe(false);
    expect(day('Weekends').getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(day('Weekdays'));
    await save();
    expect(saved().trigger).toMatchObject({
      schedule: { type: 'weekly', daysOfWeek: [1, 2, 3, 4, 5] },
    });
  });

  test('the 31st offers the last day of the month', async () => {
    const { page, save, saved } = openBuilder();
    fireEvent.click(page.getByRole('button', { name: 'Monthly' }));
    fireEvent.click(page.getByRole('button', { name: '31' }));
    expect(page.getByText(/Shorter months are skipped/)).toBeTruthy();
    fireEvent.click(page.getByRole('button', { name: 'Last day of the month' }));
    expect(page.queryByText(/Shorter months are skipped/)).toBeNull();
    await save();
    expect(saved().trigger).toMatchObject({
      schedule: { type: 'monthly', daysOfMonth: [1, 31], lastDayOfMonth: true },
    });
  });

  test('previews the next three runs and follows the time', () => {
    const { page } = openBuilder();
    const runs = (): number[] =>
      [...page.container.querySelectorAll('[data-at]')].map((el) =>
        Number(el.getAttribute('data-at')),
      );
    expect(runs()).toHaveLength(3);
    expect(new Date(runs()[0] ?? 0).getHours()).toBe(9);
    fireEvent.input(page.getByRole('textbox', { name: 'Hour' }), { target: { value: '14' } });
    expect(new Date(runs()[0] ?? 0).getHours()).toBe(14);

    fireEvent.click(page.getByRole('button', { name: 'Weekly' }));
    fireEvent.click(page.getByRole('button', { name: 'Monday' }));
    expect(runs()).toHaveLength(0);
    expect(page.getByText('Choose a day.')).toBeTruthy();
  });

  test('daily runs every day or on weekdays, and the band shows which', async () => {
    const { page, save, saved } = openBuilder();
    const lit = () => page.container.querySelectorAll('.ura-span-band [data-lit]').length;
    expect(lit()).toBe(5);
    fireEvent.click(page.getByRole('radio', { name: 'Every day' }));
    expect(lit()).toBe(7);
    await save();
    expect(JSON.stringify(saved().trigger)).not.toContain('weekdaysOnly');
  });

  test('a quick pick sets the interval and its unit', async () => {
    const { page, save, saved } = openBuilder();
    fireEvent.click(page.getByRole('button', { name: 'Interval' }));
    fireEvent.click(page.getByRole('button', { name: '2 hours' }));
    expect((page.getByRole('radio', { name: 'Hours' }) as HTMLInputElement).checked).toBe(true);
    await save();
    expect(saved().trigger).toMatchObject({
      schedule: { type: 'interval', every: 2, unit: 'hours' },
    });
    fireEvent.click(page.getByRole('radio', { name: 'Minutes' }));
    expect(page.queryByRole('button', { name: '2 hours', pressed: true })).toBeNull();
  });

  test('puts a variable where the caret is', async () => {
    const { page } = openBuilder(rule({ action: { type: 'prompt', prompt: 'Look at now.' } }));
    fireEvent.click(page.getByRole('tab', { name: 'Prompt' }));
    await settle();
    const field = page.getByRole('textbox', { name: 'Prompt' }) as HTMLTextAreaElement;
    field.setSelectionRange(8, 8);
    fireEvent.click(page.getByRole('button', { name: 'Insert' }));
    await settle();
    fireEvent.click(within(document.body).getByRole('menuitem', { name: /^Branch/ }));
    await settle();
    expect(field.value).toBe('Look at {{git.branch}}now.');
    expect(field.selectionStart).toBe(22);
  });

  test('chooses agents by name and saves their id', async () => {
    const { page, choose, save, saved } = openBuilder();
    fireEvent.click(page.getByRole('tab', { name: 'Where' }));
    await settle();
    await choose('^Agent', /Code reviewer/);
    expect(page.getByRole('combobox', { name: /^Agent/ }).textContent).toContain('Code reviewer');
    await save();
    expect(saved().target.agentAssignment).toMatchObject({
      type: 'settings_agent',
      agentId: REVIEWER.id,
    });
  });

  test('another project clears the session in the form', async () => {
    const { page, choose, save, calls } = openBuilder(
      rule({
        target: {
          ...draft().target,
          sessionTarget: { type: 'existing_session', threadId: THREAD },
          workspaceMode: 'workspace',
        },
      }),
    );
    fireEvent.click(page.getByRole('tab', { name: 'Where' }));
    await settle();
    const session = () => page.getByRole('combobox', { name: /session/i });
    expect(session().textContent).toContain('Daily triage');
    fireEvent.click(page.getByRole('button', { name: 'New' }));
    expect(page.getByText('Each run adds a session to the list.')).toBeTruthy();
    fireEvent.click(page.getByRole('button', { name: 'Existing' }));
    expect(session().textContent).toContain('Daily triage');
    await choose('Project', 'portfolio');
    expect(session().textContent).toContain('Choose a session');
    await save();
    expect(page.getByText('Choose a session.')).toBeTruthy();
    expect(calls.some((call) => call.method === 'automations.upsert')).toBe(false);
  });

  test('never shows an id, and names what was deleted', async () => {
    const lost = rule(
      {
        target: {
          projectScope: { type: 'pinned', projectId: PROJECT },
          sessionTarget: { type: 'existing_session', threadId: 'thread-gone' },
          agentAssignment: { type: 'settings_agent', agentId: 'agent-gone' },
          workspaceMode: 'workspace',
        },
      },
      { sessionTitle: 'Issue triage', agentName: 'Triager', missing: ['session', 'agent'] },
    );
    const bench = automationsBench({ rules: [lost], runs: [runOf(lost.id)] });
    bench.store.openRule(lost);
    const page = render(() =>
      bench.provide(() => (
        <>
          <AutomationsDrawer />
          <AutomationBuilder />
        </>
      )),
    );
    await settle();
    expect(page.getByText('Session deleted')).toBeTruthy();
    fireEvent.click(page.getByRole('tab', { name: 'Where' }));
    await settle();
    expect(page.getByRole('combobox', { name: /session/i }).textContent).toContain(
      'Deleted session: “Issue triage”',
    );
    expect(page.getByRole('combobox', { name: /^Agent/ }).textContent).toContain(
      'Deleted agent: “Triager”',
    );
    fireEvent.click(page.getByRole('button', { name: /^Morning review/ }));
    await settle();
    const text = page.container.textContent ?? '';
    for (const id of [PROJECT, 'thread-gone', 'agent-gone', THREAD, lost.id]) {
      expect(text).not.toContain(id);
    }
  });

  test('a new automation is named after what starts it', async () => {
    const bench = automationsBench();
    bench.store.openNew(PROJECT);
    const page = render(() => bench.provide(() => <AutomationBuilder />));
    fireEvent.click(page.getByRole('button', { name: 'Create' }));
    await settle();
    expect(page.getByRole('tab', { name: 'Prompt' }).getAttribute('aria-selected')).toBe('true');
    expect(page.getByText('Write what the agent should do.')).toBeTruthy();
    fireEvent.input(page.getByRole('textbox', { name: 'Prompt' }), { target: { value: 'Hi' } });
    fireEvent.click(page.getByRole('button', { name: 'Create' }));
    await settle();
    expect(bench.store.list().map((view) => view.name)).toEqual(['Every day at 09:00']);
    expect(page.getByText('Saved')).toBeTruthy();
    expect(page.getByRole('button', { name: 'Save' })).toBeTruthy();
  });

  test('says what went wrong and keeps what was typed', async () => {
    const { page, save } = openBuilder(rule(), {
      fail: ({ method }) =>
        method === 'automations.upsert' ? new AppCallError('unreachable') : null,
    });
    fireEvent.click(page.getByRole('tab', { name: 'Prompt' }));
    await settle();
    fireEvent.input(page.getByRole('textbox', { name: 'Prompt' }), { target: { value: 'New' } });
    await save();
    expect(page.getByRole('alert').textContent).toContain('unreachable');
    expect((page.getByRole('textbox', { name: 'Prompt' }) as HTMLTextAreaElement).value).toBe(
      'New',
    );
  });

  test('goes back to the agent’s model with the button in the row', async () => {
    const model = { harnessId: 'codex', providerId: null, modelId: 'gpt', effort: 'high' } as const;
    const { page, save, saved } = openBuilder(rule({ target: { ...draft().target, model } }));
    fireEvent.click(page.getByRole('tab', { name: 'Where' }));
    await settle();
    fireEvent.click(page.getByRole('button', { name: 'Back to the agent’s model' }));
    await settle();
    expect(page.queryByRole('button', { name: 'Back to the agent’s model' })).toBeNull();
    await save();
    expect(saved().target.model ?? null).toBeNull();
  });

  test('full access and commands carry a warning', async () => {
    const { page } = openBuilder();
    fireEvent.click(page.getByRole('tab', { name: /Advanced/ }));
    await settle();
    fireEvent.click(page.getByRole('button', { name: 'Full' }));
    expect(page.getByText(/without asking, also while you are away/)).toBeTruthy();
    fireEvent.click(page.getByRole('button', { name: 'Command' }));
    expect(page.getByText(/This command runs on your computer/)).toBeTruthy();
    expect(page.queryByRole('combobox', { name: /^Agent/ })).toBeNull();
  });
});

describe('AutomationsDrawer', () => {
  const mount = async (options: Parameters<typeof automationsBench>[0]) => {
    const bench = automationsBench(options);
    const page = render(() =>
      bench.provide(() => (
        <>
          <AutomationsHeaderActions />
          <AutomationsDrawer />
        </>
      )),
    );
    await settle();
    return { ...bench, page };
  };

  test('says how many hours are left, and keeps a run as a session', async () => {
    const view = rule();
    const run = runOf(view.id);
    const { page, calls, opened, builderShown } = await mount({ rules: [view], runs: [run] });
    expect(page.getByText('in 3 hours')).toBeTruthy();
    fireEvent.click(page.getByRole('button', { name: /^Morning review/ }));
    await settle();
    expect(builderShown()).toBe(1);
    expect(page.getByText('Finished in 2 min')).toBeTruthy();
    fireEvent.click(page.getByRole('button', { name: 'Open' }));
    expect(opened).toEqual([THREAD]);
    fireEvent.click(page.getByRole('button', { name: 'Keep as session' }));
    await settle();
    expect(calls.at(-1)).toEqual({
      method: 'automations.promoteRun',
      params: { runId: run.id },
    });
    expect(page.queryByRole('button', { name: 'Keep as session' })).toBeNull();
  });

  test('runs a rule now and shows the run', async () => {
    const view = rule();
    const { page, emit } = await mount({ rules: [view] });
    fireEvent.click(page.getByRole('button', { name: 'Run Morning review now' }));
    await settle();
    expect(page.getByText('Running')).toBeTruthy();
    emit('automations.run', {
      run: runOf(view.id, { status: 'skipped', reason: 'session_not_found', session: null }),
    });
    await settle();
    expect(page.getByText('Skipped: its session was deleted')).toBeTruthy();
  });

  test('switches one off, and pauses and resumes all', async () => {
    const view = rule();
    const { page, calls } = await mount({ rules: [view], pausedBy: 'dev_instance' });
    const banner = page.getByRole('alert');
    expect(banner.textContent).toContain('development copy');
    fireEvent.click(within(banner).getByRole('button', { name: 'Resume all' }));
    await settle();
    expect(page.queryByRole('alert')).toBeNull();
    fireEvent.click(page.getByRole('switch', { name: 'Morning review' }));
    await settle();
    expect(calls.at(-1)).toEqual({
      method: 'automations.toggle',
      params: { id: view.id, enabled: false },
    });
    expect(page.getByText('Off')).toBeTruthy();
  });
});

describe('AutomationProposalCard', () => {
  const mount = async (
    entry = proposal(),
    options: Parameters<typeof automationsBench>[0] = {},
  ) => {
    const bench = automationsBench({ proposals: [entry], ...options });
    const page = render(() =>
      bench.provide(() => (
        <>
          <AutomationProposals threadId={THREAD} turnId="turn-1" />
          <AutomationBuilder />
        </>
      )),
    );
    await settle();
    return { ...bench, page, card: () => within(page.getByRole('article')) };
  };

  test('says what would happen, and approves it', async () => {
    const entry = proposal({
      rule: draft({
        name: 'Weekly dependency check',
        conditions: { matchMode: 'all', predicates: [{ type: 'only_when_idle' }] },
      }),
    });
    const { page, card, calls } = await mount(entry);
    const text = page.getByRole('article').textContent ?? '';
    for (const part of [
      'New automation',
      'You asked for a weekly check.',
      'Weekdays at 09:00',
      'usagii · Temporary session · Build',
      'Read only',
      'Only when idle',
      'Review the commits on {{git.branch}}.',
    ]) {
      expect(text).toContain(part);
    }
    expect(text).not.toContain(PROJECT);
    fireEvent.click(card().getByRole('button', { name: 'Approve and turn on' }));
    await settle();
    expect(calls.at(-1)).toEqual({
      method: 'automations.resolveProposal',
      params: { id: entry.id, decision: 'approve' },
    });
    expect(page.getByText('You approved “Weekly dependency check”.')).toBeTruthy();
    expect(page.queryByRole('article')).toBeNull();
  });

  test('shows the command and warns about it', async () => {
    const { card } = await mount(
      proposal({
        rule: draft({ action: { type: 'shell', command: 'bun test --changed' } }),
        warnings: ['shell'],
      }),
    );
    expect(card().getByText('bun test --changed').tagName).toBe('CODE');
    expect(card().getByRole('alert').textContent).toContain('without asking');
  });

  test('Edit opens the same rule, and saving it approves the changed one', async () => {
    const { page, card, calls } = await mount();
    fireEvent.click(card().getByRole('button', { name: 'Edit' }));
    await settle();
    const name = page.getByRole('textbox', { name: 'Name' }) as HTMLInputElement;
    expect(name.value).toBe('Weekly dependency check');
    expect(page.getByText('Suggested by an agent. Saving approves it.')).toBeTruthy();
    fireEvent.input(name, { target: { value: 'Dependencies' } });
    fireEvent.click(page.getByRole('button', { name: 'Create' }));
    await settle();
    expect(calls.at(-1)).toMatchObject({
      method: 'automations.resolveProposal',
      params: { decision: 'approve', rule: { name: 'Dependencies' } },
    });
    expect(page.getByText('You approved “Dependencies”.')).toBeTruthy();
  });

  test('explains a proposal that is out of date', async () => {
    const { card } = await mount(proposal(), {
      fail: ({ method }) =>
        method === 'automations.resolveProposal' ? new AppCallError('outdated') : null,
    });
    fireEvent.click(card().getByRole('button', { name: 'Approve and turn on' }));
    await settle();
    expect(card().getByRole('alert').textContent).toContain('changed after the agent looked at it');
  });
});

describe('Automations sidebar extension', () => {
  test('clicking the selected rule in AutomationsDrawer collapses the extending builder', async () => {
    const view = rule();
    const bench = automationsBench({ rules: [view] });
    const page = render(() => bench.provide(() => <AutomationsDrawer />));
    await settle();
    const row = page.getByRole('button', { name: new RegExp(`^${view.name}`) });
    fireEvent.click(row);
    await settle();
    expect(bench.store.editor()?.id).toBe(view.id);
    expect(row.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(row);
    await settle();
    expect(bench.store.editor()).toBeNull();
    expect(row.getAttribute('aria-expanded')).toBe('false');
  });

  test('a row says when, what starts it and where, and never its own name twice', async () => {
    const named = rule();
    const starts = 'Weekdays at 09:00';
    const bench = automationsBench({ rules: [named, { ...named, id: 'plain', name: starts }] });
    const page = render(() => bench.provide(() => <AutomationsDrawer />));
    await settle();
    const lines = [...page.container.querySelectorAll('.ura-auto-line')].map((e) => e.textContent);
    expect(lines[0]).toContain(starts);
    expect(lines[1]).not.toContain(starts);
    expect(lines[1]).toContain('usagii');
  });

  test('with the wing out, the canvas reserves the width of everything left of the chat', () => {
    const css = readStyles();
    expect(css).toMatch(
      /\[data-workspace-canvas\]:has\(\[data-secondary-drawer-detail="true"\]\) \{\s*--ura-canvas-basis: max-content;/,
    );
    expect(css).toMatch(
      /:has\(\[data-secondary-drawer-detail="true"\]\) > main \{\s*contain: inline-size;/,
    );
  });

  test('SecondaryDrawerHost mounts and toggles its extending detail wing', () => {
    const registry = createDrawerRegistry([
      {
        id: 'automation',
        label: 'Automations',
        order: 1,
        icon: () => <span />,
        component: () => <div>List</div>,
      },
    ]);
    const [open, setOpen] = createSignal(true);
    const [detailOpen, setDetailOpen] = createSignal(false);
    const { container } = render(() => (
      <SecondaryDrawerHost
        open={open()}
        activeDrawerId="automation"
        registry={registry}
        detail={() => <div data-testid="wing">Builder wing</div>}
        detailOpen={detailOpen()}
        detailAriaLabel="Automations"
        onClose={() => setOpen(false)}
      />
    ));
    expect(container.querySelector('[data-secondary-drawer-detail]')).toBeNull();
    setDetailOpen(true);
    flush();
    const wing = container.querySelector('[data-secondary-drawer-detail="true"]');
    expect(wing).not.toBeNull();
    expect(wing?.getAttribute('aria-hidden')).toBeNull();
    // Only the edge beside the chat is drawn: without the reset, a border style alone makes the others 3px.
    expect(wing?.classList.contains('border-0')).toBe(true);
    expect(wing?.classList.contains('border-r')).toBe(true);
    setDetailOpen(false);
    flush();
    expect(wing?.getAttribute('aria-hidden')).toBe('true');
  });
});
