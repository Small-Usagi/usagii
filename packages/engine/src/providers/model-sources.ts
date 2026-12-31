import { dirname, join } from 'node:path';
import { HarnessModels } from '../acp/harness-models';
import type { HarnessRegistry } from '../acp/registry';
import { AgentModels } from './agent-models';
import { type BackupLists, backupLists } from './backup-lists';
import type { ProviderKeyStore } from './key-store';
import { ModelFacts } from './model-facts';

/** Where the models of harnesses and providers come from, for one profile. */
export function createModelSources(options: {
  readonly registry: HarnessRegistry;
  readonly keyStore: ProviderKeyStore;
  /** The folder all profiles share. */
  readonly sharedDir: string;
  readonly dbPath: string;
}): {
  readonly harnessModels: HarnessModels;
  readonly modelFacts: ModelFacts;
  readonly backup: BackupLists;
} {
  const { registry, keyStore, sharedDir } = options;
  const folder = dirname(options.dbPath);
  const cwd = join(folder, 'harness-models');
  const modelFacts = new ModelFacts({ file: join(sharedDir, 'model-facts.json') });
  const harnessModels = new HarnessModels({
    registry,
    // Per profile: which models a harness offers depends on the account.
    file: join(folder, 'harness-models.json'),
    cwd,
    facts: modelFacts,
  });
  void registry.checked().then(() => harnessModels.refresh());
  const agents = new AgentModels({
    registry,
    getCredential: (providerId) => keyStore.get(providerId),
    folder: join(folder, 'harness-settings'),
    cwd,
  });
  return { harnessModels, modelFacts, backup: backupLists({ facts: modelFacts, agents }) };
}
