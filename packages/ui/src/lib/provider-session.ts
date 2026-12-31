import {
  acceptsProvider,
  type CustomProviderUpsert,
  endpointReach,
  type FetchModelsDiff,
  type HarnessRosterEntry,
  type ModelRouteRecord,
  type PlanAccess,
  type ProviderApiStyle,
  type ProviderRecord,
  type ProviderTestResult,
} from '@usagii/shared';
import type { Accessor } from 'solid-js';
import type { ProviderSessionIpc } from './engine-ipc';
import { createSyncedSignal } from './sync-signal';

/** How often a pending plan sign-in is checked again. */
const PLAN_SIGN_IN_POLL_MS = 3_000;

export type ProviderFilterTab = 'all' | 'favorites' | 'recent';

/** What decides which harnesses can use a provider's key. A provider that isn't saved yet has the id `''`. */
export type KeyProvider = Pick<ProviderRecord, 'providerId' | 'apiStyle'>;

/** A harness an endpoint can be bound to. */
export interface BindingTarget {
  /** direct or the harness id; this is the endpoint's useWith. */
  readonly id: string;
  readonly label: string;
  readonly unavailable?: 'notInstalled' | 'unavailable';
}

export interface ProviderSession {
  readonly loading: Accessor<boolean>;
  readonly busy: Accessor<boolean>;
  readonly errorCode: Accessor<string | null>;
  readonly providers: Accessor<readonly ProviderRecord[]>;
  readonly models: Accessor<readonly ModelRouteRecord[]>;
  readonly harnesses: Accessor<readonly HarnessRosterEntry[]>;
  /**
   * Per plan: the harnesses its vendor allows, whether each is installed, chosen and signed in, its
   * plan models, and why a plan or harness is locked. Empty until the first answer.
   */
  readonly planAccess: Accessor<readonly PlanAccess[]>;
  /** A plan access read is running, so `planAccess()` may be about to change. */
  readonly planAccessLoading: Accessor<boolean>;
  readonly axisTab: Accessor<string>;
  readonly filterTab: Accessor<ProviderFilterTab>;
  readonly searchQuery: Accessor<string>;
  readonly selectedRouteId: Accessor<string | null>;
  readonly lastDiff: (providerId: string) => FetchModelsDiff | undefined;
  readonly filteredModels: Accessor<readonly ModelRouteRecord[]>;
  /** Custom endpoints only (built-in providers excluded). */
  readonly endpoints: Accessor<readonly ProviderRecord[]>;
  /** Latest provider.test result per provider id; cleared when the endpoint changes. */
  readonly testResults: Accessor<Readonly<Record<string, ProviderTestResult>>>;
  /** Provider id whose test request is in flight, if any. */
  readonly testingProviderId: Accessor<string | null>;
  /** Every harness that can use this provider's key. */
  bindingTargets(provider: KeyProvider): readonly BindingTarget[];
  setAxisTab(tab: string): void;
  setFilterTab(tab: ProviderFilterTab): void;
  setSearchQuery(query: string): void;
  load(): Promise<void>;
  probeHarnesses(): Promise<void>;
  fetchModels(providerId: string): Promise<FetchModelsDiff | null>;
  toggleFavorite(routeId: string): Promise<void>;
  toggleHidden(routeId: string): Promise<void>;
  selectRoute(routeId: string): Promise<void>;
  /** Creates an endpoint (no providerId); resolves to the saved record, which carries the id the backend assigned. */
  addCustomProvider(input: CustomProviderUpsert): Promise<ProviderRecord | null>;
  deleteCustomProvider(providerId: string): Promise<void>;
  /** Creates (no providerId) or updates an endpoint; resolves to the saved record or null. */
  saveEndpoint(input: CustomProviderUpsert): Promise<ProviderRecord | null>;
  /** Same as deleteCustomProvider; also forgets the endpoint's test result. */
  deleteEndpoint(providerId: string): Promise<void>;
  /**
   * Persists only `enabled` for a built-in or custom record; resolves to the saved record, or null with the error
   * code set. A failed call leaves the roster as it was.
   */
  setProviderEnabled(providerId: string, enabled: boolean): Promise<ProviderRecord | null>;
  /** Persists only the nickname of a built-in or custom record; null with the error code set on failure. */
  renameProvider(providerId: string, displayName: string): Promise<ProviderRecord | null>;
  /** Updates assigned harnesses (`useWiths`) on any built-in or custom provider. */
  setProviderBindings(
    providerId: string,
    useWiths: readonly string[],
  ): Promise<ProviderRecord | null>;
  /** Asks every partner harness again whether it is signed in. */
  refreshPlanAccess(): Promise<void>;
  /**
   * Call after sending the user to a harness's own sign-in command. The pair shows as signing in and
   * is checked every few seconds until the harness confirms it or the engine gives up.
   */
  startPlanSignIn(providerId: string, harnessId: string): Promise<void>;
  /** Adds or updates a model and its capabilities on any built-in or custom provider. */
  addProviderModel(input: {
    readonly providerId: string;
    readonly modelId: string;
    readonly displayName?: string;
    readonly contextWindow?: number | null;
    readonly maxOutputTokens?: number | null;
    readonly reasoningLevels?: readonly string[];
    readonly inputModalities?: readonly ('text' | 'image' | 'audio' | 'video' | 'pdf')[];
    readonly outputModalities?: readonly ('text' | 'image' | 'audio' | 'video' | 'pdf')[];
    readonly imageGeneration?: boolean;
    readonly toolCalls?: boolean;
  }): Promise<ProviderRecord | null>;
  /** Permanently deletes a model from any built-in or custom provider and refreshes models. */
  removeProviderModel(providerId: string, modelId: string): Promise<ProviderRecord | null>;
  /** Probes an unsaved or saved endpoint URL for discoverable models. */
  probeModels(input: {
    readonly baseUrl: string;
    readonly apiStyle: ProviderApiStyle;
    readonly providerId?: string;
  }): Promise<
    | readonly {
        readonly modelId: string;
        readonly displayName?: string;
        readonly contextWindow?: number | null;
      }[]
    | null
  >;
  /** Sets the `hidden` flag of a route directly; resolves false if the IPC call fails. */
  setModelHidden(routeId: string, hidden: boolean): Promise<boolean>;
  /**
   * Stores the key the user typed into the Settings password field (provider_key_store via IPC) and refreshes the
   * roster. The native masked prompt (provider_key_set) exists in Rust but is not used by the UI yet.
   */
  setKey(providerId: string, key: string): Promise<boolean>;
  /** Removes the stored key; resolves to whether one existed. */
  removeKey(providerId: string): Promise<boolean>;
  /** Sends a 1-token request through the endpoint and records OK / the error. */
  testProvider(providerId: string, modelId?: string): Promise<ProviderTestResult | null>;
  dispose(): void;
}

