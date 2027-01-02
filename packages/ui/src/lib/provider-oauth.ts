import type { OAuthAccountStatus } from '@usagii/shared';
import type { AppRpc } from './app-rpc';
import { createSyncedSignal } from './sync-signal';

/**
 * @primitive ProviderOAuthClient
 * @invariants
 * - Mirrors the engine's `ProviderOAuthService` over `AppRpc` (`providers.oauth.*`).
 * - Stores only renderer-safe status metadata (never access tokens, refresh tokens, or ID tokens).
 * - Opens the authorization URL only through the caller-supplied `openLink` external opener.
 * @consumers `AppShell` (one instance), `DirectOAuthRow`, `HarnessesPage`
 */
export interface ProviderOAuthClient {
  of(providerId: string): OAuthAccountStatus | undefined;
  loaded(): boolean;
  load(): Promise<void>;
  start(providerId: string, mode?: 'new' | 'reauth'): Promise<void>;
  cancel(providerId: string): Promise<void>;
  signOut(providerId: string): Promise<OAuthAccountStatus | null>;
  refreshModels(providerId: string): Promise<void>;
  authenticateHarness(harnessId: string, methodId: string): Promise<boolean>;
  dispose(): void;
}

/**
 * @primitive createProviderOAuthClient
 * @invariants
 * - Mirrors the engine's `ProviderOAuthService` over `AppRpc` (`providers.oauth.*`).
 * - Stores only renderer-safe status metadata (never access tokens, refresh tokens, or ID tokens).
 * - Opens authorization URLs strictly via `openLink`; cancels the flow if opening the browser fails or returns `false`.
 * @consumers `createShellHarnessClients`, `DirectOAuthRow`, `HarnessesPage`
 */
export function createProviderOAuthClient(
  rpc: AppRpc,
  openLink: (url: string) => unknown = () => undefined,
  onSignedIn: (providerId: string) => void = () => undefined,
): ProviderOAuthClient {
  const [byId, setById] = createSyncedSignal<ReadonlyMap<string, OAuthAccountStatus>>(new Map());
  const [loaded, setLoaded] = createSyncedSignal(false);

  const upsert = (account: OAuthAccountStatus): void => {
    const prev = byId().get(account.providerId);
    setById(new Map(byId()).set(account.providerId, account));
    if (prev?.status !== 'signed_in' && account.status === 'signed_in') {
      onSignedIn(account.providerId);
    }
  };

  const load = async (): Promise<void> => {
    try {
      const { accounts } = await rpc.call('providers.oauth.status');
      setById(new Map(accounts.map((a) => [a.providerId, a])));
      setLoaded(true);
    } catch {
      // Engine may be older or restarting; `onReconnect` retries.
    }
  };

  const cancel = async (providerId: string): Promise<void> => {
    try {
      const { account } = await rpc.call('providers.oauth.cancel', { providerId });
      upsert(account);
    } catch {
      const current = byId().get(providerId);
      if (current?.status === 'signing_in') {
        upsert({ providerId, status: 'signed_out', models: current.models });
      }
    }
  };

  const stopEvents = rpc.on('providers.oauth.changed', ({ account }) => upsert(account));
  const stopReconnect = rpc.onReconnect(() => void load());

  return {
    of: (providerId) => byId().get(providerId),
    loaded,
    load,
    start: async (providerId, mode) => {
      const { url, account } = await rpc.call('providers.oauth.start', {
        providerId,
        ...(mode ? { mode } : {}),
      });
      upsert(account);
      let opened: unknown;
      try {
        opened = await openLink(url);
      } catch (error) {
        await cancel(providerId);
        throw error;
      }
      if (opened === false) {
        await cancel(providerId);
        throw new Error('open_external_failed');
      }
    },
    cancel,
    signOut: async (providerId) => {
      try {
        const { account } = await rpc.call('providers.oauth.signOut', { providerId });
        upsert(account);
        return account;
      } catch {
        return null;
      }
    },
    refreshModels: async (providerId) => {
      try {
        const { models } = await rpc.call('providers.oauth.models', { providerId });
        const current = byId().get(providerId);
        if (current) upsert({ ...current, models });
      } catch {
        // Leave existing models intact.
      }
    },
    authenticateHarness: async (harnessId, methodId) => {
      try {
        const { ok } = await rpc.call('harnesses.authenticate', { harnessId, methodId });
        return ok;
      } catch {
        return false;
      }
    },
    dispose: () => {
      stopEvents();
      stopReconnect();
    },
  };
}
