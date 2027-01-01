import {
  MAX_MODEL_ROUTES,
  type ModelCapabilities,
  type ModelRouteRecord,
  modelCapabilitiesSchema,
  modelRouteRecordSchema,
} from '@usagii/shared';

export interface ModelRow {
  route_id: string;
  harness_id: string;
  provider_id: string;
  model_id: string;
  display_name: string;
  context_window: number | null;
  hidden: number;
  favorite: number;
  last_used_at: number | null;
  retired: number;
  provenance: ModelRouteRecord['provenance'];
  capabilities_json: string;
}

export function toModelRecord(row: ModelRow): ModelRouteRecord {
  let caps: ModelCapabilities;
  try {
    caps = modelCapabilitiesSchema.parse(JSON.parse(row.capabilities_json));
  } catch {
    caps = {
      images: 'unknown',
      tools: 'unknown',
      reasoningEffort: 'unknown',
      cacheControl: 'unknown',
    };
  }
  return {
    routeId: row.route_id,
    harnessId: row.harness_id,
    providerId: row.provider_id,
    modelId: row.model_id,
    displayName: row.display_name,
    contextWindow: row.context_window,
    hidden: row.hidden === 1,
    favorite: row.favorite === 1,
    lastUsedAt: row.last_used_at,
    retired: row.retired === 1,
    provenance: row.provenance,
    capabilities: caps,
  };
}

/** One record the protocol refuses would make the whole list unreadable, so it is left out. */
export function readableModels(rows: readonly ModelRow[]): ModelRouteRecord[] {
  return rows
    .map(toModelRecord)
    .filter((model) => modelRouteRecordSchema.safeParse(model).success)
    .slice(0, MAX_MODEL_ROUTES);
}

/** What the user did to a model while its list was on its way wins over the list. */
export function withUserChanges(
  found: ModelRouteRecord,
  saved: ModelRouteRecord | undefined,
): ModelRouteRecord {
  if (!saved) return found;
  const contextWindow = saved.contextWindow ?? found.contextWindow;
  if (saved.provenance === 'user_override') {
    // A list can bring it back, but one read before the user changed it can't take it away.
    return { ...saved, contextWindow, retired: saved.retired && found.retired };
  }
  const { hidden, favorite, lastUsedAt } = saved;
  return { ...found, hidden, favorite, lastUsedAt };
}
