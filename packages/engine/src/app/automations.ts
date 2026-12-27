import {
  type AccountUsage,
  AUTOMATION_SCHEDULE_ERRORS,
  checkSchedule,
  nextRunsOf,
  PROTOCOL_VERSION,
  type ProjectRecord,
} from '@usagii/shared';
import { readEnvWithLegacy } from '../adapters/env-access';
import { AutomationAgentService } from '../automations/agent-service';
import { AutomationExecutor } from '../automations/automation-executor';
import { systemClock } from '../automations/schedule-runner';
import { AutomationService, type RepositoryState } from '../automations/service';
import { AutomationTriggers } from '../automations/triggers';
import type { WorktreeBinding } from '../db/acp-store';
import { createProcessRunnerExec } from '../orchestrator/auto-verify';
import { createPsychoscriptVm, type PsychoscriptVm } from '../script/vm';
import type { AppFeatureContext, AppFeatureHandle } from './features';
import { projectFolder } from './project-overrides';
import type { AppRouter } from './router';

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

/** The app channel in front of an `AutomationService`. Calls wait until its rules are loaded. */
export function attachAutomations(
  router: AppRouter,
  service: AutomationService,
  ready: Promise<void>,
  agents: Pick<AutomationAgentService, 'listProposals' | 'resolve'>,
): void {
  router.handle('automations.list', async () => {
    await ready;
    return service.list();
  });
  router.handle('automations.upsert', async ({ id, rule }) => {
    await ready;
    return { automation: await service.save(rule, id) };
  });
  router.handle('automations.delete', async ({ id }) => {
    await ready;
    await service.remove(id);
    return {};
  });
  router.handle('automations.toggle', async ({ id, enabled }) => {
    await ready;
    return { automation: await service.toggle(id, enabled) };
  });
  router.handle('automations.pauseAll', async ({ paused }) => {
    await ready;
    await service.pauseAll(paused);
    return { pausedBy: service.list().pausedBy };
  });
  router.handle('automations.runNow', async ({ id, dryRun }) => {
    await ready;
    return service.fire(id, { trigger: 'manual' }, dryRun);
  });
<<<<<<< HEAD
  router.handle('automations.listRuns', async ({ id, limit }) => {
    await ready;
    return { runs: await service.listRuns(id, limit ?? 20) };
=======
  router.handle('automations.listRuns', async ({ id, limit }) => ({
    runs: await service.listRuns(id, limit ?? 20),
  }));
  router.handle('automations.listProposals', async ({ threadId }) => ({
    proposals: await agents.listProposals(threadId),
  }));
  router.handle('automations.resolveProposal', async ({ id, decision, rule }) => {
    await ready;
    return agents.resolve(id, decision, rule);
>>>>>>> 2b59361 (feat(engine): let agents propose automations)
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
  const executor = new AutomationExecutor({
    chat,
    workspace,
    exec: createProcessRunnerExec(ctx.processRunner),
    vm: () => {
      vm ??= createPsychoscriptVm();
      return vm;
    },
    defaultHarnessId: () =>
      ctx.registry.list().find(({ certification }) => certification.state === 'available')
        ?.harnessId,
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
    onChanged: (list) => {
      router.emit('automations.changed', list);
      rulesChanged();
    },
    onRun: (run) => router.emit('automations.run', { run }),
    onSettled: (project) => triggers.runEnded(project),
  });
  const projects = () => worker.projectOp<ProjectRecord[]>('listProjects', undefined);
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
    harnessIds: () => ctx.registry.list().map(({ harnessId }) => harnessId),
    now: Date.now,
    onEvents: (events) => router.emit('automations.proposals', { events }),
  });
  chat.attachAutomations(agents);
  attachAutomations(router, service, started, agents);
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
