import type { EndpointModel } from '@usagii/shared';
import type { SqliteWorkerClient } from '../db/worker-client';
import type { ModelListResult } from './model-lists';
import type { ProviderOAuthService } from './oauth';

export type ProviderOAuthPort = Pick<
  ProviderOAuthService,
  'routeFor' | 'fetchModels' | 'getAccessToken'
>;

/**
 * Fetches eligible models through a signed-in direct OAuth route and persists them into SQLite
 * via `applyDiscoveredModels`. Returns `null` when the provider has no active direct OAuth route.
 */
export async function fetchDirectOAuthModels(
  oauth: ProviderOAuthPort | undefined,
  worker: Pick<SqliteWorkerClient, 'providerOp'>,
  providerId: string,
  now: number,
): Promise<ModelListResult | null> {
  if (!oauth?.routeFor(providerId)) return null;
  const token = await oauth.getAccessToken(providerId);
  if (!token) {
    const models = await worker.providerOp<ModelListResult['models']>('listModels');
    return {
      models,
      diff: {
        providerId,
        ok: false,
        errorCode: 'unauthorized',
        added: [],
        changed: [],
        retired: [],
        preservedWorkingList: true,
        fetchedAt: now,
      },
    };
  }
  const listed = await oauth.fetchModels(providerId);
  const discovered: EndpointModel[] = listed.map((m) => ({
    modelId: m.modelId,
    displayName: m.displayName,
    source: 'discovered',
    discoveredAt: now,
  }));
  return worker.providerOp<ModelListResult>('applyDiscoveredModels', {
    providerId,
    models: discovered,
    diff: {
      providerId,
      ok: discovered.length > 0,
      errorCode: discovered.length === 0 ? 'empty' : null,
      added: [],
      changed: [],
      retired: [],
      preservedWorkingList: discovered.length === 0,
      fetchedAt: now,
    },
    updateConfigModels: false,
    upsertRouteModels: true,
  });
}

export async function fetchModelsOrOAuth(
  oauth: ProviderOAuthPort | undefined,
  worker: Pick<SqliteWorkerClient, 'providerOp'>,
  fallback: { fetch(providerId: string): Promise<ModelListResult> },
  providerId: string,
  now: number,
): Promise<ModelListResult> {
  return (
    (await fetchDirectOAuthModels(oauth, worker, providerId, now)) ?? fallback.fetch(providerId)
  );
}