function errorCodeOf(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const raw = (error as { code?: unknown }).code;
    if (typeof raw === 'string' && raw.length > 0) return raw;
  }
  return 'worker_failed';
}

/** Reactive SolidJS store for M6 two-axis model route switching, provider discovery, and 31-target roster. */
export function createProviderSession(ipc: ProviderSessionIpc): ProviderSession {
  const [loading, setLoading] = createSyncedSignal(false);
  const [busy, setBusy] = createSyncedSignal(false);
  const [errorCode, setErrorCode] = createSyncedSignal<string | null>(null);
  const [providers, setProviders] = createSyncedSignal<readonly ProviderRecord[]>([]);
  const [models, setModels] = createSyncedSignal<readonly ModelRouteRecord[]>([]);
  const [harnesses, setHarnesses] = createSyncedSignal<readonly HarnessRosterEntry[]>([]);
  const [axisTab, setAxisTab] = createSyncedSignal<string>('direct-api');
  const [filterTab, setFilterTab] = createSyncedSignal<ProviderFilterTab>('all');
  const [searchQuery, setSearchQuery] = createSyncedSignal('');
  const [selectedRouteId, setSelectedRouteId] = createSyncedSignal<string | null>(null);
  const [diffs, setDiffs] = createSyncedSignal<Readonly<Record<string, FetchModelsDiff>>>({});
  const [testResults, setTestResults] = createSyncedSignal<
    Readonly<Record<string, ProviderTestResult>>
  >({});
  const [testingProviderId, setTestingProviderId] = createSyncedSignal<string | null>(null);
  const [planAccess, setPlanAccess] = createSyncedSignal<readonly PlanAccess[]>([]);
  const [planAccessLoading, setPlanAccessLoading] = createSyncedSignal(false);
  let disposed = false;
  let planRequest = 0;
  let planTimer: ReturnType<typeof setTimeout> | undefined;

  /** Applies only the newest answer; a failed read keeps the last one (the engine still gates turns). */
  async function readPlanAccess(
    read: (() => Promise<{ readonly access: readonly PlanAccess[] }>) | undefined,
  ): Promise<void> {
    if (!read) return;
    clearTimeout(planTimer);
    const request = ++planRequest;
    setPlanAccessLoading(true);
    let pending: boolean;
    try {
      const { access } = await read();
      if (disposed || request !== planRequest) return;
      setPlanAccess(access);
      pending = access.some((plan) => plan.harnesses.some((h) => h.signIn === 'signing_in'));
    } catch {
      if (disposed || request !== planRequest) return;
      pending = planAccess().some((plan) => plan.harnesses.some((h) => h.signIn === 'signing_in'));
    }
    setPlanAccessLoading(false);
    if (pending) planTimer = setTimeout(() => void loadPlanAccess(false), PLAN_SIGN_IN_POLL_MS);
  }

  const loadPlanAccess = (refresh: boolean): Promise<void> =>
    readPlanAccess(ipc.getPlanAccess && (() => ipc.getPlanAccess?.(refresh) ?? Promise.reject()));

  const endpoints = (): readonly ProviderRecord[] => providers().filter((p) => p.kind === 'custom');

  async function upsertEndpoint(input: CustomProviderUpsert): Promise<ProviderRecord | null> {
    setBusy(true);
    setErrorCode(null);
    try {
      const res = await ipc.upsertProvider(input);
      if (disposed) return null;
      upsertLocal(res.provider);
      forgetTest(res.provider.providerId);
      return res.provider;
    } catch (error) {
      if (!disposed) setErrorCode(errorCodeOf(error));
      return null;
    } finally {
      if (!disposed) setBusy(false);
    }
  }

  async function setEnabled(providerId: string, enabled: boolean): Promise<ProviderRecord | null> {
    setBusy(true);
    setErrorCode(null);
    try {
      const saved = await ipc.setProviderEnabled(providerId, enabled);
      if (disposed) return null;
      upsertLocal(saved);
      if (saved.accessMode === 'subscription') void loadPlanAccess(false);
      return saved;
    } catch (error) {
      if (!disposed) setErrorCode(errorCodeOf(error));
      return null;
    } finally {
      if (!disposed) setBusy(false);
    }
  }

  async function rename(providerId: string, displayName: string): Promise<ProviderRecord | null> {
    if (!ipc.renameProvider) return null;
    setErrorCode(null);
    try {
      const saved = await ipc.renameProvider(providerId, displayName);
      if (disposed) return null;
      upsertLocal(saved);
      return saved;
    } catch (error) {
      if (!disposed) setErrorCode(errorCodeOf(error));
      return null;
    }
  }

  async function setBindings(
    providerId: string,
    useWiths: readonly string[],
  ): Promise<ProviderRecord | null> {
    if (!ipc.setProviderBindings) return null;
    setBusy(true);
    setErrorCode(null);
    try {
      const saved = await ipc.setProviderBindings(providerId, useWiths);
      if (disposed) return null;
      upsertLocal(saved);
      if (saved.accessMode === 'subscription') void loadPlanAccess(false);
      return saved;
    } catch (error) {
      if (!disposed) setErrorCode(errorCodeOf(error));
      return null;
    } finally {
      if (!disposed) setBusy(false);
    }
  }

  async function addModel(input: {
    readonly providerId: string;
    readonly modelId: string;
    readonly displayName?: string;
    readonly contextWindow?: number | null;
    readonly maxOutputTokens?: number | null;
    readonly reasoningLevels?: readonly string[];
    readonly inputModalities?: readonly ('text' | 'image' | 'audio' | 'video' | 'pdf')[];
    readonly outputModalities?: readonly ('text' | 'image' | 'audio' | 'video' | 'pdf')[];
    readonly imageGeneration?: boolean;
    readonly toolCalls?: boolean;
  }): Promise<ProviderRecord | null> {
    if (!ipc.addProviderModel) return null;
    setBusy(true);
    setErrorCode(null);
    try {
      const res = await ipc.addProviderModel({
        providerId: input.providerId,
        modelId: input.modelId,
        ...(input.displayName ? { displayName: input.displayName } : {}),
        ...(input.contextWindow !== undefined ? { contextWindow: input.contextWindow } : {}),
        ...(input.maxOutputTokens !== undefined ? { maxOutputTokens: input.maxOutputTokens } : {}),
        ...(input.reasoningLevels !== undefined
          ? { reasoningLevels: [...input.reasoningLevels] }
          : {}),
        ...(input.inputModalities !== undefined
          ? { inputModalities: [...input.inputModalities] }
          : {}),
        ...(input.outputModalities !== undefined
          ? { outputModalities: [...input.outputModalities] }
          : {}),
        ...(input.imageGeneration !== undefined ? { imageGeneration: input.imageGeneration } : {}),
        ...(input.toolCalls !== undefined ? { toolCalls: input.toolCalls } : {}),
      });
      if (disposed) return null;
      upsertLocal(res.provider);
      setModels(res.models);
      return res.provider;
    } catch (error) {
      if (!disposed) setErrorCode(errorCodeOf(error));
      return null;
    } finally {
      if (!disposed) setBusy(false);
    }
  }

  async function removeModel(providerId: string, modelId: string): Promise<ProviderRecord | null> {
    if (!ipc.removeProviderModel) return null;
    setBusy(true);
    setErrorCode(null);
    try {
      const res = await ipc.removeProviderModel({ providerId, modelId });
      if (disposed) return null;
      upsertLocal(res.provider);
      setModels(res.models);
      return res.provider;
    } catch (error) {
      if (!disposed) setErrorCode(errorCodeOf(error));
      return null;
    } finally {
      if (!disposed) setBusy(false);
    }
  }

  async function probeModels(input: {
    readonly baseUrl: string;
    readonly apiStyle: ProviderApiStyle;
    readonly providerId?: string;
  }) {
    if (!ipc.probeProviderModels) return null;
    setBusy(true);
    setErrorCode(null);
    try {
      const res = await ipc.probeProviderModels(input);
      if (disposed) return null;
      if (!res.ok) {
        setErrorCode(res.errorCode ?? 'worker_failed');
        return null;
      }
      return res.models;
    } catch (error) {
      if (!disposed) setErrorCode(errorCodeOf(error));
      return null;
    } finally {
      if (!disposed) setBusy(false);
    }
  }

  const bindingTargets = (provider: KeyProvider): readonly BindingTarget[] => [
    ...harnesses()
      .filter((h) => acceptsProvider(endpointReach(h.manifest.customEndpoint), provider))
      .map(
        (h): BindingTarget => ({
          id: h.manifest.harnessId,
          label: h.manifest.displayName,
          ...(h.manifest.certification.state === 'available'
            ? {}
            : {
                unavailable:
                  h.binaryPath || h.manifest.certification.verifiedVersion
                    ? 'unavailable'
                    : 'notInstalled',
              }),
        }),
      ),
  ];

  const upsertLocal = (record: ProviderRecord): void => {
    setProviders((prev) => {
      const exists = prev.some((p) => p.providerId === record.providerId);
      return exists
        ? prev.map((p) => (p.providerId === record.providerId ? record : p))
        : [...prev, record];
    });
  };

  const refreshProviders = async (): Promise<void> => {
    try {
      const roster = await ipc.getProviderRoster();
      if (disposed) return;
      setProviders(roster.providers);
      setModels(roster.models);
      setHarnesses(roster.harnesses);
    } catch (error) {
      if (!disposed) setErrorCode(errorCodeOf(error));
    }
  };

  const forgetTest = (providerId: string): void => {
    setTestResults((prev) => {
      if (!(providerId in prev)) return prev;
      const { [providerId]: _dropped, ...rest } = prev;
      return rest;
    });
  };

  const filteredModels = (): readonly ModelRouteRecord[] => {
    const axis = axisTab();
    const filter = filterTab();
    const q = searchQuery().trim().toLowerCase();
    const providerMap = new Map(providers().map((p) => [p.providerId, p]));

    const base = models().filter((m) => {
      if (m.harnessId !== axis && axis !== 'all') return false;
      const prov = providerMap.get(m.providerId);
      if (filter === 'favorites' && !m.favorite) return false;
      if (filter === 'recent' && m.lastUsedAt === null) return false;
      if (filter !== 'all' && m.hidden) return false;
      if (!q) return true;
      return (
        m.modelId.toLowerCase().includes(q) ||
        m.displayName.toLowerCase().includes(q) ||
        m.providerId.toLowerCase().includes(q) ||
        (prov?.displayName.toLowerCase().includes(q) ?? false)
      );
    });

    if (filter === 'recent') {
      return [...base].sort((a, b) => (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0));
    }
    return base;
  };

  async function load(): Promise<void> {
    setLoading(true);
    setErrorCode(null);
    try {
      const roster = await ipc.getProviderRoster();
      if (disposed) return;
      setProviders(roster.providers);
      setModels(roster.models);
      setHarnesses(roster.harnesses);
    } catch (error) {
      if (!disposed) setErrorCode(errorCodeOf(error));
    } finally {
      if (!disposed) setLoading(false);
    }
    // After the roster, and not awaited: it runs harness commands and must not hold up the page.
    if (!disposed) void loadPlanAccess(false);
  }

  async function probeHarnesses(): Promise<void> {
    setBusy(true);
    setErrorCode(null);
    try {
      const res = await ipc.probeHarnesses();
      if (!disposed) setHarnesses(res.harnesses);
      if (!disposed) void loadPlanAccess(true);
    } catch (error) {
      if (!disposed) setErrorCode(errorCodeOf(error));
    } finally {
      if (!disposed) setBusy(false);
    }
  }

  async function fetchModels(providerId: string): Promise<FetchModelsDiff | null> {
    setBusy(true);
    setErrorCode(null);
    try {
      const res = await ipc.fetchProviderModels(providerId);
      if (disposed) return null;
      setDiffs((prev) => ({ ...prev, [providerId]: res.diff }));
      setModels(res.models);
      if (!res.diff.ok && res.diff.errorCode) {
        setErrorCode(res.diff.errorCode);
      } else {
        // A custom endpoint keeps discovered ids on its record; pick them up.
        await refreshProviders();
      }
      return res.diff;
    } catch (error) {
      if (!disposed) setErrorCode(errorCodeOf(error));
      return null;
    } finally {
      if (!disposed) setBusy(false);
    }
  }

  async function updateModel(
    routeId: string,
    patch: { readonly hidden?: boolean; readonly favorite?: boolean; readonly lastUsedAt?: number },
  ): Promise<boolean> {
    setBusy(true);
    setErrorCode(null);
    try {
      const res = await ipc.updateProviderModel({ routeId, ...patch });
      if (disposed) return false;
      setModels((prev) => prev.map((m) => (m.routeId === routeId ? res.model : m)));
      return true;
    } catch (error) {
      if (!disposed) setErrorCode(errorCodeOf(error));
      return false;
    } finally {
      if (!disposed) setBusy(false);
    }
  }

  return {
    loading,
    busy,
    errorCode,
    providers,
    models,
    harnesses,
    planAccess,
    planAccessLoading,
    axisTab,
    filterTab,
    searchQuery,
    selectedRouteId,
    lastDiff: (providerId) => diffs()[providerId],
    filteredModels,
    endpoints,
    testResults,
    testingProviderId,
    bindingTargets,
    setAxisTab,
    setFilterTab,
    setSearchQuery,
    load,
    probeHarnesses,
    fetchModels,
    async toggleFavorite(routeId) {
      const current = models().find((m) => m.routeId === routeId);
      await updateModel(routeId, { favorite: !(current?.favorite ?? false) });
    },
    async toggleHidden(routeId) {
      const current = models().find((m) => m.routeId === routeId);
      await updateModel(routeId, { hidden: !(current?.hidden ?? false) });
    },
    async selectRoute(routeId) {
      setSelectedRouteId(routeId);
      await updateModel(routeId, { lastUsedAt: Date.now() });
    },
    addCustomProvider: upsertEndpoint,
    async deleteCustomProvider(providerId) {
      setBusy(true);
      try {
        const res = await ipc.deleteProvider(providerId);
        if (disposed || !res.removed) return;
        setProviders((prev) => prev.filter((p) => p.providerId !== providerId));
        setModels((prev) => prev.filter((m) => m.providerId !== providerId));
      } catch (error) {
        if (!disposed) setErrorCode(errorCodeOf(error));
      } finally {
        if (!disposed) setBusy(false);
      }
    },
    saveEndpoint: upsertEndpoint,
    setProviderEnabled: setEnabled,
    renameProvider: rename,
    setProviderBindings: setBindings,
    refreshPlanAccess: () => loadPlanAccess(true),
    startPlanSignIn: (providerId, harnessId) =>
      readPlanAccess(
        ipc.startPlanSignIn &&
          (() => ipc.startPlanSignIn?.(providerId, harnessId) ?? Promise.reject()),
      ),
    addProviderModel: addModel,
    removeProviderModel: removeModel,
    probeModels,
    async setModelHidden(routeId, hidden) {
      return updateModel(routeId, { hidden });
    },
    async deleteEndpoint(providerId) {
      setBusy(true);
      try {
        const res = await ipc.deleteProvider(providerId);
        if (disposed || !res.removed) return;
        setProviders((prev) => prev.filter((p) => p.providerId !== providerId));
        setModels((prev) => prev.filter((m) => m.providerId !== providerId));
        forgetTest(providerId);
      } catch (error) {
        if (!disposed) setErrorCode(errorCodeOf(error));
      } finally {
        if (!disposed) setBusy(false);
      }
    },
    async setKey(providerId, key) {
      setErrorCode(null);
      try {
        const saved = await ipc.setProviderKey(providerId, key);
        if (disposed) return false;
        if (saved) {
          await refreshProviders();
          forgetTest(providerId);
        } else {
          setErrorCode('key_save_failed');
        }
        return saved;
      } catch (error) {
        if (!disposed) {
          const code =
            error === 'invalid_key' || error === 'key_install_failed' ? error : 'key_save_failed';
          setErrorCode(code);
        }
        return false;
      }
    },
    async removeKey(providerId) {
      setErrorCode(null);
      try {
        const existed = await ipc.removeProviderKey(providerId);
        if (disposed) return false;
        await refreshProviders();
        forgetTest(providerId);
        return existed;
      } catch {
        if (!disposed) setErrorCode('key_remove_failed');
        return false;
      }
    },
    async testProvider(providerId, modelId) {
      setTestingProviderId(providerId);
      setErrorCode(null);
      try {
        const res = await ipc.testProvider(providerId, modelId);
        if (disposed) return null;
        setTestResults((prev) => ({ ...prev, [providerId]: res }));
        return res;
      } catch (error) {
        if (!disposed) setErrorCode(errorCodeOf(error));
        return null;
      } finally {
        if (!disposed) setTestingProviderId(null);
      }
    },
    dispose() {
      disposed = true;
      clearTimeout(planTimer);
    },
  };
}
