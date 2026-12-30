import {
  isSubagentInheritHarnessId,
  type ProviderRecord,
  planPartner,
  repoAgentSourceKindSchema,
  SUBAGENT_HARNESS_DEFAULT_MODEL_ID,
  subscriptionProviderForHarness,
  unifiedApiPeerId,
} from '@usagii/shared';
import type { LaunchResolution } from '../acp/registry';
import { applyEndpoint, buildEndpointLaunch } from '../providers/endpoint';
import { SOURCE_HARNESS, SOURCE_PROVIDER } from './repo-agents';
import type { subagentModelCandidates } from './subagent-orchestrator';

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
 * True when a role's provider is only a name for the harness's own login, not a provider the user
 * picked: the harness itself, its own plan or that plan's vendor, or what a repo agent import wrote
 * (OpenCode files put the vendor in front of the model).
 */
function namesOwnLogin(harnessId: string, providerId: string, modelId: string): boolean {
  const plan = subscriptionProviderForHarness(harnessId);
  if (providerId === harnessId) return true;
  if (plan && (providerId === plan || providerId === unifiedApiPeerId(plan))) return true;
  if (harnessId === SOURCE_HARNESS.opencode && modelId.startsWith(`${providerId}/`)) return true;
  return repoAgentSourceKindSchema.options.some(
    (kind) => SOURCE_HARNESS[kind] === harnessId && SOURCE_PROVIDER[kind] === providerId,
  );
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
 * - A provider that only names that own login ({@link namesOwnLogin}) runs on it, unless its plan
 *   is off.
 * @consumers `DurableChatService.runSubagentForParent`,
 *   `packages/engine/test/subagent-endpoint.test.ts`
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
    if (providerId && (inherits || !namesOwnLogin(harnessId, providerId, ref.modelId))) return [];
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
