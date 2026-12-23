/**
 * State for the Harnesses mock. The catalogue (names, commands, websites) is the real `BUILTIN_HARNESS_MANIFESTS`;
 * installs and sign-ins are faked. A harness that carries a subscription shares its state with the Model providers
 * mock, so signing in on one page shows on the other.
 */
import { BUILTIN_HARNESS_MANIFESTS } from '@usagii/shared';
import { createStore, onCleanup } from 'solid-js';
import {
  HARNESSES,
  type MockProvider,
  type ProviderMockApi,
  type SubscriptionState,
} from './provider-mock';

interface HarnessEntry {
  id: string;
  name: string;
  website: string | null;
  command: string;
  args: string;
  version: string;
  /** Offered in the model picker. */
  on: boolean;
  custom: boolean;
  usesKeys: boolean;
  /** Can be told which model to run; the others always use their own. */
  picksModel: boolean;
  /** Looking the program up again. */
  checking: boolean;
  /** Own state, for a harness no provider's subscription is tied to. */
  state: SubscriptionState;
}

export interface MockHarnessRow extends Omit<HarnessEntry, 'state'> {
  readonly state: SubscriptionState;
  readonly installed: boolean;
}

const OFF = new Set(['gemini-cli', 'aider']);
const INSTALLED = new Set([...HARNESSES.map((harness) => harness.id), ...OFF]);

export function createHarnessMock(providers: ProviderMockApi) {
  const [entries, setEntries] = createStore<HarnessEntry[]>(
    BUILTIN_HARNESS_MANIFESTS.map((manifest) => ({
      id: manifest.harnessId,
      // The short name the Model providers page uses.
      name:
        HARNESSES.find((harness) => harness.id === manifest.harnessId)?.name ??
        manifest.displayName,
      website: manifest.vendorDocsUrl,
      command: manifest.executableCandidates.win32[0] ?? manifest.harnessId,
      args: manifest.acpArgs.join(' '),
      version: '1.0.0',
      on: !OFF.has(manifest.harnessId),
      custom: false,
      usesKeys: manifest.customEndpoint !== undefined && !manifest.models?.length,
      picksModel: manifest.capabilities.modelSelection || manifest.customEndpoint !== undefined,
      checking: false,
      state: INSTALLED.has(manifest.harnessId)
        ? ('signed_in' as const)
        : ('not_installed' as const),
    })),
  );
  const timers = new Set<ReturnType<typeof setTimeout>>();
  onCleanup(() => {
    for (const timer of timers) clearTimeout(timer);
  });
  const edit = (id: string, change: (entry: HarnessEntry) => void) =>
    setEntries((draft) => {
      const entry = draft.find((candidate) => candidate.id === id);
      if (entry) change(entry);
    });
  const settle = (id: string, now: SubscriptionState, then: SubscriptionState) => {
    edit(id, (entry) => {
      entry.state = now;
    });
    const timer = setTimeout(() => {
      timers.delete(timer);
      edit(id, (entry) => {
        entry.state = then;
      });
    }, 1500);
    timers.add(timer);
  };
  const linked = (id: string): MockProvider | undefined => {
    const accounts = providers.providers.filter(
      (provider) => provider.subscription?.harnessId === id,
    );
    return accounts.find((provider) => provider.subscription?.state === 'signed_in') ?? accounts[0];
  };

  const rows = (): MockHarnessRow[] =>
    entries.map((entry) => {
      const state = linked(entry.id)?.subscription?.state ?? entry.state;
      return {
        ...entry,
        state,
        installed: state !== 'not_installed' && state !== 'installing',
      };
    });

  return {
    rows,
    edit,
    /** Moves one entry to where another one is. */
    move: (id: string, targetId: string) =>
      setEntries((draft) => {
        const from = draft.findIndex((entry) => entry.id === id);
        const to = draft.findIndex((entry) => entry.id === targetId);
        if (from < 0 || to < 0 || from === to) return;
        const [entry] = draft.splice(from, 1);
        if (entry) draft.splice(to, 0, entry);
      }),
    install: (id: string) => {
      const provider = linked(id);
      if (provider) providers.installHarness(provider.id);
      // Without a subscription there is nothing to sign in to.
      else settle(id, 'installing', 'signed_in');
    },
    signIn: (id: string) => {
      const provider = linked(id);
      if (provider) providers.signIn(provider.id);
      else settle(id, 'signing_in', 'signed_in');
    },
    signOut: (id: string) => {
      const provider = linked(id);
      if (provider) providers.signOut(provider.id);
      else
        edit(id, (entry) => {
          entry.state = 'signed_out';
        });
    },
    /** Looks for the program again, e.g. after an update outside the app. */
    recheck: (id: string) => {
      const set = (checking: boolean) =>
        edit(id, (entry) => {
          entry.checking = checking;
        });
      set(true);
      const timer = setTimeout(() => {
        timers.delete(timer);
        set(false);
      }, 1000);
      timers.add(timer);
    },
    addCustom: (name: string, command: string, args: string) =>
      setEntries((draft) => {
        draft.unshift({
          id: `custom:${Date.now().toString(36)}`,
          name,
          website: null,
          command,
          args,
          version: '',
          on: true,
          custom: true,
          usesKeys: false,
          picksModel: false,
          checking: false,
          state: 'signed_in',
        });
      }),
    remove: (id: string) =>
      setEntries((draft) => {
        const index = draft.findIndex((entry) => entry.id === id);
        if (index >= 0) draft.splice(index, 1);
      }),
    /** Providers that can run through this harness now. */
    providersOf: (id: string): MockProvider[] => {
      const styles = HARNESSES.find((harness) => harness.id === id)?.styles ?? [];
      return providers
        .mine()
        .filter(
          (provider) =>
            provider.on &&
            ((provider.subscription?.harnesses.includes(id) &&
              provider.subscription.state === 'signed_in') ||
              ((provider.hasKey || provider.kind !== 'builtin') &&
                provider.harnesses.includes(id) &&
                styles.includes(provider.apiStyle))),
        );
    },
  };
}

export type HarnessMockApi = ReturnType<typeof createHarnessMock>;
