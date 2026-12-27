import type { JSX } from '@solidjs/web';
import {
  type Agent,
  type AutomationProposal,
  type AutomationRuleDraft,
  type AutomationRunView,
  type AutomationView,
  BUILTIN_AGENTS,
  defaultAutomationTarget,
  type ResolvedTarget,
} from '@usagii/shared';
import {
  AutomationsContext,
  type AutomationsHost,
  createAutomationsStore,
} from '../../src/features/automations/useAutomationsStore';
import { createI18n } from '../../src/i18n/catalog';
import type { AppRpc } from '../../src/lib/app-rpc';
import { type AppSettings, AppSettingsContext } from '../../src/lib/app-settings';
import { HarnessModelsContext } from '../../src/pages/settings/shared/HarnessModelField';
import { PrimitiveI18nProvider } from '../../src/primitives/shared';

export const PROJECT = '5a0c1f0e-1111-4c4c-8c4c-000000000001';
export const OTHER_PROJECT = '5a0c1f0e-1111-4c4c-8c4c-000000000002';
export const THREAD = 'thread-0f3b9c';
const NOW = Date.now();

export const REVIEWER: Agent = {
  ...(BUILTIN_AGENTS[0] as Agent),
  id: 'agent-7c1d',
  name: 'Code reviewer',
  note: 'Careful',
};

export const RESOLVED: ResolvedTarget = {
  projectName: 'usagii',
  sessionTitle: null,
  sessionUpdatedAt: null,
  agentName: 'Build',
  harnessId: 'codex',
  modelId: null,
  missing: [],
};

export const draft = (patch: Partial<AutomationRuleDraft> = {}): AutomationRuleDraft => ({
  name: 'Morning review',
  enabled: true,
  target: defaultAutomationTarget({ kind: 'schedule' }, PROJECT),
  trigger: {
    kind: 'schedule',
    schedule: { type: 'daily', time: '09:00', weekdaysOnly: true },
    timezone: new Intl.DateTimeFormat().resolvedOptions().timeZone,
  },
  conditions: { matchMode: 'all', predicates: [] },
  action: { type: 'prompt', prompt: 'Review the commits on {{git.branch}}.' },
  concurrencyPolicy: 'skip',
  ...patch,
});

export const rule = (
  patch: Partial<AutomationRuleDraft> = {},
  resolved: Partial<ResolvedTarget> = {},
  id: string = crypto.randomUUID(),
): AutomationView => ({
  ...draft(patch),
  id,
  createdAt: NOW,
  updatedAt: NOW,
  nextRunAt: NOW + 3 * 3_600_000,
  lastRunAt: null,
  resolved: { ...RESOLVED, ...resolved },
});

export const runOf = (
  automationId: string,
  patch: Partial<AutomationRunView> = {},
): AutomationRunView => ({
  id: crypto.randomUUID(),
  automationId,
  trigger: 'schedule',
  status: 'succeeded',
  conditions: [],
  threadId: THREAD,
  reason: null,
  output: null,
  target: null,
  startedAt: NOW - 3_600_000,
  finishedAt: NOW - 3_480_000,
  session: { title: 'Morning review', state: 'temporary' },
  ...patch,
});

export const proposal = (patch: Partial<AutomationProposal> = {}): AutomationProposal => ({
  id: crypto.randomUUID(),
  threadId: THREAD,
  turnId: 'turn-1',
  operation: 'create',
  automationId: null,
  reason: 'You asked for a weekly check.',
  rule: draft({ name: 'Weekly dependency check' }),
  before: null,
  resolved: RESOLVED,
  nextRuns: [NOW + 86_400_000],
  warnings: [],
  status: 'pending',
  createdAt: NOW,
  resolvedAt: null,
  ...patch,
});

const harnessModels = {
  session: {
    harnesses: () => [],
    harnessPicker: () => ({ order: [], hidden: [] }),
    isLocalFavorite: () => false,
    setLocalFavorite: () => undefined,
  },
  models: { registry: () => [], providers: () => [], planAccess: () => [] },
} as never;

const settings = {
  setting: () => ({
    value: () => ({ defaultId: 'builder', agents: [...BUILTIN_AGENTS, REVIEWER] }),
    ready: () => true,
    error: () => null,
  }),
} as unknown as AppSettings;

/** Every parameter a method here reads; each call sends the ones it needs. */
interface Params {
  readonly id: string;
  readonly rule: AutomationRuleDraft;
  readonly enabled: boolean;
  readonly paused: boolean;
  readonly dryRun: boolean;
  readonly runId: string;
  readonly threadId: string;
  readonly decision: 'approve' | 'dismiss';
}

interface Call {
  readonly method: string;
  readonly params: Partial<Params>;
}

