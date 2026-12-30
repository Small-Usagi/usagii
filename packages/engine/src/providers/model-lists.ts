import type { FetchModelsDiff, ModelRouteRecord, ProviderRecord } from '@usagii/shared';
import type { LocalCache } from '../cache/local-cache';
import type { SqliteWorkerClient } from '../db/worker-client';
import type { BackupLists } from './backup-lists';
import { type DiscoveryFetchFn, fetchProviderModels } from './discovery';
import { OPENROUTER_PROVIDER_ID } from './key-store';
import { ProviderServiceError } from './service-error';

/** For a second press of Find models; the background refresh comes every six hours. */
const CACHE_MS = 15 * 60_000;

export interface ModelListsOptions {
  readonly worker: Pick<SqliteWorkerClient, 'providerOp'>;
  /** The saved providers, with `hasKey` filled in. */
  readonly providers: () => Promise<readonly ProviderRecord[]>;
  readonly fetchFn?: DiscoveryFetchFn;
  readonly getCredential?: (providerId: string) => string | undefined;
  readonly localCache?: LocalCache;
  readonly backup?: BackupLists;
  readonly now?: () => number;
}

export interface ModelListResult {
  readonly diff: FetchModelsDiff;
  /** The models of every provider, after this change. */
  readonly models: ModelRouteRecord[];
}

/**
 * @primitive ModelLists
 * @invariants Reads one provider's models (`fetchProviderModels`) and saves them. What the user did to a model while the
 * list was on its way stays. Only a list of the provider's own is remembered, so a failed one is asked for again.
 * @consumers `ProviderRegistryService` (Find models, a new key), `ModelListRefresher`
 */
export class ModelLists {
  constructor(private readonly options: ModelListsOptions) {}

  providers(): Promise<readonly ProviderRecord[]> {
    return this.options.providers();
  }

  async fetch(providerId: string): Promise<ModelListResult> {
    const { worker, localCache, backup } = this.options;
    const [providers, existingModels] = await Promise.all([
      this.providers(),
      worker.providerOp<ModelRouteRecord[]>('listModels'),
    ]);
    const target = providers.find((provider) => provider.providerId === providerId);
    if (!target) throw new ProviderServiceError('unknown_provider');
    const compute = () =>
      fetchProviderModels(target, {
        fetchFn: this.options.fetchFn,
        getCredential: this.options.getCredential,
        existingModels,
        now: this.options.now,
        ...(backup && target.kind === 'builtin' ? { backup } : {}),
      });
    const outcome = localCache
      ? (
          await localCache.getOrCompute({
            key: `models:${target.providerId}:${target.baseUrl}:${target.modelsEndpoint}`,
            namespace: 'models_catalog',
            ttlMs: CACHE_MS,
            estimateTokensSaved: (res) => (res.diff.ok ? res.models.length * 18 : 0),
            shouldCache: (res) => res.diff.ok && !res.diff.preservedWorkingList,
            compute,
          })
        ).value
      : await compute();
    return worker.providerOp<ModelListResult>('applyDiscoveredModels', {
      providerId: target.providerId,
      models: outcome.models,
      diff: outcome.diff,
      updateConfigModels: target.kind === 'custom' || target.providerId === OPENROUTER_PROVIDER_ID,
      upsertRouteModels: target.kind !== 'custom',
    });
  }
}
