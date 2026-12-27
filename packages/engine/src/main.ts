import { Database } from 'bun:sqlite';
import { delimiter, dirname, join } from 'node:path';
import type { ProjectRecord } from '@usagii/shared';
import { DEFAULT_PROFILE_ID } from '@usagii/shared';
import { checkHarnessesAtStart } from './acp/custom-harnesses';
import { HarnessModels } from './acp/harness-models';
import { rememberAcpAnswers } from './acp/probe';
import { HarnessRegistry } from './acp/registry';
import { WslHarnesses } from './acp/wsl-harnesses';
import { readEnv, readEnvWithLegacy } from './adapters/env-access';
import type { ActionArbitrator } from './ahp/arbitrator';
import { arbitratorLifecycle } from './ahp/engine-runtime';
import { type AhpService, startAhpService } from './ahp/service';
import { applyPendingRestore } from './app/backup';
import { installEngineLog } from './app/engine-log';
import { registerAppFeatures } from './app/features';
import { HostBridge } from './app/host';
import { ProjectOverridesService } from './app/project-overrides';
import { AppRouter } from './app/router';
import { EngineSecretStore } from './app/secrets';
import { AppSettingsService } from './app/settings';
import { SettingsTools } from './app/settings-tools';
import { DiskBlobStore } from './blobs/disk-store';
import { AgentBrowserFallback } from './browser/agent-browser-fallback';
import { createWorkerCacheBackend, LocalCache } from './cache/local-cache';
import { parseEngineArgs } from './cli-args';
import { ComputerUseService } from './computer-use/service';
import { ContextService } from './context/service';
import { createWorkerSubagentStore } from './db/subagent-store';
import { SqliteWorkerClient } from './db/worker-client';
import { DevServerManager } from './devserver/dev-server-manager';
import { HarnessInstaller } from './harness-install/installer';
import { ENGINE_VERSION } from './hello';
import { PrivateKeyPipeServer } from './ipc/private-key-server';
import { SkillsImportService } from './ipc/skills-import-service';
import { acquireEngineLock, EngineLockError } from './lock';
import { ExtensibilityService } from './m8/service';
import { AutomationService } from './m9/service';
import { QualificationService } from './m10/service';
import { MCP_RELAY_PIPE_SUFFIX, McpRelayServer, runMcpRelay } from './mcp/relay';
import { McpService } from './mcp/service';
import { runMcpSpawnBridge } from './orchestrator/mcp-spawn-bridge';
import { SUBAGENTS_ENV_OVERRIDE_VAR } from './orchestrator/subagent-gate';
import { SubagentOrchestrator } from './orchestrator/subagent-orchestrator';
import { ParallelFusionService } from './parallel/service';
import { EnginePipeServer } from './pipe-server';
import { BrowserAgentService } from './preview/browser-agent-service';
import { BrowserTabsService } from './preview/browser-tabs-service';
import { ProcessLedgerStore, ProcessRunner } from './process/process-runner';
import { useHarnessAccounts } from './profiles/harness-accounts';
import { ProfileCatalog } from './profiles/profile-catalog';
import { SharedSettings } from './profiles/shared-settings';
import { OPENROUTER_PROVIDER_ID, ProviderKeyStore } from './providers/key-store';
import { ModelFacts } from './providers/model-facts';
import { PlanAccessService } from './providers/plan-access';
import { ProviderRegistryService } from './providers/service';
import { PtyTerminalManager } from './pty/manager';
import { InlineShellRunner } from './shell/inline-shell-runner';
import { InlineShellService } from './shell/service';
import { createAppearanceService } from './theme/appearance-service';
import { prepareProfilePath, resolveProfilePath } from './theme/profile-path';
import { OptionalToolsService } from './tools/service';
import { DurableChatService } from './turns/durable-chat';
import { builtinAgent } from './turns/presets';
import { createWorkerLeaseClient } from './workers/lease-client';
import { WorkspaceService } from './workspace/service';

/** Exit code returned when another engine already holds the per-user lock (R3). */
export const EXIT_ALREADY_RUNNING = 42;

