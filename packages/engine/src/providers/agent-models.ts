import { mkdirSync } from 'node:fs';
import {
  BUILTIN_PROVIDER_MODELS,
  modelRouteRecordSchema,
  type ProviderRecord,
  providerBindingsOf,
} from '@usagii/shared';
import { type AcpSessionOption, acpSessionOption } from '../acp/handshake';
import type { HarnessRegistry } from '../acp/registry';
import { harnessEnv } from '../profiles/harness-accounts';
import { applyEndpoint } from './endpoint';
import type { ListedModel } from './model-facts';

const TIMEOUT_MS = 30_000;

export interface AgentModelsOptions {
  readonly registry: Pick<HarnessRegistry, 'checked' | 'getManifest' | 'resolveLaunchable'>;
  readonly getCredential: (providerId: string) => string | undefined;
  /** Where a harness's settings files go. */
  readonly folder: string;
  /** An empty folder the harness is started in. */
  readonly cwd: string;
  readonly ask?: typeof acpSessionOption;
}

/**
 * @primitive AgentModels
 * @invariants The models of a key that only works in its vendor's own harness come from that harness: it is started
 * with the key for this one question, opens an empty session and is stopped. No prompt is sent. A harness that isn't
 * installed or doesn't answer gives null, and one that picks the model itself an empty list.
 * @consumers `backupLists`
 */
export class AgentModels {
  constructor(private readonly options: AgentModelsOptions) {}

  async list(provider: ProviderRecord): Promise<readonly ListedModel[] | null> {
    const { registry, getCredential, folder, cwd } = this.options;
    const harnessId = providerBindingsOf(provider)[0];
    const optionId = harnessId && registry.getManifest(harnessId)?.sessionConfig?.model;
    const key = getCredential(provider.providerId);
    if (!harnessId || !optionId || !key) return [];
    let option: AcpSessionOption | null;
    try {
      await registry.checked();
      const shipped = BUILTIN_PROVIDER_MODELS.find((m) => m.providerId === provider.providerId);
      const pointed = applyEndpoint(
        registry.resolveLaunchable(harnessId, undefined, provider),
        provider,
        key,
        shipped?.modelId ?? 'default',
        null,
        folder,
      );
      if (!pointed) return null;
      mkdirSync(cwd, { recursive: true });
      option = await (this.options.ask ?? acpSessionOption)(
        {
          binaryPath: pointed.launch.binaryPath,
          args: pointed.launch.args,
          env: { ...harnessEnv(process.env, harnessId), ...pointed.env },
          cwd,
          timeoutMs: TIMEOUT_MS,
        },
        optionId,
      );
    } catch {
      // Not installed, or too old.
      return null;
    }
    if (!option) return null;
    return option.choices.flatMap(({ value, name }) =>
      value !== 'default' && modelRouteRecordSchema.shape.modelId.safeParse(value).success
        ? [
            {
              modelId: value,
              displayName: name.slice(0, 128),
              contextWindow: null,
              capabilities: {
                images: 'unknown',
                tools: 'supported',
                reasoningEffort: 'unknown',
                cacheControl: 'unknown',
              },
            },
          ]
        : [],
    );
  }
}
