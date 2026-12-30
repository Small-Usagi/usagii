import {
  acceptsProvider,
  type HarnessModel,
  type HarnessSummary,
  type ModelCapabilityState,
  type ModelRouteRecord,
  openRouterModelSlug,
  ownHarnessForSubscription,
  type PlanAccess,
  type ProviderRecord,
  providerBindingsOf,
  subscriptionProviderForHarness,
  unifiedApiPeerId,
} from '@usagii/shared';
import type { ComposerTarget, HarnessPickerPreferences } from './composer-preferences';
import { providerIconId } from './provider-icon-catalog';

export interface CatalogModel extends HarnessModel {
  readonly favorite: boolean;
  /** When present, use ProviderSession.toggleFavorite rather than local favorites. */
  readonly routeId?: string;
  readonly reasoningEffort: ModelCapabilityState;
  /** Context window in tokens, where the registry knows it and there is no `contextWindow` label. */
  readonly windowSize?: number;
  /** Set on rows that belong to a custom endpoint; send it with the turn (D7). */
  readonly providerId?: string;
  /** For the provider's mark, where it isn't `providerId` (`providerIconId`). */
  readonly iconId?: string;
  /** "GPT-5.6 (API)": set beside a sign-in with the same vendor, for where the row's group isn't shown. */
  readonly fullName?: string;
  /** True when this endpoint row cannot be used until a key is set (Settings ? Providers). */
  readonly needsKey?: boolean;
}

export interface HarnessTab extends ComposerTarget {
  readonly id: string;
  readonly name: string;
  readonly available: boolean;
}

export interface ModelCatalogOptions extends ComposerTarget {
  readonly harnesses?: readonly HarnessSummary[];
  readonly models?: readonly ModelRouteRecord[];
  /** Provider records; custom endpoints bound to this target add a group of models. */
  readonly providers?: readonly ProviderRecord[];
  /** Plan access per harness; a chosen, signed-in partner adds the plan's models. */
  readonly planAccess?: readonly PlanAccess[];
  readonly isLocalFavorite?: (modelId: string, target: ComposerTarget) => boolean;
}

export function modelCatalog(options: ModelCatalogOptions): CatalogModel[] {
  const { route, harnessId, harnesses, models, providers, isLocalFavorite } = options;
  const target = { route, harnessId };
  const favorite = (id: string) => isLocalFavorite?.(id, target) ?? false;
  if (route === 'acp') {
    const harness = harnesses?.find((entry) => entry.harnessId === harnessId);
    if (harness?.endpointOnly) {
      const compatible = providers?.filter((p) =>
        acceptsProvider(
          {
            styles: harness.customEndpointStyles,
            providers: harness.customEndpointProviders ?? [],
          },
          p,
        ),
      );
      return endpointModels(compatible, models, harness.harnessId, favorite);
    }
    const subProviderId = harnessId ? subscriptionProviderForHarness(harnessId) : null;
    const subProvider =
      subProviderId && providers
        ? providers.find((entry) => entry.providerId === subProviderId)
        : undefined;
    // Off, or taken away from its own harness: the engine refuses that harness's plan turns too.
    const subscriptionDisabled =
      subProvider !== undefined &&
      (!subProvider.enabled ||
        !providerBindingsOf(subProvider).includes(
          ownHarnessForSubscription(subProvider.providerId) ?? '',
        ));
    const builtIn = subscriptionDisabled
      ? []
      : (harness?.models ?? []).map(
          (model): CatalogModel => ({
            ...model,
            favorite: favorite(model.modelId),
            // The model's own levels decide when they are known: some have no effort setting.
            reasoningEffort:
              harness?.supportsEffort && model.reasoningLevels?.length !== 0
                ? 'supported'
                : 'unsupported',
          }),
        );
    const plans = planModels(options.planAccess, providers, harnessId ?? '', favorite);
    const signInVendors = new Set(builtIn.map((model) => model.provider));
    const signInPlans = plans.map((model) => model.providerId);
    if (subProviderId && !subscriptionDisabled) signInPlans.push(subProviderId);
    const apiPeers = new Set(signInPlans.map((plan) => plan && unifiedApiPeerId(plan)));
    return [
      ...builtIn,
      ...plans,
      ...endpointModels(providers, models, harnessId ?? '', favorite).map((model) =>
        apiPeers.has(model.providerId) || signInVendors.has(model.provider) ? asApi(model) : model,
      ),
    ];
  }
  // No direct/no-harness route: models require a real harness.
  return [];
}

/** Tells an API's rows from the rows of a sign-in with the same vendor. */
const asApi = (model: CatalogModel): CatalogModel => ({
  ...model,
  provider: `${model.provider} (API)`,
  fullName: `${model.displayName} (API)`,
});

