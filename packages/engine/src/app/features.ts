import type { ProfileWork } from '@usagii/shared';
import type { HarnessModels } from '../acp/harness-models';
import type { HarnessRegistry } from '../acp/registry';
import type { SqliteWorkerClient } from '../db/worker-client';
import type { HarnessInstaller } from '../harness-install/installer';
import type { McpService } from '../mcp/service';
import type { SubagentOrchestrator } from '../orchestrator/subagent-orchestrator';
import type { BrowserAgentService } from '../preview/browser-agent-service';
import type { ProcessRunner } from '../process/process-runner';
import type { ProfileCatalog } from '../profiles/profile-catalog';
import type { SharedSettings } from '../profiles/shared-settings';
import type { ProviderKeyStore } from '../providers/key-store';
import type { ModelFacts } from '../providers/model-facts';
import type { ProviderRegistryService } from '../providers/service';
import type { InlineShellRunner } from '../shell/inline-shell-runner';
import type { DurableChatService } from '../turns/durable-chat';
import type { WorkspaceService } from '../workspace/service';
import { registerAgentsFeature } from './agents';
import { registerAppearanceFeature } from './appearance';
import { registerAutomationsFeature } from './automations';
import { registerBackgroundFeature } from './background';
import { registerBackupFeature } from './backup';
import { registerCommandsFeature } from './commands';
import { registerCompactionFeature } from './compaction';
import { registerComputerFeature } from './computer';
import { registerDraftsFeature } from './drafts';
import { registerGithubFeature } from './github';
import type { HostBridge } from './host';
import { registerImportFeature } from './import';
import { registerIntegrationsFeature } from './integrations';
import { registerMcpFeature } from './mcp';
import { registerNotificationsFeature } from './notifications';
import { registerPluginsFeature } from './plugins';
import { registerProfilesFeature } from './profiles';
import { registerProjectFeature } from './project';
import type { ProjectOverridesService } from './project-overrides';
import { registerProvidersFeature } from './providers';
import type { AppRouter } from './router';
import type { EngineSecretStore } from './secrets';
import type { AppSettingsService } from './settings';
import { registerSkillsFeature } from './skills';
import { registerSnippetsFeature } from './snippets';
import { registerUpdatesFeature } from './updates';
import { registerUsageFeature } from './usage';

/** What a feature may use. Every service is running; the pipe is not open yet. */
export interface AppFeatureContext {
  readonly router: AppRouter;
  readonly settings: AppSettingsService;
  readonly secrets: EngineSecretStore;
  readonly projectOverrides: ProjectOverridesService;
  readonly host: HostBridge;
  readonly worker: SqliteWorkerClient;
  /** Path of the engine's database; feature files belong in folders next to it. */
  readonly dbPath: string;
  readonly profiles: ProfileCatalog;
  readonly sharedSettings: SharedSettings;
  /** What stopping the engine would interrupt. */
  readonly profileWork: () => ProfileWork;
  /** Owner of every chat in that database. */
  readonly principalId: string;
  readonly schemaVersion: number;
  readonly pipeName: string;
  readonly chat: DurableChatService;
  readonly workspace: WorkspaceService;
  readonly providers: ProviderRegistryService;
  readonly registry: HarnessRegistry;
  readonly harnessInstaller: HarnessInstaller;
  readonly harnessModels: HarnessModels;
  readonly modelFacts: ModelFacts;
  readonly keyStore: ProviderKeyStore;
  readonly processRunner: ProcessRunner;
  /** The user's own shell commands; long outputs are kept in its store. */
  readonly inlineShell: Pick<InlineShellRunner, 'getArtifactStore'>;
  readonly browserAgent: BrowserAgentService;
  readonly subagents: SubagentOrchestrator;
  readonly mcp: McpService;
}

export interface AppFeatureHandle {
  /** Runs on engine shutdown: stop children, close connections. */
  dispose?(): Promise<void> | void;
}

const FEATURES: readonly ((ctx: AppFeatureContext) => AppFeatureHandle | undefined)[] = [
  registerAgentsFeature,
  registerAppearanceFeature,
  registerAutomationsFeature,
  registerBackgroundFeature,
  registerBackupFeature,
  registerCommandsFeature,
  registerCompactionFeature,
  registerComputerFeature,
  registerGithubFeature,
  registerImportFeature,
  registerDraftsFeature,
  registerIntegrationsFeature,
  registerMcpFeature,
  registerNotificationsFeature,
  registerPluginsFeature,
  registerProfilesFeature,
  registerProjectFeature,
  registerProvidersFeature,
  registerSkillsFeature,
  registerSnippetsFeature,
  registerUpdatesFeature,
  registerUsageFeature,
];

/**
 * @primitive registerAppFeatures
 * @invariants Registers every feature of the app channel once, before the pipe opens. `dispose` runs all
 * handles even when one fails, newest first.
 * @consumers `main.ts`
 */
export function registerAppFeatures(ctx: AppFeatureContext): { dispose(): Promise<void> } {
  const handles = FEATURES.map((register) => register(ctx)).filter((h) => h !== undefined);
  return {
    async dispose() {
      for (const handle of handles.reverse()) {
        try {
          await handle.dispose?.();
        } catch (error) {
          console.error(
            `usagii-engine: feature shutdown failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    },
  };
}
