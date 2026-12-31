import {
  isSubagentInheritHarnessId,
  type ProviderRecord,
  planPartner,
  SUBAGENT_HARNESS_DEFAULT_MODEL_ID,
  type SubagentModelRef,
  type SubagentProfile,
  subscriptionProviderForHarness,
} from '@usagii/shared';
import type { LaunchResolution } from '../acp/registry';
import { applyEndpoint, buildEndpointLaunch } from '../providers/endpoint';

export function withPlanModelOption(launch: LaunchResolution): LaunchResolution {
  return {
    ...launch,
    manifest: {
      ...launch.manifest,
      sessionConfig: { ...launch.manifest.sessionConfig, model: 'model' },
    },
  };
}

export interface SubagentCandidateDeps {
  readonly parentHarnessId: string;
  readonly parentProviderId?: string | null;
  readonly parentModelId?: string | null;
  readonly distro?: string;
  readonly disabledSubscriptions: ReadonlySet<string> | 'unreadable';
  readonly isDualAuthProvider: (id: string) => boolean;
  readonly isSubscriptionHarnessDisabled: (
    harnessId: string,
    disabled: ReadonlySet<string>,
  ) => boolean;
  readonly resolvePlanPartner: (
    harnessId: string,
    providerId: string,
    modelId: string,
    distro?: string,
  ) => Promise<unknown>;
  readonly resolveEndpoint: (
    route: 'acp',
    harnessId: string,
    providerId: string | null,
  ) => Promise<ProviderRecord | undefined>;
  readonly resolveLaunch: (
    harnessId: string,
    endpoint: ProviderRecord | undefined,
    distro?: string,
  ) => Promise<LaunchResolution>;
}

/**
 * True when a role's provider is the harness's own login: the harness itself (older settings saved
 * that) or its own plan. A vendor such as `anthropic` is the API provider, never the login.
 */
function isOwnLogin(harnessId: string, providerId: string): boolean {
  return providerId === harnessId || providerId === subscriptionProviderForHarness(harnessId);
}

/**
 * @primitive subagentModelCandidates
 * @invariants The ordered models a run may launch on: the profile's own harness/model/effort
 * (`primary: true`), then each `fallbackModels` entry (effort defaults to the profile's), with
 * duplicates of an earlier harness + provider + model dropped. Pure; launchability is checked by
 * the caller.
 * @consumers `DurableChatService.runSubagentForParent`, `packages/engine/test/subagents.test.ts`
 */
