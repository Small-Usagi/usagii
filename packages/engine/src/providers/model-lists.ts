import { randomUUID } from 'node:crypto';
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
 * list was on its way stays. Only a list of the provider's own is remembered, so a failed one is asked for again; and
 * only for the key it was read with, because another key may open other models. A list whose key changed on the way is
 * dropped and read again.
 * @consumers `ProviderRegistryService` (Find models, a new key), `ModelListRefresher`
 */
export class ModelLists {
  private readonly cacheIds = new Map<
    string,
    { readonly credential: string | undefined; readonly id: string }
  >();

  constructor(private readonly options: ModelListsOptions) {}

  /** Another one for each key. The key itself, or a digest of it, never goes into the cache. */
  private cacheId(providerId: string, credential: string | undefined): string {
    const last = this.cacheIds.get(providerId);
    if (last && last.credential === credential) return last.id;
    const id = randomUUID();
    this.cacheIds.set(providerId, { credential, id });
    return id;
  }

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
    // Read once, so the list is remembered for the key that it was asked with.
    const credential = this.options.getCredential?.(providerId);
    const compute = () =>
      fetchProviderModels(target, {
        fetchFn: this.options.fetchFn,
        getCredential: () => credential,
        existingModels,
        now: this.options.now,
        ...(backup && target.kind === 'builtin' ? { backup } : {}),
      });
    const outcome = localCache
      ? (
          await localCache.getOrCompute({
            key: `models:${target.providerId}:${target.baseUrl}:${target.modelsEndpoint}:${this.cacheId(providerId, credential)}`,
            namespace: 'models_catalog',
            ttlMs: CACHE_MS,
            estimateTokensSaved: (res) => (res.diff.ok ? res.models.length * 18 : 0),
            shouldCache: (res) => res.diff.ok && !res.diff.preservedWorkingList,
            compute,
          })
        ).value
      : await compute();
    // The key changed on the way: what the old one opens would stay on the list of the new one.
    if (this.options.getCredential?.(providerId) !== credential) return this.fetch(providerId);
    return worker.providerOp<ModelListResult>('applyDiscoveredModels', {
      providerId: target.providerId,
      models: outcome.models,
      diff: outcome.diff,
      updateConfigModels: target.kind === 'custom' || target.providerId === OPENROUTER_PROVIDER_ID,
      upsertRouteModels: target.kind !== 'custom',
    });
  }
}
