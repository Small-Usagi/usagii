import {
  type FetchModelsDiff,
  type ModelCapabilities,
  type ModelRouteRecord,
  makeModelRouteId,
  type ProviderRecord,
} from '@usagii/shared';
import type { ListedModel } from './model-facts';

/** `own`, with what it leaves open taken from `other`. */
function filled(own: ModelCapabilities, other: ModelCapabilities): ModelCapabilities {
  const known = (key: 'images' | 'tools' | 'reasoningEffort' | 'cacheControl') =>
    own[key] === 'unknown' ? other[key] : own[key];
  return {
    ...other,
    ...own,
    images: known('images'),
    tools: known('tools'),
    reasoningEffort: known('reasoningEffort'),
    cacheControl: known('cacheControl'),
  };
}

/** Fills in what the provider's own list leaves open. */
export function withFacts(entry: ListedModel, fact: ListedModel | undefined): ListedModel {
  if (!fact) return entry;
  return {
    ...entry,
    displayName: entry.displayName === entry.modelId ? fact.displayName : entry.displayName,
    contextWindow: entry.contextWindow ?? fact.contextWindow,
    capabilities: filled(entry.capabilities, fact.capabilities),
  };
}

/** The saved models with a new list worked in. A model the list leaves out is retired when `gone` says so. */
export function mergeModels(
  provider: ProviderRecord,
  prior: readonly ModelRouteRecord[],
  list: ReadonlyMap<string, ListedModel>,
  provenance: 'catalog' | 'discovered',
  gone: (model: ModelRouteRecord) => boolean,
): Pick<FetchModelsDiff, 'added' | 'changed' | 'retired'> & { models: ModelRouteRecord[] } {
  const harnessId = provider.accessMode === 'local' ? 'local-api' : 'direct-api';
  const existingById = new Map(prior.map((m) => [m.modelId, m]));
  const added: string[] = [];
  const changed: string[] = [];
  const retired: string[] = [];
  const models: ModelRouteRecord[] = [];

  for (const [modelId, entry] of list) {
    const saved = existingById.get(modelId);
    if (!saved) {
      added.push(modelId);
      models.push({
        ...entry,
        routeId: makeModelRouteId(harnessId, provider.providerId, modelId),
        harnessId,
        providerId: provider.providerId,
        hidden: false,
        favorite: false,
        lastUsedAt: null,
        retired: false,
        provenance,
      });
      continue;
    }
    const mine = saved.provenance === 'user_override';
    const displayName = mine ? saved.displayName : entry.displayName;
    const contextWindow = saved.contextWindow ?? entry.contextWindow;
    const effort = entry.capabilities.reasoningEffort;
    const capabilities = mine
      ? { ...entry.capabilities, ...saved.capabilities }
      : {
          ...filled(saved.capabilities, entry.capabilities),
          reasoningEffort: effort === 'unknown' ? saved.capabilities.reasoningEffort : effort,
        };
    if (
      saved.displayName !== displayName ||
      saved.contextWindow !== contextWindow ||
      !Bun.deepEquals(saved.capabilities, capabilities) ||
      saved.retired
    ) {
      changed.push(modelId);
    }
    // Never restore hidden: true on re-discovery; preserve favorite, lastUsedAt, and overrides.
    models.push({
      ...saved,
      displayName,
      contextWindow,
      capabilities,
      retired: false,
      provenance: mine ? 'user_override' : provenance,
    });
  }

  for (const saved of prior) {
    if (list.has(saved.modelId)) continue;
    const retire = saved.retired || gone(saved);
    if (retire && !saved.retired) retired.push(saved.modelId);
    models.push({ ...saved, retired: retire });
  }
  return { added, changed, retired, models };
}
