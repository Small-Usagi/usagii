import type {
  Profile,
  ProfileColor,
  ProfileIcon,
  ProfileList,
  ProfileSwitchWhen,
  ProfileWork,
  ProjectSharing,
  SettingsGroup,
} from '@usagii/shared';
import { createContext, useContext } from 'solid-js';
import { AppCallError, type AppRpc } from './app-rpc';
import { forgetProfileStorage } from './profile-storage';
import { createSyncedSignal } from './sync-signal';

export interface ProfileLook {
  readonly name: string;
  readonly icon: ProfileIcon;
  readonly color: ProfileColor;
  /** Shown instead of the icon and color. */
  readonly image?: string | undefined;
}

/** `image: null` removes the image. */
export type ProfileLookChange = Partial<Omit<ProfileLook, 'image'>> & {
  readonly image?: string | null | undefined;
};

/** What a switch would stop, and where it would go. */
export interface BusySwitch {
  readonly target: Profile;
  readonly work: ProfileWork;
}

/**
 * Harnesses nobody has seen keep two accounts apart on Windows. Signing in to one of these may replace the sign-in of
 * another profile.
 */
const MAY_SHARE_SIGN_IN: ReadonlySet<string> = new Set([
  'copilot-cli',
  'kiro-cli',
  'devin',
  'blackbox',
  'aider',
]);

/** Survives the reload of a switch: the profile that opens Settings > Providers when it is there. */
const OPEN_PROVIDERS_KEY = 'usagii.openProvidersIn';

type WindowStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;

const windowStorage = (kind: 'localStorage' | 'sessionStorage'): WindowStorage | undefined => {
  try {
    return typeof window === 'undefined' ? undefined : window[kind];
  } catch {
    return undefined;
  }
};

/**
 * @primitive ProfileSession
 * @invariants
 * - Mirrors the engine's profile list; `profiles.changed` and a reconnect keep it current. Nothing is guessed: until the
 *   first answer there is no open profile.
 * - `switchTo` asks the engine first. Running work ends in `busy`, and only the user's choice there stops or waits for it.
 * - A finished switch reloads the window, so nothing here cleans up after one.
 * @consumers `AppShell` (one instance), `<ProfileSwitcher />`, `<ProfileNotes />`, `ProfilesPage`, `ProvidersPage`,
 *   `HarnessesPage`, `packages/ui/test/profiles.test.tsx`
 */
export interface ProfileSession {
  list(): readonly Profile[];
  open(): Profile | undefined;
  /** More than one, so it matters which one is open. */
  several(): boolean;
  /** Opens as soon as the running chats are finished. */
  waitingFor(): Profile | undefined;
  /** Could not start, so another one was opened. */
  failed(): Profile | undefined;
  busy(): BusySwitch | undefined;
  closeBusy(): void;
  /** Error code of the last switch, until the next one. */
  switchError(): string | undefined;
  switchTo(id: string, when?: ProfileSwitchWhen, openProviders?: boolean): Promise<void>;
  cancelWaiting(): void;
  dismissFailed(): void;
  /** These reject with `AppCallError`. */
  create(look: ProfileLook): Promise<Profile>;
  update(id: string, change: ProfileLookChange): Promise<void>;
  remove(id: string): Promise<void>;
  /** Whether signing in to this harness may sign the user out in another profile. */
  mayShareSignIn(harnessId: string): boolean;
  /** Whether the open profile keeps this group to itself; `undefined` while no settings are shared. */
  ownSettings(group: SettingsGroup): boolean | undefined;
  /** Rejects with `AppCallError`. */
  setOwnSettings(group: SettingsGroup, own: boolean): Promise<void>;
  /** What all profiles have of this project; `undefined` while there is nobody to share with. */
  projectSharing(projectId: string): ProjectSharing | undefined;
  /** Rejects with `AppCallError`. */
  shareProject(projectId: string, share: ProjectSharing): Promise<void>;
  /** After sessions of other profiles came in. Returns how to stop listening. */
  onSessionsArrived(run: () => void): () => void;
  /** True once after "Create and switch", in the profile that was created. */
  takeOpenProviders(): boolean;
  dispose(): void;
}

