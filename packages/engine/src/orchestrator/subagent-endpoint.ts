import {
  isSubagentInheritHarnessId,
  type ProviderRecord,
  planPartner,
  subscriptionProviderForHarness,
} from '@usagii/shared';
import type { LaunchResolution } from '../acp/registry';
import { applyEndpoint } from '../providers/endpoint';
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
    const subProviderId = subscriptionProviderForHarness(harnessId);
    const blocked =
      deps.disabledSubscriptions === 'unreadable'
        ? subProviderId !== null && !deps.isDualAuthProvider(subProviderId)
        : deps.isSubscriptionHarnessDisabled(harnessId, deps.disabledSubscriptions);
    if (blocked) return [];
  }
  try {
    const launch = await deps.resolveLaunch(harnessId, endpoint, deps.distro);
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
  return pointed ? { launch: pointed.launch, endpointEnv: pointed.env } : { launch };
}
