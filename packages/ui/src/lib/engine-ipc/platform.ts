import type { EngineTransport, PayloadOf } from './transport';

export interface ParallelSessionIpc {
  listParallel(): Promise<PayloadOf<'parallel.list.result'>>;
  fanoutParallel(input: PayloadOf<'parallel.fanout'>): Promise<PayloadOf<'parallel.fanout.result'>>;
  recordParallelCandidate(
    input: PayloadOf<'parallel.candidate.record'>,
  ): Promise<PayloadOf<'parallel.candidate.result'>>;
  generateWalkthrough(
    input: PayloadOf<'walkthrough.generate'>,
  ): Promise<PayloadOf<'walkthrough.result'>>;
  startFusion(input: PayloadOf<'fusion.start'>): Promise<PayloadOf<'fusion.result'>>;
  resolveFusion(input: PayloadOf<'fusion.resolve'>): Promise<PayloadOf<'fusion.result'>>;
  upsertForgeGrant(
    input: PayloadOf<'forge.grant.upsert'>,
  ): Promise<PayloadOf<'forge.grant.result'>>;
  runForgeAction(input: PayloadOf<'forge.action.run'>): Promise<PayloadOf<'forge.action.result'>>;
}

export interface ExtensibilitySessionIpc {
  listExtensibility(): Promise<PayloadOf<'extensibility.list.result'>>;
  upsertComputerUseGrant(
    input: PayloadOf<'computer_use.grant.upsert'>,
  ): Promise<PayloadOf<'computer_use.grant.result'>>;
  previewComputerUseAction(
    input: PayloadOf<'computer_use.action.preview'>,
  ): Promise<PayloadOf<'computer_use.action.result'>>;
  abortComputerUse(reason: string): Promise<PayloadOf<'computer_use.action.result'>>;
  createVaultRequest(
    input: PayloadOf<'vault.request.create'>,
  ): Promise<PayloadOf<'vault.request.result'>>;
  revokeVaultRequest(handleId: string): Promise<PayloadOf<'vault.request.result'>>;
  upsertMcpServer(input: PayloadOf<'mcp.server.upsert'>): Promise<PayloadOf<'mcp.server.result'>>;
  registerPlugin(input: PayloadOf<'plugin.register'>): Promise<PayloadOf<'plugin.result'>>;
  runPluginBlockAction(
    input: PayloadOf<'plugin.block.action'>,
  ): Promise<PayloadOf<'plugin.result'>>;
}

export interface AutomationSessionIpc {
  listAutomation(): Promise<PayloadOf<'automation.list.result'>>;
  pairClient(input: PayloadOf<'paired.client.pair'>): Promise<PayloadOf<'paired.client.result'>>;
  revokeClient(clientId: string): Promise<PayloadOf<'paired.client.result'>>;
  sendPairedCommand(
    input: PayloadOf<'paired.client.command'>,
  ): Promise<PayloadOf<'paired.client.command.result'>>;
  createWorkerLease(
    input: PayloadOf<'remote.worker.lease.create'>,
  ): Promise<PayloadOf<'remote.worker.result'>>;
  reconcileWorkerLease(
    input: PayloadOf<'remote.worker.reconcile'>,
  ): Promise<PayloadOf<'remote.worker.result'>>;
  upsertWorkflow(input: PayloadOf<'workflow.upsert'>): Promise<PayloadOf<'workflow.result'>>;
  startWorkflowRun(input: PayloadOf<'workflow.run.start'>): Promise<PayloadOf<'workflow.result'>>;
  upsertSchedule(input: PayloadOf<'schedule.upsert'>): Promise<PayloadOf<'schedule.result'>>;
  evaluateSchedules(input: PayloadOf<'schedule.evaluate'>): Promise<PayloadOf<'schedule.result'>>;
  upsertBridgeBinding(
    input: PayloadOf<'bridge.binding.upsert'>,
  ): Promise<PayloadOf<'bridge.result'>>;
  dispatchBridgeCommand(
    input: PayloadOf<'bridge.command.dispatch'>,
  ): Promise<PayloadOf<'bridge.result'>>;
}