/** The automation views' surroundings, with an engine that keeps rules, runs and proposals in memory. */
export function automationsBench(
  options: {
    readonly rules?: readonly AutomationView[];
    readonly runs?: readonly AutomationRunView[];
    readonly proposals?: readonly AutomationProposal[];
    readonly pausedBy?: 'user' | 'dev_instance' | null;
    readonly fail?: (call: Call) => Error | null;
  } = {},
) {
  let rules = [...(options.rules ?? [])];
  let runs = [...(options.runs ?? [])];
  const proposals = [...(options.proposals ?? [])];
  let pausedBy = options.pausedBy ?? null;
  const calls: Call[] = [];
  const topics = new Map<string, (data: never) => void>();
  const save = (id: string | undefined, saved: AutomationRuleDraft): AutomationView => {
    const view = rule(saved, {}, id);
    rules = id ? rules.map((entry) => (entry.id === id ? view : entry)) : [...rules, view];
    return view;
  };

  const answer = (method: string, params: Params): unknown => {
    switch (method) {
      case 'automations.list':
        return { automations: rules, pausedBy };
      case 'automations.upsert':
        return { automation: save(params.id, params.rule) };
      case 'automations.delete':
        rules = rules.filter((entry) => entry.id !== params.id);
        return {};
      case 'automations.toggle': {
        const found = rules.find((entry) => entry.id === params.id);
        return { automation: save(params.id, { ...draft(), ...found, enabled: params.enabled }) };
      }
      case 'automations.pauseAll':
        pausedBy = params.paused ? 'user' : null;
        return { pausedBy };
      case 'automations.runNow': {
        if (params.dryRun) return { passed: true, conditions: [], run: null };
        const run = runOf(params.id, { status: 'running', finishedAt: null });
        runs = [run, ...runs];
        return { passed: true, conditions: [], run };
      }
      case 'automations.listRuns':
        return { runs: runs.filter((run) => run.automationId === params.id) };
      case 'automations.promoteRun': {
        const run = runs.find((entry) => entry.id === params.runId);
        return { run: { ...run, session: { title: 'Morning review', state: 'session' } } };
      }
      case 'automations.listProposals':
        return { proposals: proposals.filter((entry) => entry.threadId === params.threadId) };
      case 'automations.resolveProposal': {
        const found = proposals.find((entry) => entry.id === params.id) as AutomationProposal;
        const approved = params.decision === 'approve';
        const chosen = ((params as Partial<Params>).rule ?? found.rule) as AutomationRuleDraft;
        return {
          proposal: {
            ...found,
            ...(approved ? { rule: chosen } : {}),
            status: approved ? 'approved' : 'dismissed',
            resolvedAt: NOW,
          },
          automation: approved ? save(undefined, chosen) : null,
        };
      }
      default:
        throw new Error(`unexpected ${method}`);
    }
  };
  const rpc = {
    call: async (method: string, params: Partial<Params> = {}) => {
      const call = { method, params };
      calls.push(call);
      const failure = options.fail?.(call);
      if (failure) throw failure;
      return structuredClone(answer(method, params as Params));
    },
    on: (topic: string, listener: (data: never) => void) => {
      topics.set(topic, listener);
      return () => topics.delete(topic);
    },
    onReconnect: () => () => undefined,
  } as unknown as AppRpc;

  const opened: string[] = [];
  let builderShown = 0;
  const host: AutomationsHost = {
    store: createAutomationsStore(rpc),
    models: harnessModels,
    projects: () => [
      { id: PROJECT, name: 'usagii' },
      { id: OTHER_PROJECT, name: 'portfolio' },
    ],
    currentProject: () => PROJECT,
    sessionsOf: (projectId) =>
      projectId === PROJECT
        ? [
            { id: THREAD, name: 'Daily triage', updatedAt: NOW - 7_200_000 },
            { id: 'thread-untitled', name: '', updatedAt: NOW - 3 * 86_400_000 },
          ]
        : [],
    openSession: (threadId) => opened.push(threadId),
    showBuilder: () => {
      builderShown += 1;
    },
    closeBuilder: () => undefined,
  };

  return {
    host,
    store: host.store,
    calls,
    opened,
    builderShown: () => builderShown,
    /** What the engine sends by itself. */
    emit: (topic: string, data: unknown) => topics.get(topic)?.(data as never),
    provide: (children: () => JSX.Element): JSX.Element => (
      <AppSettingsContext value={settings}>
        <HarnessModelsContext value={harnessModels}>
          <PrimitiveI18nProvider i18n={createI18n('en')}>
            <AutomationsContext value={host}>{children()}</AutomationsContext>
          </PrimitiveI18nProvider>
        </HarnessModelsContext>
      </AppSettingsContext>
    ),
  };
}