export function subagentModelCandidates(
  profile: SubagentProfile,
): Array<SubagentModelRef & { readonly primary: boolean }> {
  const all = [
    {
      harnessId: profile.harnessId,
      providerId: profile.providerId,
      modelId: profile.modelId,
      reasoningEffort: profile.reasoningEffort,
      primary: true,
    },
    ...(profile.fallbackModels ?? []).map((ref) => ({
      ...ref,
      reasoningEffort: ref.reasoningEffort ?? profile.reasoningEffort,
      primary: false,
    })),
  ];
  const seen = new Set<string>();
  return all.filter((ref) => {
    const provider = isOwnLogin(ref.harnessId, ref.providerId) ? 'default' : ref.providerId;
    // Inherit (and legacy direct-api) candidates always run on the parent harness with modelId: null.
    const key = isSubagentInheritHarnessId(ref.harnessId)
      ? 'inherit'
      : [ref.harnessId, provider, ref.modelId].join('\u0000');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** False when the harness can't be pointed at `endpoint`, e.g. it needs a model and there is none. */
function canUseEndpoint(
  { manifest }: LaunchResolution,
  endpoint: ProviderRecord,
  modelId: string | null,
): boolean {
  const model = modelId ?? endpoint.models[0]?.modelId ?? null;
  // Only asks whether a launch can be built: no key, no file and no real folder.
  const place = { folder: '', inWsl: false };
  return buildEndpointLaunch(manifest, endpoint, undefined, model, null, place) !== null;
}

/**
 * @primitive resolveSubagentCandidate
 * @invariants
 * - `[]` when the model can't run, so the caller goes on to the role's next backup model.
 * - A provider that is off, removed, not given to the harness or not usable by it (no model to send)
 *   drops the candidate. It never runs on the harness's own login instead: that would use, and bill,
 *   another account.
 * - `default`, the harness itself and its own plan are that login ({@link isOwnLogin}); it runs
 *   unless its plan is off. The vendor's API provider (`anthropic` on Claude Code) is a separate
 *   choice.
 * @consumers `subagentCandidateResolver`, `packages/engine/test/subagent-endpoint.test.ts`
 */
export async function resolveSubagentCandidate(
  deps: SubagentCandidateDeps,
  ref: ReturnType<typeof subagentModelCandidates>[number],
) {
  const inherits = isSubagentInheritHarnessId(ref.harnessId);
  const harnessId = inherits ? deps.parentHarnessId : ref.harnessId;
  if (!inherits && planPartner(ref.providerId, harnessId)) {
    try {
      await deps.resolvePlanPartner(harnessId, ref.providerId, ref.modelId, deps.distro);
      const launch = withPlanModelOption(
        await deps.resolveLaunch(harnessId, undefined, deps.distro),
      );
      return [{ ...ref, inherits, harnessId, launch, endpoint: undefined }];
    } catch {
      return [];
    }
  }
  const providerId = inherits
    ? (deps.parentProviderId ?? null)
    : ref.providerId === 'default'
      ? null
      : ref.providerId;
  const endpoint = await deps.resolveEndpoint('acp', harnessId, providerId).catch(() => undefined);
  if (!endpoint) {
    if (providerId && (inherits || !isOwnLogin(harnessId, providerId))) return [];
    const subProviderId = subscriptionProviderForHarness(harnessId);
    const blocked =
      deps.disabledSubscriptions === 'unreadable'
        ? subProviderId !== null && !deps.isDualAuthProvider(subProviderId)
        : deps.isSubscriptionHarnessDisabled(harnessId, deps.disabledSubscriptions);
    if (blocked) return [];
  }
  try {
    const launch = await deps.resolveLaunch(harnessId, endpoint, deps.distro);
    const ownModel = ref.modelId === SUBAGENT_HARNESS_DEFAULT_MODEL_ID ? null : ref.modelId;
    const modelId = inherits ? (deps.parentModelId ?? null) : ownModel;
    if (endpoint && !canUseEndpoint(launch, endpoint, modelId)) return [];
    return [{ ...ref, inherits, harnessId, launch, endpoint }];
  } catch {
    return [];
  }
}

/**
 * @primitive subagentCandidateResolver
 * @invariants
 * - Reads which plans and providers are off each time it is called, so call it again right before a
 *   backup model launches: the user may have switched its provider off while the first model ran.
 * - An unreadable list blocks every harness that runs on a plan. Other harnesses are unaffected.
 * @consumers `DurableChatService.runSubagentForParent`
 */
export function subagentCandidateResolver(
  deps: Omit<SubagentCandidateDeps, 'disabledSubscriptions'> & {
    readonly readDisabledSubscriptions: () => Promise<ReadonlySet<string>>;
  },
  mayRun: (launch: LaunchResolution) => boolean,
) {
  return async (ref: ReturnType<typeof subagentModelCandidates>[number]) => {
    const disabledSubscriptions = await deps
      .readDisabledSubscriptions()
      .catch(() => 'unreadable' as const);
    const found = await resolveSubagentCandidate({ ...deps, disabledSubscriptions }, ref);
    return found.filter(({ launch }) => mayRun(launch)).map((candidate) => ({ ...candidate, ref }));
  };
}

export function applySubagentEndpoint(
  launch: LaunchResolution,
  endpoint: ProviderRecord | undefined,
  apiKey: string | null | undefined,
  controls: {
    readonly modelId: string | null;
    readonly effort: Parameters<typeof applyEndpoint>[4];
  },
  endpointFolder: string,
): { readonly launch: LaunchResolution; readonly endpointEnv?: Readonly<Record<string, string>> } {
  if (!endpoint) return { launch };
  const pointed = applyEndpoint(
    launch,
    endpoint,
    apiKey ?? undefined,
    controls.modelId ?? endpoint.models[0]?.modelId ?? null,
    controls.effort,
    endpointFolder,
  );
  // Never start it on the harness's own login instead: it would run, and bill, somewhere else.
  if (!pointed) throw new Error('The subagent harness cannot use the chosen provider.');
  return { launch: pointed.launch, endpointEnv: pointed.env };
}