export interface QualificationSessionIpc {
  getQualificationStatus(): Promise<PayloadOf<'qualification.status.result'>>;
  createBackup(input: PayloadOf<'backup.create'>): Promise<PayloadOf<'backup.create.result'>>;
  restoreBackup(input: PayloadOf<'backup.restore'>): Promise<PayloadOf<'backup.restore.result'>>;
  runBenchmark(input: PayloadOf<'benchmark.run'>): Promise<PayloadOf<'benchmark.result'>>;
}

export type PlatformBundleIpc = ParallelSessionIpc &
  ExtensibilitySessionIpc &
  AutomationSessionIpc &
  QualificationSessionIpc;

export function createPlatformIpc(transport: EngineTransport): PlatformBundleIpc {
  const { request } = transport;

  return {
    listParallel(): Promise<PayloadOf<'parallel.list.result'>> {
      return request('parallel.list', {}, 'parallel.list.result');
    },

    fanoutParallel(
      input: PayloadOf<'parallel.fanout'>,
    ): Promise<PayloadOf<'parallel.fanout.result'>> {
      return request('parallel.fanout', input, 'parallel.fanout.result');
    },

    recordParallelCandidate(
      input: PayloadOf<'parallel.candidate.record'>,
    ): Promise<PayloadOf<'parallel.candidate.result'>> {
      return request('parallel.candidate.record', input, 'parallel.candidate.result');
    },

    generateWalkthrough(
      input: PayloadOf<'walkthrough.generate'>,
    ): Promise<PayloadOf<'walkthrough.result'>> {
      return request('walkthrough.generate', input, 'walkthrough.result');
    },

    startFusion(input: PayloadOf<'fusion.start'>): Promise<PayloadOf<'fusion.result'>> {
      return request('fusion.start', input, 'fusion.result');
    },

    resolveFusion(input: PayloadOf<'fusion.resolve'>): Promise<PayloadOf<'fusion.result'>> {
      return request('fusion.resolve', input, 'fusion.result');
    },

    upsertForgeGrant(
      input: PayloadOf<'forge.grant.upsert'>,
    ): Promise<PayloadOf<'forge.grant.result'>> {
      return request('forge.grant.upsert', input, 'forge.grant.result');
    },

    runForgeAction(
      input: PayloadOf<'forge.action.run'>,
    ): Promise<PayloadOf<'forge.action.result'>> {
      return request('forge.action.run', input, 'forge.action.result');
    },

    listExtensibility(): Promise<PayloadOf<'extensibility.list.result'>> {
      return request('extensibility.list', {}, 'extensibility.list.result');
    },

    upsertComputerUseGrant(
      input: PayloadOf<'computer_use.grant.upsert'>,
    ): Promise<PayloadOf<'computer_use.grant.result'>> {
      return request('computer_use.grant.upsert', input, 'computer_use.grant.result');
    },

    previewComputerUseAction(
      input: PayloadOf<'computer_use.action.preview'>,
    ): Promise<PayloadOf<'computer_use.action.result'>> {
      return request('computer_use.action.preview', input, 'computer_use.action.result');
    },

    abortComputerUse(reason: string): Promise<PayloadOf<'computer_use.action.result'>> {
      return request('computer_use.abort', { reason }, 'computer_use.action.result');
    },

    createVaultRequest(
      input: PayloadOf<'vault.request.create'>,
    ): Promise<PayloadOf<'vault.request.result'>> {
      return request('vault.request.create', input, 'vault.request.result');
    },

    revokeVaultRequest(handleId: string): Promise<PayloadOf<'vault.request.result'>> {
      return request('vault.request.revoke', { handleId }, 'vault.request.result');
    },

    upsertMcpServer(
      input: PayloadOf<'mcp.server.upsert'>,
    ): Promise<PayloadOf<'mcp.server.result'>> {
      return request('mcp.server.upsert', input, 'mcp.server.result');
    },

    registerPlugin(input: PayloadOf<'plugin.register'>): Promise<PayloadOf<'plugin.result'>> {
      return request('plugin.register', input, 'plugin.result');
    },

    runPluginBlockAction(
      input: PayloadOf<'plugin.block.action'>,
    ): Promise<PayloadOf<'plugin.result'>> {
      return request('plugin.block.action', input, 'plugin.result');
    },

    listAutomation(): Promise<PayloadOf<'automation.list.result'>> {
      return request('automation.list', {}, 'automation.list.result');
    },

    pairClient(input: PayloadOf<'paired.client.pair'>): Promise<PayloadOf<'paired.client.result'>> {
      return request('paired.client.pair', input, 'paired.client.result');
    },

    revokeClient(clientId: string): Promise<PayloadOf<'paired.client.result'>> {
      return request('paired.client.revoke', { clientId }, 'paired.client.result');
    },

    sendPairedCommand(
      input: PayloadOf<'paired.client.command'>,
    ): Promise<PayloadOf<'paired.client.command.result'>> {
      return request('paired.client.command', input, 'paired.client.command.result');
    },

    createWorkerLease(
      input: PayloadOf<'remote.worker.lease.create'>,
    ): Promise<PayloadOf<'remote.worker.result'>> {
      return request('remote.worker.lease.create', input, 'remote.worker.result');
    },

    reconcileWorkerLease(
      input: PayloadOf<'remote.worker.reconcile'>,
    ): Promise<PayloadOf<'remote.worker.result'>> {
      return request('remote.worker.reconcile', input, 'remote.worker.result');
    },

    upsertWorkflow(input: PayloadOf<'workflow.upsert'>): Promise<PayloadOf<'workflow.result'>> {
      return request('workflow.upsert', input, 'workflow.result');
    },

    startWorkflowRun(
      input: PayloadOf<'workflow.run.start'>,
    ): Promise<PayloadOf<'workflow.result'>> {
      return request('workflow.run.start', input, 'workflow.result');
    },

    upsertSchedule(input: PayloadOf<'schedule.upsert'>): Promise<PayloadOf<'schedule.result'>> {
      return request('schedule.upsert', input, 'schedule.result');
    },

    evaluateSchedules(
      input: PayloadOf<'schedule.evaluate'>,
    ): Promise<PayloadOf<'schedule.result'>> {
      return request('schedule.evaluate', input, 'schedule.result');
    },

    upsertBridgeBinding(
      input: PayloadOf<'bridge.binding.upsert'>,
    ): Promise<PayloadOf<'bridge.result'>> {
      return request('bridge.binding.upsert', input, 'bridge.result');
    },

    dispatchBridgeCommand(
      input: PayloadOf<'bridge.command.dispatch'>,
    ): Promise<PayloadOf<'bridge.result'>> {
      return request('bridge.command.dispatch', input, 'bridge.result');
    },

    getQualificationStatus(): Promise<PayloadOf<'qualification.status.result'>> {
      return request('qualification.status', {}, 'qualification.status.result');
    },

    createBackup(input: PayloadOf<'backup.create'>): Promise<PayloadOf<'backup.create.result'>> {
      return request('backup.create', input, 'backup.create.result');
    },

    restoreBackup(input: PayloadOf<'backup.restore'>): Promise<PayloadOf<'backup.restore.result'>> {
      return request('backup.restore', input, 'backup.restore.result');
    },

    runBenchmark(input: PayloadOf<'benchmark.run'>): Promise<PayloadOf<'benchmark.result'>> {
      return request('benchmark.run', input, 'benchmark.result');
    },
  };
}