/** The plans as they are where a chat runs: on Windows, or in the WSL distro of its project. */
export function planAccessIn(
  plans: readonly PlanAccess[],
  distro: string | null,
): readonly PlanAccess[] {
  if (!distro) return plans;
  return plans.map((plan) => ({
    ...plan,
    harnesses: plan.harnesses.map((harness) => {
      const there = harness.wsl?.find((e) => e.distro.toLowerCase() === distro.toLowerCase());
      return {
        ...harness,
        installed: there?.installed ?? false,
        signIn: there?.signIn ?? 'unknown',
        models: there?.models ?? [],
      };
    }),
  }));
}

/** Models of plans given to this partner harness, only while the harness is signed in with them. */
function planModels(
  planAccess: readonly PlanAccess[] | undefined,
  providers: readonly ProviderRecord[] | undefined,
  harnessId: string,
  favorite: (modelId: string) => boolean,
): CatalogModel[] {
  return (planAccess ?? []).flatMap((plan) => {
    const provider = providers?.find((entry) => entry.providerId === plan.providerId);
    if (!provider?.enabled) return [];
    return plan.harnesses.flatMap((harness) =>
      harness.harnessId === harnessId &&
      harness.relation === 'partner' &&
      harness.chosen &&
      harness.signIn === 'signed_in' &&
      harness.locked === null
        ? harness.models.map(
            (model): CatalogModel => ({
              ...model,
              provider: provider.displayName,
              providerId: plan.providerId,
              favorite: favorite(model.modelId),
              reasoningEffort: 'unsupported',
            }),
          )
        : [],
    );
  });
}

/** Rows for endpoints and enabled built-in API/local providers bound to a real harness id. */
function endpointModels(
  providers: readonly ProviderRecord[] | undefined,
  models: readonly ModelRouteRecord[] | undefined,
  useWith: string,
  favorite: (modelId: string) => boolean,
): CatalogModel[] {
  if (!useWith) return [];
  const rows: CatalogModel[] = [];
  const openRouterRoutes = new Map(
    models
      ?.filter((model) => model.providerId === 'openrouter' && !model.retired)
      .map((model) => [model.modelId.toLowerCase(), model]),
  );
  for (const provider of providers ?? []) {
    const isUsableBuiltin =
      provider.kind === 'builtin' &&
      provider.available &&
      (provider.accessMode === 'api_key' || provider.accessMode === 'local');
    if (
      (provider.kind !== 'custom' && !isUsableBuiltin) ||
      !provider.enabled ||
      !providerBindingsOf(provider).includes(useWith)
    )
      continue;
    const isBuiltinNonRouter = provider.kind === 'builtin' && provider.providerId !== 'openrouter';
    const needsKey = !provider.hasKey && provider.accessMode !== 'local';
    if (
      isBuiltinNonRouter &&
      provider.accessMode === 'api_key' &&
      needsKey &&
      provider.models.length === 0
    ) {
      continue;
    }
    const isRouter = provider.kind === 'builtin' && provider.providerId === 'openrouter';
    const seenIds = new Set<string>();
    const dedupeKey = (id: string) => (isRouter ? id.toLowerCase() : id);
    for (const model of provider.models) {
      const routerSlug = isRouter ? (openRouterModelSlug(model.modelId) ?? model.modelId) : null;
      const route = isRouter
        ? (openRouterRoutes.get((routerSlug ?? model.modelId).toLowerCase()) ??
          openRouterRoutes.get(model.modelId.toLowerCase()))
        : models?.find(
            (r) =>
              r.providerId === provider.providerId && r.modelId === model.modelId && !r.retired,
          );
      seenIds.add(dedupeKey(model.modelId));
      // An OpenRouter model stored as `vendor/model` matches its catalog route by slug (case-insensitively).
      if (routerSlug) seenIds.add(routerSlug.toLowerCase());
      // Switched off in Settings: known, but not pickable.
      if (route?.hidden) continue;
      rows.push({
        modelId: model.modelId,
        displayName: model.displayName ?? model.modelId,
        provider: provider.displayName,
        providerId: provider.providerId,
        iconId: providerIconId(provider),
        needsKey,
        // A copied endpoint has no routes yet, only its models.
        windowSize: route?.contextWindow ?? model.contextWindow ?? undefined,
        favorite: favorite(model.modelId),
        reasoningEffort:
          route?.capabilities.reasoningEffort === 'unsupported' ? 'unsupported' : 'supported',
      });
    }
    // Every catalog route Settings lists as enabled (not hidden, not retired) is pickable, OpenRouter
    // included: its fetched catalog lives in routes, not in `provider.models`.
    if ((isBuiltinNonRouter || isRouter) && (provider.hasKey || provider.accessMode === 'local')) {
      for (const route of models ?? []) {
        const routeKey = dedupeKey(route.modelId);
        if (
          route.providerId !== provider.providerId ||
          route.retired ||
          route.hidden ||
          seenIds.has(routeKey)
        ) {
          continue;
        }
        seenIds.add(routeKey);
        rows.push({
          modelId: route.modelId,
          displayName: route.displayName,
          provider: provider.displayName,
          providerId: provider.providerId,
          needsKey,
          windowSize: route.contextWindow ?? undefined,
          favorite: route.favorite || favorite(route.modelId),
          routeId: route.routeId,
          reasoningEffort:
            route.capabilities.reasoningEffort === 'unsupported' ? 'unsupported' : 'supported',
        });
      }
    }
  }
  return rows;
}

