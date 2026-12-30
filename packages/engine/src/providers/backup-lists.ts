import { HARNESS_ONLY_PROVIDER_IDS, type ProviderRecord } from '@usagii/shared';
import type { AgentModels } from './agent-models';
import type { ListedModel, ModelFacts } from './model-facts';

/** Vercel only says in its documentation which of its gateway's models count against the pass. */
const TOKEN_PASS_PAGE = 'https://vercel.com/docs/ai-gateway/token-pass/models-and-routing.md';
const TOKEN_PASS_ROW = /^\|[^|]*\|\s*`([\w./:-]+)`\s*\|[^|]*`token-pass`[^|]*\|\s*$/gm;
const TIMEOUT_MS = 15_000;

export interface BackupList {
  readonly models: readonly ListedModel[];
  /** The list is everything the key can use, so the shipped models that aren't on it are gone. */
  readonly complete: boolean;
  /** On the list as well, but nothing is known about them: a saved one stays, a new one isn't added. */
  readonly unread?: ReadonlySet<string>;
  /** Asking failed, so an empty list doesn't mean that there are no models. */
  readonly failed: boolean;
}
export type BackupLists = (provider: ProviderRecord) => Promise<BackupList>;

/**
 * @primitive backupLists
 * @invariants Where a provider's models come from when its own address has no list or didn't answer: the harness for a
 * key that only works there, Vercel's page for the Token Pass, models.dev for the rest. No key goes to either site.
 * @consumers `ModelLists`
 */
export function backupLists(sources: {
  readonly facts: Pick<ModelFacts, 'list'>;
  readonly agents: Pick<AgentModels, 'list'>;
  readonly fetchFn?: (url: string, init: { readonly signal: AbortSignal }) => Promise<Response>;
}): BackupLists {
  const { facts, agents, fetchFn = fetch } = sources;
  return async (provider) => {
    const { providerId } = provider;
    if (HARNESS_ONLY_PROVIDER_IDS.has(providerId)) {
      const models = await agents.list(provider);
      return { models: models ?? [], complete: true, failed: models === null };
    }
    if (providerId !== 'vercel-token-pass') {
      const models = await facts.list(providerId);
      return { models, complete: false, failed: models.length === 0 };
    }
    try {
      const page = await fetchFn(TOKEN_PASS_PAGE, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      const text = page.ok ? await page.text() : '';
      const inPass = new Set([...text.matchAll(TOKEN_PASS_ROW)].flatMap((row) => row[1] ?? []));
      const models = (await facts.list('vercel')).filter((model) => inPass.has(model.modelId));
      for (const { modelId } of models) inPass.delete(modelId);
      const found = models.length > 0;
      return { models, complete: found, unread: inPass, failed: !found };
    } catch {
      return { models: [], complete: false, failed: true };
    }
  };
}
