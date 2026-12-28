import {
  type AccountUsage,
  AUTOMATION_SCHEDULE_ERRORS,
  type AutomationList,
  type AutomationRule,
  type AutomationRun,
  checkSchedule,
  nextRunsOf,
  PROTOCOL_VERSION,
  type ProjectRecord,
} from '@usagii/shared';
import { readEnvWithLegacy } from '../adapters/env-access';
import { AutomationAgentService } from '../automations/agent-service';
import { AutomationExecutor } from '../automations/automation-executor';
import { systemClock } from '../automations/schedule-runner';
import { type AutomationRules, AutomationService } from '../automations/service';
import type { RepositoryState } from '../automations/surroundings';
import { AutomationTargets, type SessionSettings } from '../automations/targets';
import { AutomationTriggers } from '../automations/triggers';
import { createRunWorktrees } from '../automations/worktrees';
import type { WorktreeBinding } from '../db/acp-store';
import type { ThreadOpsStore } from '../db/thread-ops-store';
import { WorktreeManager } from '../git/worktree-manager';
import { createProcessRunnerExec } from '../orchestrator/auto-verify';
import { createPsychoscriptVm, type PsychoscriptVm } from '../script/vm';
import type { AppFeatureContext, AppFeatureHandle } from './features';
import { projectFolder } from './project-overrides';
import { AppError, type AppRouter } from './router';

/** The least any limit has left, or null when nothing is read. An account without limits can't run out. */
export function quotaRemaining(
  accounts: readonly AccountUsage[],
  accountId?: string,
): number | null {
  const used = accounts
    .filter(({ id }) => accountId === undefined || id === accountId)
    .flatMap(({ short, weekly, monthly }) => [short, weekly, monthly])
    .flatMap((window) => (window ? [window.usedPct] : []));
  return used.length > 0 ? 100 - Math.max(...used) : null;
}

type Views = Pick<AutomationTargets, 'view' | 'viewRuns' | 'promote'>;

const viewList = async (views: Views, rules: AutomationRules): Promise<AutomationList> => ({
  ...rules,
  automations: await views.view(rules.automations),
});

/** The app channel in front of an `AutomationService`. Calls wait until its rules are loaded. */
export function attachAutomations(
  router: AppRouter,
  service: AutomationService,
  ready: Promise<void>,
  agents: Pick<AutomationAgentService, 'listProposals' | 'resolve'>,
  views: Views,
): void {
  const one = async (rule: AutomationRule) => {
    const [view] = await views.view([rule]);
    if (!view) throw new AppError('not_found');
    return view;
  };
  const oneRun = async (run: AutomationRun | null) =>
    run ? ((await views.viewRuns([run]))[0] ?? null) : null;
  router.handle('automations.list', async () => {
    await ready;
    return viewList(views, service.list());
  });
  router.handle('automations.upsert', async ({ id, rule }) => {
    await ready;
    return { automation: await one(await service.save(rule, id)) };
  });
  router.handle('automations.delete', async ({ id }) => {
    await ready;
    await service.remove(id);
    return {};
  });
  router.handle('automations.toggle', async ({ id, enabled }) => {
    await ready;
    return { automation: await one(await service.toggle(id, enabled)) };
  });
  router.handle('automations.pauseAll', async ({ paused }) => {
    await ready;
    await service.pauseAll(paused);
    return { pausedBy: service.list().pausedBy };
  });
  router.handle('automations.runNow', async ({ id, dryRun }) => {
    await ready;
    const result = await service.fire(id, { trigger: 'manual' }, dryRun);
    return { ...result, run: await oneRun(result.run) };
  });
  router.handle('automations.listRuns', async ({ id, limit }) => {
    await ready;
    return { runs: await views.viewRuns(await service.listRuns(id, limit ?? 20)) };
  });
  router.handle('automations.promoteRun', async ({ runId }) => {
    await ready;
    const run = await views.promote(runId);
    router.emit('automations.run', { run });
    return { run };
  });
  router.handle('automations.listProposals', async ({ threadId }) => {
    await ready;
    return { proposals: await agents.listProposals(threadId) };
  });
  router.handle('automations.resolveProposal', async ({ id, decision, rule }) => {
    await ready;
    const { proposal, automation } = await agents.resolve(id, decision, rule);
    return { proposal, automation: automation && (await one(automation)) };
  });
  router.handle('automations.previewSchedule', ({ schedule, timezone, count }) => {
    const problem = checkSchedule(schedule, timezone);
    return {
      nextRuns: problem ? [] : nextRunsOf(schedule, timezone, count ?? 3, Date.now()),
      problem: problem ? AUTOMATION_SCHEDULE_ERRORS[problem] : null,
    };
  });
}