function sha256Hex(value: string): string {
  return new Bun.CryptoHasher('sha256').update(value).digest('hex');
}

async function main(): Promise<void> {
  const args = parseEngineArgs(process.argv.slice(2));
  if (args.version) {
    console.log(ENGINE_VERSION);
    return;
  }
  if (args.mcpSpawnBridge) {
    await runMcpSpawnBridge();
    return;
  }
  if (args.mcpRelay) {
    await runMcpRelay();
    return;
  }

  const pipeName = args.pipeName ?? readEnvWithLegacy('USAGII_PIPE_NAME');
  if (!pipeName) {
    console.error('usagii-engine: missing --pipe <name> (or USAGII_PIPE_NAME)');
    process.exit(2);
  }
  const lockName =
    args.lockName ??
    readEnvWithLegacy('USAGII_LOCK_NAME') ??
    `Local\\usagii-engine-${pipeName.replace(/[^a-zA-Z0-9_-]/g, '_')}`;

  let lock: ReturnType<typeof acquireEngineLock>;
  try {
    lock = acquireEngineLock(lockName);
  } catch (error) {
    if (error instanceof EngineLockError && error.code === 'already_running') {
      process.exit(EXIT_ALREADY_RUNNING);
    }
    console.error(
      `usagii-engine: lock failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  }

  let worker: SqliteWorkerClient | undefined;
  let server: EnginePipeServer | undefined;
  let privateServer: PrivateKeyPipeServer | undefined;
  let ahp: AhpService | undefined;
  let arbitrator: ActionArbitrator | undefined;
  let chat: DurableChatService | undefined;
  let subagentOrchestrator: SubagentOrchestrator | undefined;
  let workspace: WorkspaceService | undefined;
  let devServer: DevServerManager | undefined;
  let browserAgent: BrowserAgentService | undefined;
  let extensibility: ExtensibilityService | undefined;
  let inlineShell: InlineShellRunner | undefined;
  let appFeatures: ReturnType<typeof registerAppFeatures> | undefined;
  let profiles: ProfileCatalog | undefined;
  let shutdown: Promise<never> | undefined;
  const closeAndExit = async (code: number): Promise<never> => {
    try {
      try {
        if (code === 0) profiles?.endStart(false);
        await privateServer?.close();
        await ahp?.close();
        await server?.close();
        await subagentOrchestrator?.abortAll();
        await appFeatures?.dispose();
        await chat?.abortAll();
        await chat?.disposeMockPreviewServer();
        await extensibility?.abortAll('shutdown');
        await browserAgent?.dispose();
        await devServer?.dispose();
        await workspace?.disposeAll();
      } finally {
        chat?.clearAllKeys();
        extensibility?.dispose();
        inlineShell?.dispose();
        await worker?.close();
      }
    } catch (error) {
      console.error(
        `usagii-engine: shutdown failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      code = 1;
    } finally {
      lock.release();
    }
    process.exit(code);
  };
  const stop = (code: number): Promise<never> => (shutdown ??= closeAndExit(code));
  const onSignal = () => {
    void stop(0);
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  try {
    profiles = new ProfileCatalog(resolveProfilePath(args.profileDb));
    profiles.beginStart();
    const path = profiles.dbPath(profiles.openId);
    prepareProfilePath(path);
    void profiles.removeLeftovers();
    installEngineLog(join(dirname(path), 'logs'));
    const wasRestored = applyPendingRestore(path);
    worker = new SqliteWorkerClient();
    const opened = await worker.open(path);
    const allProfiles = profiles;
    const sharedSettings = new SharedSettings({
      worker,
      path: profiles.sharedSettingsPath,
      sessions: () => ({
        me: allProfiles.openId,
        profiles: allProfiles.list().map((profile) => profile.id),
        blobsDir: join(dirname(path), 'blobs'),
        sharedBlobsDir: allProfiles.sharedBlobsDir,
        legacySharedBlobsDir: join(allProfiles.sharedDir, 'blobs'),
      }),
      isDefault: profiles.openId === DEFAULT_PROFILE_ID,
    });
    // A restored backup brings its settings along; otherwise the shared ones are newer.
    if (profiles.list().length > 1) await sharedSettings.open(wasRestored ? 'give' : 'take');
    if (shutdown) return;

    const userHint = readEnv('USERNAME') ?? readEnv('USER') ?? pipeName;
    const principalId = `principal-${sha256Hex(userHint).slice(0, 24)}`;
    const profileId = `profile-${sha256Hex(path).slice(0, 24)}`;
    const blobStore = new DiskBlobStore(join(dirname(path), 'blobs'));
    const registry = new HarnessRegistry();
    const harnessInstaller = new HarnessInstaller({
      root: join(profiles.sharedDir, 'harnesses'),
      registry,
    });
    // Terminals, checks and chats all find Usagii's own copies here, before any other.
    process.env.PATH = `${harnessInstaller.binDir}${delimiter}${process.env.PATH ?? ''}`;
    useHarnessAccounts(profiles.openId, dirname(path));
    rememberAcpAnswers(join(profiles.sharedDir, 'harness-checks.json'));
    // Not awaited: it starts every installed CLI, and the slowest one would hold back the whole window.
    registry.waitFor(checkHarnessesAtStart(registry, worker));
    const harnessModels = new HarnessModels({
      registry,
      // Per profile: which models a harness offers depends on the account.
      file: join(dirname(path), 'harness-models.json'),
      cwd: join(dirname(path), 'harness-models'),
      facts: new ModelFacts({ file: join(profiles.sharedDir, 'model-facts.json') }),
    });
    void registry.checked().then(() => harnessModels.refresh());

    // One supervisor for every harness child; reap children orphaned by a previous crash first.
    const processRunner = new ProcessRunner({
      // Shared, so children left by a crash in one profile are found when another one opens.
      ledger: new ProcessLedgerStore(join(profiles.sharedDir, 'process-ledger.json')),
    });
    const orphansReaped = await processRunner.reapOrphans().catch(() => 0);
    if (orphansReaped > 0) {
      console.error(`usagii-engine: reaped ${orphansReaped} orphaned harness process(es)`);
    }

    const keyStore = new ProviderKeyStore();
    const localCache = new LocalCache({ backend: createWorkerCacheBackend(worker) });
    // One instance: Settings and the launch gate must agree on who is signed in.
    const planAccess = new PlanAccessService({ registry });
    subagentOrchestrator = new SubagentOrchestrator({
      store: createWorkerSubagentStore(worker),
      leases: createWorkerLeaseClient(worker),
    });
    await subagentOrchestrator.startupMaintenance().catch((error: unknown) => {
      console.error(
        `usagii-engine: subagent startup maintenance failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
    const appRouter = new AppRouter();
    const appSettings = new AppSettingsService(worker, appRouter);
    const secrets = new EngineSecretStore(worker);
    const catalog = worker;
    const projectOverrides = new ProjectOverridesService({
      settings: appSettings,
      secrets,
      projects: () => catalog.projectOp<ProjectRecord[]>('listProjects', undefined),
    });
    const wslHarnesses = new WslHarnesses({
      registry,
      projects: () => catalog.projectOp<ProjectRecord[]>('listProjects', undefined),
    });
    wslHarnesses.onChange = () => appRouter.emit('harnesses.wslChanged', {});
    const mcpRelay = new McpRelayServer(`${pipeName}${MCP_RELAY_PIPE_SUFFIX}`);
    const host = new HostBridge(appRouter);
    const computerUse = new ComputerUseService({
      settings: async (root) =>
        appSettings.get('computer', root ? await projectOverrides.owner(root) : null),
      host: (kind, args, options) => host.request(kind, args, options),
      relay: mcpRelay,
    });
    const mcp = new McpService({
      worker,
      settings: appSettings,
      secrets,
      overrides: projectOverrides,
      runner: processRunner,
      relay: mcpRelay,
      onChange: () => appRouter.emit('mcp.changed', {}),
    });
    const appearance = createAppearanceService({ store: worker });
    const subagentSettings = subagentOrchestrator;
    const settingsTools = new SettingsTools({
      settings: appSettings,
      appearance,
      subagents: subagentSettings,
      owner: (root) => projectOverrides.owner(root),
      names: async (area) =>
        area === 'mcp'
          ? (await appRouter.call('mcp.list', {})).servers
          : (await appRouter.call('plugins.list', {})).plugins,
      relay: mcpRelay,
      onOutsideChange: (area) => appRouter.emit('settings.outside', { area }),
    });
    const pty = new PtyTerminalManager();
    devServer = new DevServerManager({ pty, projectEnv: (root) => projectOverrides.env(root) });
    const devServers = devServer;
    const optionalTools = new OptionalToolsService({ worker });
    browserAgent = new BrowserAgentService({
      storeImage: (image) => blobStore.put(image),
      agentRules: async (root) => {
        try {
          const browser = await appSettings.get('browser', await projectOverrides.owner(root));
          return {
            control: browser.agentControl,
            passwords: browser.agentPasswords,
            resize: browser.agentResize,
          };
        } catch {
          return { control: true, passwords: true, resize: true };
        }
      },
      devServerPorts: (worktreePath) =>
        devServers
          .list(worktreePath)
          .flatMap(({ status, detectedPort }) =>
            status === 'running' && detectedPort ? [detectedPort] : [],
          ),
      fallback: new AgentBrowserFallback({
        toolManager: optionalTools.toolManager,
        homeDir: join(dirname(path), 'agent-browser'),
      }),
    });
    const browser = browserAgent;
    chat = new DurableChatService({
      browserAgent,
      agent: async (id) => {
        const { agents, defaultId } = await appSettings.get('agents');
        // A chat whose agent was deleted goes on with the one new sessions start with.
        const find = (wanted: string) => agents.find((agent) => agent.id === wanted);
        return find(id) ?? find(defaultId) ?? builtinAgent(id);
      },
      processRunner,
      // Children get only the sanitized subset (PATH, SystemRoot, ...) of the daemon env.
      acpBaseEnv: process.env,
      worker,
      blobStore,
      // Unfinished legacy rewind roots outlive a restart, so admission still sees them.
      legacyRewindRootsPath: join(dirname(path), 'legacy-rewind-roots.json'),
      endpointFolder: join(dirname(path), 'harness-settings'),
      principalId,
      profileId,
      registry,
      wslHarnesses,
      keyStore,
      planAccess,
      localCache,
      projectOverrides,
      mcp,
      computerUse,
      settingsTools,
      subagentOrchestrator,
      subagentBridgePipeName: pipeName,
      // The persisted `enableSubagents` setting gates subagents per turn; USAGII_SUBAGENTS=1 is a dev-only
      // force-on override (WSL turns never get the bridge).
      subagentBridgeEnvOverride: readEnvWithLegacy(SUBAGENTS_ENV_OVERRIDE_VAR) === '1',
      lifecycle: arbitratorLifecycle(() => arbitrator),
    });
    await chat.recover();
    const chatService = chat;
    workspace = new WorkspaceService({
      worker,
      pty,
      projectEnv: (root) => projectOverrides.env(root),
      onHunkReverted: (input) => chatService.recordHunkReverted(input),
    });
    const providers = new ProviderRegistryService({
      worker,
      registry,
      keyStore,
      localCache,
      planAccess,
      harnessModels,
      wslHarnesses,
    });
    const context = new ContextService({ worker, localCache, chatDelegate: chat });
    const parallel = new ParallelFusionService({ worker });
    extensibility = new ExtensibilityService({ worker });
    const automation = new AutomationService({ worker });
    const qualification = new QualificationService({
      dbPath: path,
      schemaVersion: opened.schemaVersion,
    });
    const browserTabs = new BrowserTabsService({ worker });
    const skillsImport = new SkillsImportService({
      principalId,
      // Short-lived second WAL connection; the worker already migrated the schema.
      openImportDb: () => {
        const db = new Database(path, { strict: true });
        db.run('PRAGMA busy_timeout = 5000');
        db.run('PRAGMA foreign_keys = ON');
        return db;
      },
    });
    let shellService: InlineShellService | undefined;
    // Per-thread run context, refreshed by `InlineShellService` before each `shell:runInline`
    // (the runner's getters are synchronous; the worktree binding lives in the worker).
    const shellContexts = new Map<
      string,
      Awaited<ReturnType<DurableChatService['resolveInlineShellContext']>>
    >();
    const shellRunner = new InlineShellRunner({
      processRunner,
      getWorktreePath: (threadId) => {
        const worktreePath = shellContexts.get(threadId)?.worktreePath;
        if (!worktreePath) {
          throw new Error(
            'Cannot run shell command: this thread is not bound to a project worktree.',
          );
        }
        return worktreePath;
      },
      getWslDistro: (threadId) => shellContexts.get(threadId)?.wslDistro,
      getProfileEnv: (threadId) => shellContexts.get(threadId)?.projectEnv ?? {},
      getPermissionRules: (threadId) => shellContexts.get(threadId)?.permissionRules ?? [],
      onEvent: (event) => shellService?.publish(event),
      persistRun: (run) => chatService.persistInlineShellRun(run),
    });
    inlineShell = shellRunner;
    shellService = new InlineShellService(shellRunner, async (threadId) => {
      const ctx = await chatService.resolveInlineShellContext(threadId);
      if (!ctx.worktreePath) {
        shellContexts.delete(threadId);
        throw new Error(
          'Cannot run shell command: this thread is not bound to a project worktree.',
        );
      }
      shellContexts.set(threadId, ctx);
    });
    chatService.attachInlineShellPrompts(shellRunner);

    privateServer = new PrivateKeyPipeServer({
      pipeName,
      // Legacy v1 key frame: it always carried the OpenRouter provider key.
      onKey: (bytes) => chat?.installProviderKey(OPENROUTER_PROVIDER_ID, bytes) ?? false,
      onProviderKey: (frame) => {
        if (frame.op === 'stage-genui') {
          return Boolean(frame.key && chat?.stageGenUiSecret(frame.providerId, frame.key));
        }
        if (frame.op === 'stage-browser-credential') {
          return Boolean(frame.key && browser.credentials.stage(frame.providerId, frame.key));
        }
        if (frame.op === 'set' && frame.key) {
          return chat?.installProviderKey(frame.providerId, frame.key) ?? false;
        }
        // Removing a key that is not held is still a successful acknowledgement.
        chat?.removeProviderKey(frame.providerId);
        return true;
      },
    });
    await privateServer.listen();

    ahp = await startAhpService({ dbPath: path, sessionId: profileId, pipeName, chat });
    arbitrator = ahp.arbitrator;

    appFeatures = registerAppFeatures({
      router: appRouter,
      settings: appSettings,
      secrets,
      projectOverrides,
      host,
      worker,
      dbPath: path,
      profiles,
      sharedSettings,
      profileWork: () => ({
        chats: [
          ...new Set([
            ...chatService.activeThreadIds(),
            ...shellRunner.activeThreadIds(),
            // A background agent can outlive the turn that started it.
            ...(subagentOrchestrator?.activeParentThreadIds() ?? []),
          ]),
        ],
        terminals: pty.openCount(),
      }),
      principalId,
      schemaVersion: opened.schemaVersion,
      pipeName,
      chat,
      workspace,
      providers,
      registry,
      harnessInstaller,
      harnessModels,
      keyStore,
      processRunner,
      browserAgent,
      subagents: subagentOrchestrator,
      mcp,
    });

    server = new EnginePipeServer({
      pipeName,
      profileId: profiles.openId,
      appearance,
      chat,
      workspace,
      providers,
      parallel,
      extensibility,
      automation,
      qualification,
      browserTabs,
      browserAgent,
      context,
      optionalTools,
      skillsImport,
      shell: shellService,
      devServer,
      app: appRouter,
      onQuit: () => {
        void stop(0);
      },
    });
    await server.listen();
    profiles.endStart(true);
  } catch (error) {
    console.error(
      `usagii-engine: startup failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    await stop(1);
  }
}

void main();

// Production runtime composition is exported for the single in-process entry;
// main above starts it with the existing CLI/env defaults.
export { startEngineRuntime } from './runtime';