export function createProfileSession(
  rpc: AppRpc,
  stores: { readonly local?: WindowStorage; readonly session?: WindowStorage } = {
    local: windowStorage('localStorage'),
    session: windowStorage('sessionStorage'),
  },
): ProfileSession {
  const [state, setState] = createSyncedSignal<ProfileList | undefined>(undefined);
  const [busy, setBusy] = createSyncedSignal<BusySwitch | undefined>(undefined);
  const [switchError, setSwitchError] = createSyncedSignal<string | undefined>(undefined);
  let providersAfter = false;
  // Read once, at the start: the window that asked for the switch also sees the new profile, just before it reloads.
  let arrivedFor: string | undefined;
  try {
    arrivedFor = stores.session?.getItem(OPEN_PROVIDERS_KEY) ?? undefined;
  } catch {
    arrivedFor = undefined;
  }

  const byId = (id: string | undefined): Profile | undefined =>
    id === undefined ? undefined : state()?.profiles.find((profile) => profile.id === id);
  let changes = 0;
  const apply = (next: ProfileList): void => {
    changes += 1;
    setState(next);
  };
  const load = async (): Promise<void> => {
    const before = changes;
    try {
      const next = await rpc.call('profiles.list');
      // A change that arrived meanwhile is newer.
      if (before === changes) apply(next);
    } catch {
      // `onReconnect` asks again.
    }
  };
  const stopEvents = rpc.on('profiles.changed', apply);
  const stopReconnect = rpc.onReconnect(() => void load());
  void load();

  const rememberProviders = (id: string | undefined): void => {
    try {
      if (id === undefined) stores.session?.removeItem(OPEN_PROVIDERS_KEY);
      else stores.session?.setItem(OPEN_PROVIDERS_KEY, id);
    } catch {
      // Only saves the user two clicks.
    }
  };

  return {
    list: () => state()?.profiles ?? [],
    open: () => byId(state()?.openId),
    several: () => (state()?.profiles.length ?? 0) > 1,
    waitingFor: () => byId(state()?.waitingFor),
    failed: () => byId(state()?.failedId),
    busy,
    closeBusy: () => {
      setBusy(undefined);
      providersAfter = false;
    },
    switchError,
    switchTo: async (id, when = 'ask', openProviders = false) => {
      if (when === 'ask') providersAfter = openProviders;
      setSwitchError(undefined);
      // Written before the call: the window may reload before the answer is handled.
      rememberProviders(providersAfter ? id : undefined);
      try {
        const result = await rpc.call('profiles.switch', { id, when });
        const target = byId(id);
        setBusy(result.status === 'busy' && target ? { target, work: result.work } : undefined);
      } catch (error) {
        rememberProviders(undefined);
        setBusy(undefined);
        setSwitchError(error instanceof AppCallError ? error.code : 'failed');
      }
    },
    cancelWaiting: () => {
      rememberProviders(undefined);
      rpc.call('profiles.cancelSwitch').catch(() => undefined);
    },
    dismissFailed: () => {
      rpc.call('profiles.dismissFailed').catch(() => undefined);
    },
    create: async (look) => (await rpc.call('profiles.create', look)).profile,
    update: async (id, change) => {
      await rpc.call('profiles.update', { id, ...change });
    },
    remove: async (id) => {
      const left = (state()?.profiles ?? []).filter((profile) => profile.id !== id);
      await rpc.call('profiles.delete', { id });
      if (!stores.local) return;
      try {
        forgetProfileStorage(
          stores.local,
          left.map((profile) => profile.id),
        );
      } catch {
        // The profile is gone; what the window remembered of it is never read again.
      }
    },
    mayShareSignIn: (harnessId) =>
      (state()?.profiles.length ?? 0) > 1 && MAY_SHARE_SIGN_IN.has(harnessId),
    ownSettings: (group) => state()?.ownSettings?.includes(group),
    setOwnSettings: async (group, own) => {
      await rpc.call('profiles.setOwnSettings', { group, own });
    },
    projectSharing: (projectId) => {
      const now = state();
      if (!now?.sharedProjects || now.profiles.length < 2) return undefined;
      if (now.sharedSessions?.includes(projectId)) return 'sessions';
      return now.sharedProjects.includes(projectId) ? 'project' : 'nothing';
    },
    shareProject: async (projectId, share) => {
      await rpc.call('profiles.shareProject', { projectId, share });
    },
    onSessionsArrived: (run) => rpc.on('profiles.sessionsArrived', run),
    takeOpenProviders: () => {
      if (arrivedFor === undefined || arrivedFor !== state()?.openId) return false;
      arrivedFor = undefined;
      rememberProviders(undefined);
      return true;
    },
    dispose: () => {
      stopEvents();
      stopReconnect();
    },
  };
}

export const ProfileSessionContext = createContext<ProfileSession | null>(null);

/** The profiles of the running shell; `null` where there are none, e.g. in a page shown on its own. */
export function useProfiles(): ProfileSession | null {
  return useContext(ProfileSessionContext);
}