/** Rules that start work by themselves. */
export function registerAutomationsFeature(ctx: AppFeatureContext): AppFeatureHandle {
  const { router, settings, worker, chat, workspace } = ctx;
  let vm: PsychoscriptVm | undefined;
  const projects = () => worker.projectOp<ProjectRecord[]>('listProjects', undefined);
  const lastSettings = async (threadId: string): Promise<SessionSettings | null> => {
    const thread = { principalId: ctx.principalId, threadId };
    const turnId = await worker.threadOp<string | null>('getLatestTurnId', thread);
    if (!turnId) return null;
    const last = await worker.threadOp<ReturnType<ThreadOpsStore['getTurnPromptMeta']>>(
      'getTurnPromptMeta',
      { ...thread, turnId },
    );
    const { presetId, harnessId, providerId, modelId, effort } = last;
    const choice = harnessId
      ? { harnessId, providerId, modelId, effort: effort ?? ('default' as const) }
      : null;
    return { presetId, choice };
  };
  const targets = new AutomationTargets({
    worker,
    principalId: ctx.principalId,
    projects,
    agents: () => settings.get('agents'),
    projectAgents: (rootPath) => ctx.projectOverrides.get(rootPath),
    lastSettings,
    defaultHarnessId: () =>
      ctx.registry.list().find(({ certification }) => certification.state === 'available')
        ?.harnessId,
  });
  // One after the other, so the state sent last is the newest.
  let sending: Promise<unknown> = Promise.resolve();
  const send = (emit: () => Promise<void>): void => {
    sending = sending.then(emit).catch((error: unknown) => {
      console.error(
        `automations: not announced: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  };
  const executor = new AutomationExecutor({
    chat,
    worktrees: createRunWorktrees(workspace, new WorktreeManager()),
    targets,
    exec: createProcessRunnerExec(ctx.processRunner),
    vm: () => {
      vm ??= createPsychoscriptVm();
      return vm;
    },
    projectEnv: (root) => ctx.projectOverrides.env(root),
    saveOrigin: async (threadId, origin) => {
      await worker.automationOp('putOrigin', { threadId, ...origin });
    },
  });
  const service = new AutomationService({
    worker,
    clock: systemClock,
    executor,
    activeTurns: () => chat.activeTurnCount(),
    // `usage.list` answers from the readings it holds; it never asks a vendor.
    quotaRemainingPct: async () => {
      const { accounts } = await router.call('usage.list', {});
      return (accountId) => quotaRemaining(accounts, accountId);
    },
    project: (projectId) => worker.projectOp<ProjectRecord | null>('getProject', { projectId }),
    snapshot: (rule) => targets.snapshot(rule),
    repository: async ({ rootPath, distro }): Promise<RepositoryState | null> => {
      const reply = await workspace.handleCommand({
        v: PROTOCOL_VERSION,
        id: `automation-${crypto.randomUUID()}`,
        type: 'git.status',
        payload: { repoPath: rootPath, ...(distro ? { distro } : {}) },
      });
      if (reply.type !== 'git.status.result') return null;
      const { branch, headOid, entries } = reply.payload;
      return { branch, headSha: headOid, files: entries.map(({ path }) => path) };
    },
    threadTitle: async (threadId) => (await chat.describeThread(threadId)).title,
    paused: {
      get: async () => (await settings.get('automations')).paused,
      set: async (paused) => {
        await settings.patch('automations', { paused });
      },
    },
    devInstance: readEnvWithLegacy('USAGII_DISABLE_AUTOMATIONS') === '1',
    onChanged: (rules) => {
      send(async () => router.emit('automations.changed', await viewList(targets, rules)));
      rulesChanged();
    },
    onRun: (run) =>
      send(async () => {
        const [view] = await targets.viewRuns([run]);
        if (view) router.emit('automations.run', { run: view });
      }),
    onSettled: (project) => triggers.runEnded(project),
  });
  const projectOfThread = async (threadId: string): Promise<ProjectRecord | null> => {
    const binding = await worker.acpOp<WorktreeBinding | null>('getThreadWorktree', { threadId });
    if (!binding) return null;
    const folder = projectFolder(binding.rootPath, binding.distro);
    const owner = await ctx.projectOverrides.owner(folder);
    const project = (await projects()).find(
      ({ rootPath, distro }) => rootPath === owner || projectFolder(rootPath, distro) === owner,
    );
    const { rootPath, envKind, distro } = binding;
    return project ? { ...project, rootPath, envKind, distro } : null;
  };
  const triggers = new AutomationTriggers({
    service,
    chat,
    subagents: ctx.subagents,
    projects,
    folderOf: ({ rootPath, distro }) => projectFolder(rootPath, distro),
    projectOfThread,
    updated: async () => (await router.call('updates.info', {})).updatedFrom !== undefined,
  });
  let disposed = false;
  const rulesChanged = (): void => {
    if (disposed) return;
    void triggers.rulesChanged().catch(() => undefined);
  };
  const stopFocus = ctx.host.onNotice('window.focus', ({ focused }) => {
    if (focused !== true) return;
    service.wake();
    void triggers.focused().catch(() => undefined);
  });
  const stopGit = workspace.observeGit((repoPath, distro) => {
    void triggers.gitCommand(projectFolder(repoPath, distro)).catch(() => undefined);
  });
  triggers.attach();
  const started = service.start();
  void started
    .then(async () => {
      if (disposed) return;
      rulesChanged();
      await triggers.started();
    })
    .catch((error: unknown) => {
      console.error(
        `usagii-engine: automations did not start: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  const agents = new AutomationAgentService({
    service,
    worker,
    projectOfThread,
    projects,
    targets,
    harnessIds: () => ctx.registry.list().map(({ harnessId }) => harnessId),
    now: Date.now,
    onEvents: (events) => router.emit('automations.proposals', { events }),
  });
  chat.attachAutomations(agents);
  attachAutomations(router, service, started, agents, targets);
  return {
    async dispose() {
      disposed = true;
      stopFocus();
      stopGit();
      triggers.dispose();
      agents.dispose();
      await started.catch(() => undefined);
      await service.dispose();
    },
  };
}
