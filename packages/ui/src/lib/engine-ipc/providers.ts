import type { EngineTransport, PayloadOf } from './transport';

export interface ProviderSessionIpc {
  getProviderRoster(): Promise<PayloadOf<'provider.roster'>>;
  upsertProvider(input: PayloadOf<'provider.upsert'>): Promise<PayloadOf<'provider.upsert.result'>>;
  /** Persists only the `enabled` flag of a built-in or custom record; resolves to the saved record. */
  setProviderEnabled(
    providerId: string,
    enabled: boolean,
  ): Promise<PayloadOf<'provider.enable.result'>['provider']>;
  /** Persists only the nickname of a built-in or custom record; resolves to the saved record. */
  renameProvider?(
    providerId: string,
    displayName: string,
  ): Promise<PayloadOf<'provider.rename.result'>['provider']>;
  /** Updates assigned harnesses (`useWiths`) on any built-in or custom provider. */
  setProviderBindings?(
    providerId: string,
    useWiths: readonly string[],
  ): Promise<PayloadOf<'provider.bindings.set.result'>['provider']>;
  /** Where each plan may run and its sign-in state per harness; `refresh` re-asks every harness. */
  getPlanAccess?(refresh: boolean): Promise<PayloadOf<'provider.plan.access'>>;
  /** Marks a pair as signing in, so its state is re-checked until the harness confirms it. */
  startPlanSignIn?(
    providerId: string,
    harnessId: string,
  ): Promise<PayloadOf<'provider.plan.access'>>;
  deleteProvider(providerId: string): Promise<PayloadOf<'provider.delete.result'>>;
  fetchProviderModels(providerId: string): Promise<PayloadOf<'provider.models.fetch.result'>>;
  /** Probes an endpoint URL for models before saving a custom provider. */
  probeProviderModels?(
    input: PayloadOf<'provider.models.probe'>,
  ): Promise<PayloadOf<'provider.models.probe.result'>>;
  /** Adds a custom model to any built-in or custom provider. */
  addProviderModel?(
    input: PayloadOf<'provider.model.add'>,
  ): Promise<PayloadOf<'provider.model.add.result'>>;
  /** Permanently removes a model from any built-in or custom provider. */
  removeProviderModel?(
    input: PayloadOf<'provider.model.remove'>,
  ): Promise<PayloadOf<'provider.model.remove.result'>>;
  updateProviderModel(
    input: PayloadOf<'provider.model.update'>,
  ): Promise<PayloadOf<'provider.model.update.result'>>;
  probeHarnesses(): Promise<PayloadOf<'harness.probe.result'>>;
  /** Sends a one-token request through the endpoint; the result never carries a key. */
  testProvider(providerId: string, modelId?: string): Promise<PayloadOf<'provider.test.result'>>;
  /**
   * Sends the given key to the dedicated provider_key_store Tauri command, which stores it in Credential Manager and
   * installs it in the engine. The key comes from a webview password field; the native masked prompt is not wired.
   */
  setProviderKey(providerId: string, key: string): Promise<boolean>;
  /** Deletes the stored key and drops it from the engine; resolves to whether one existed. */
  removeProviderKey(providerId: string): Promise<boolean>;
  /** Whether a key is stored in Credential Manager (never the key). */
  hasProviderKey(providerId: string): Promise<boolean>;
}

export function createProviderIpc(transport: EngineTransport): ProviderSessionIpc {
  const { invoke, request } = transport;

  return {
    getProviderRoster(): Promise<PayloadOf<'provider.roster'>> {
      return request('provider.roster.get', {}, 'provider.roster');
    },

    upsertProvider(
      input: PayloadOf<'provider.upsert'>,
    ): Promise<PayloadOf<'provider.upsert.result'>> {
      return request('provider.upsert', input, 'provider.upsert.result');
    },

    async setProviderEnabled(providerId: string, enabled: boolean) {
      const reply = await request(
        'provider.enable',
        { providerId, enabled },
        'provider.enable.result',
      );
      return reply.provider;
    },

    async renameProvider(providerId: string, displayName: string) {
      const reply = await request(
        'provider.rename',
        { providerId, displayName },
        'provider.rename.result',
      );
      return reply.provider;
    },

    async setProviderBindings(providerId: string, useWiths: readonly string[]) {
      const reply = await request(
        'provider.bindings.set',
        { providerId, useWiths: [...useWiths] },
        'provider.bindings.set.result',
      );
      return reply.provider;
    },

    getPlanAccess(refresh: boolean): Promise<PayloadOf<'provider.plan.access'>> {
      return request('provider.plan.access.get', { refresh }, 'provider.plan.access');
    },

    startPlanSignIn(
      providerId: string,
      harnessId: string,
    ): Promise<PayloadOf<'provider.plan.access'>> {
      return request(
        'provider.plan.signin.start',
        { providerId, harnessId },
        'provider.plan.access',
      );
    },

    deleteProvider(providerId: string): Promise<PayloadOf<'provider.delete.result'>> {
      return request('provider.delete', { providerId }, 'provider.delete.result');
    },

    fetchProviderModels(providerId: string): Promise<PayloadOf<'provider.models.fetch.result'>> {
      return request('provider.models.fetch', { providerId }, 'provider.models.fetch.result');
    },

    probeProviderModels(
      input: PayloadOf<'provider.models.probe'>,
    ): Promise<PayloadOf<'provider.models.probe.result'>> {
      return request('provider.models.probe', input, 'provider.models.probe.result');
    },

    addProviderModel(
      input: PayloadOf<'provider.model.add'>,
    ): Promise<PayloadOf<'provider.model.add.result'>> {
      return request('provider.model.add', input, 'provider.model.add.result');
    },

    removeProviderModel(
      input: PayloadOf<'provider.model.remove'>,
    ): Promise<PayloadOf<'provider.model.remove.result'>> {
      return request('provider.model.remove', input, 'provider.model.remove.result');
    },

    updateProviderModel(
      input: PayloadOf<'provider.model.update'>,
    ): Promise<PayloadOf<'provider.model.update.result'>> {
      return request('provider.model.update', input, 'provider.model.update.result');
    },

    probeHarnesses(): Promise<PayloadOf<'harness.probe.result'>> {
      return request('harness.probe', {}, 'harness.probe.result');
    },

    testProvider(providerId: string, modelId?: string): Promise<PayloadOf<'provider.test.result'>> {
      return request(
        'provider.test',
        modelId === undefined ? { providerId } : { providerId, modelId },
        'provider.test.result',
      );
    },

    async setProviderKey(providerId: string, key: string): Promise<boolean> {
      return Boolean(await invoke('provider_key_store', { providerId, key }));
    },

    async removeProviderKey(providerId: string): Promise<boolean> {
      return Boolean(await invoke('provider_key_remove', { providerId }));
    },

    async hasProviderKey(providerId: string): Promise<boolean> {
      return Boolean(await invoke('provider_key_has', { providerId }));
    },
  };
}