export interface MissingKey {
  readonly providerId: string;
  /** Provider display name for the inline note. */
  readonly label: string;
}

/**
 * The provider whose key is missing for the current composer selection, or null when the turn can
 * be sent (D6). The composer shows a small note linking to Settings ? Providers when non-null.
 */
export function missingKey(input: {
  readonly route: ComposerTarget['route'];
  readonly providerId?: string | null;
  readonly providers?: readonly ProviderRecord[];
}): MissingKey | null {
  if (input.route !== 'acp' || !input.providerId) return null;
  const provider = (input.providers ?? []).find((p) => p.providerId === input.providerId);
  if (!provider) return null;
  // A plan runs on the harness's own sign-in and never has a key.
  if (provider.hasKey || provider.accessMode === 'local' || provider.accessMode === 'subscription')
    return null;
  return { providerId: provider.providerId, label: provider.displayName };
}

/** Stands for "whatever the harness runs by default" in a catalog; never sent as a model id. */
export const HARNESS_DEFAULT_MODEL = '__harness-default__';

/**
 * Picker catalog for one tab: the tab's models, plus a leading "harness default" row when the tab
 * declares no default of its own (a route/harness without a catalog still runs on its default).
 * Shared by the composer and Settings › Subagents so both pickers list exactly the same models.
 */
export function catalogWithHarnessDefault(input: {
  readonly tab: HarnessTab;
  readonly harnesses: readonly Pick<
    HarnessSummary,
    'harnessId' | 'supportsEffort' | 'endpointOnly'
  >[];
  readonly models: readonly ModelRouteRecord[];
  readonly providers: readonly ProviderRecord[];
  readonly planAccess?: readonly PlanAccess[];
  readonly defaultModelId: string;
  readonly defaultLabel: string;
  readonly isLocalFavorite?: (modelId: string, target: ComposerTarget) => boolean;
}): CatalogModel[] {
  const { tab } = input;
  const catalog = modelCatalog({
    route: tab.route,
    harnessId: tab.harnessId ?? null,
    harnesses: input.harnesses as readonly HarnessSummary[],
    models: input.models,
    providers: input.providers,
    ...(input.planAccess ? { planAccess: input.planAccess } : {}),
    ...(input.isLocalFavorite ? { isLocalFavorite: input.isLocalFavorite } : {}),
  });
  if (input.harnesses.some((h) => h.harnessId === tab.harnessId && h.endpointOnly)) return catalog;
  if (
    catalog.some(
      (model) => !model.providerId || (model.providerId === 'openrouter' && model.default),
    )
  ) {
    return catalog;
  }
  return [
    {
      modelId: input.defaultModelId,
      displayName: input.defaultLabel,
      provider: tab.name,
      favorite: false,
      default: true,
      reasoningEffort: input.harnesses.some((h) => h.harnessId === tab.id && h.supportsEffort)
        ? 'supported'
        : 'unsupported',
    },
    ...catalog,
  ];
}

export function harnessTabs(
  harnesses: readonly Pick<HarnessSummary, 'harnessId' | 'displayName' | 'availability'>[],
): HarnessTab[] {
  return [
    ...harnesses.map(
      (harness): HarnessTab => ({
        id: harness.harnessId,
        name: harness.displayName,
        route: 'acp',
        harnessId: harness.harnessId,
        available: harness.availability === 'available',
      }),
    ),
  ];
}

export function orderHarnessTabs(
  tabs: readonly HarnessTab[],
  order: readonly string[],
): HarnessTab[] {
  const position = new Map(order.map((id, index) => [id, index]));
  return [...tabs].sort(
    (a, b) => (position.get(a.id) ?? order.length) - (position.get(b.id) ?? order.length),
  );
}

export function visibleHarnessTabs(
  tabs: readonly HarnessTab[],
  preferences: HarnessPickerPreferences,
  inUse: string,
): HarnessTab[] {
  const hidden = new Set(preferences.hidden);
  const known =
    tabs.some((tab) => tab.id === inUse) || !inUse
      ? tabs
      : [
          ...tabs,
          { id: inUse, name: inUse, route: 'acp' as const, harnessId: inUse, available: false },
        ];
  return orderHarnessTabs(known, preferences.order).filter(
    (tab) => tab.id === inUse || (tab.available && !hidden.has(tab.id)),
  );
}
