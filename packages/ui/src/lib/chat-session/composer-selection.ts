import {
  type Agent,
  BUILTIN_AGENTS,
  type ChatPermission,
  chatPermission,
  type HarnessModelChoice,
  type HarnessSummary,
  modelIdSchema,
  type PermissionLevel,
  type ReasoningEffort,
} from '@usagii/shared';
import {
  type ComposerPreferences,
  type ComposerRoute,
  type ComposerTarget,
  composerTargetKey,
  createLocalStorageComposerPort,
  type HarnessPickerPreferences,
  readComposerPreferences,
  type SavedSessionModel,
} from '../composer-preferences';
import type { ChatSessionIpc } from '../engine-ipc';
import { createSyncedSignal } from '../sync-signal';
import type { ChatSession, ChatSessionOptions, SessionAgents } from './api';
import type { DraftsBridge } from './drafts-bridge';
import { type ChatState, withoutKey } from './state';

/** What a chat in this distro can use: only the distro's own copy counts. */
function harnessInDistro(harness: HarnessSummary, distro: string): HarnessSummary {
  const { endpointOnly: _onWindows, ...rest } = harness;
  const there = harness.wsl?.find((entry) => entry.distro.toLowerCase() === distro.toLowerCase());
  return {
    ...rest,
    availability: there?.availability ?? 'unavailable',
    blocker: there ? there.blocker : 'binary_not_found',
    verifiedVersion: there?.verifiedVersion ?? null,
    ...(there?.endpointOnly ? { endpointOnly: true as const } : {}),
  };
}

/**
 * @primitive createComposerSelection
 * @invariants
 * - What the next turn runs with: agent, route, harness, model, endpoint, effort and permission.
 * - Agents and permissions are picked per chat; the rest is one saved preference (`ComposerStoragePort`).
 * - A project's or an agent's model replaces the pick for a new chat; the earlier pick comes back after it,
 *   unless the user chose something else meanwhile.
 * @consumers `createChatSession`, `thread-hydration.ts`, `threads.ts`, `sending.ts`, `turn-actions.ts`, `passages.ts`
 */
export function createComposerSelection(deps: {
  readonly state: ChatState;
  readonly ipc: ChatSessionIpc;
  readonly drafts: DraftsBridge;
  readonly options: ChatSessionOptions;
  readonly onPermissionApplied?: (threadId: string) => void;
}) {
  const { ipc, options, onPermissionApplied } = deps;
  const { activeThreadId, activeThread, captureError, life } = deps.state;
  const { draftKey, newSessionProjectId } = deps.drafts;

  /** Agents picked per chat. A chat without a pick goes on with its last turn's, a new one starts with the default. */
  const [agentPicks, setAgentPicks] = createSyncedSignal<ReadonlyMap<string, string>>(new Map());
  const agentSource: SessionAgents = options.agents ?? {
    all: () => BUILTIN_AGENTS,
    menu: () => BUILTIN_AGENTS,
    start: () => 'builder',
  };
  const preset = (): string => {
    const picked = agentPicks().get(draftKey());
    const thread = activeThreadId();
    const wanted =
      picked ??
      (activeThread()?.threadId === thread ? activeThread()?.turns.at(-1)?.presetId : undefined);
    // An agent that left the menu stays with the chats that use it.
    const offered = thread ? agentSource.all() : agentSource.menu();
    return wanted !== undefined && offered.some((agent) => agent.id === wanted)
      ? wanted
      : agentSource.start(thread ? undefined : newSessionProjectId());
  };
  const chatAgents = (): readonly Agent[] => {
    const menu = agentSource.menu();
    const used = agentSource.all().find((agent) => agent.id === preset());
    return !used || menu.some((agent) => agent.id === used.id) ? menu : [...menu, used];
  };
  const setPreset = (id: string): void => {
    setAgentPicks((prev) => new Map(prev).set(draftKey(), id));
    applyModelChoice(agentSource.all().find((agent) => agent.id === id)?.model ?? null);
  };
  const composerStorage = options.composerStorage ?? createLocalStorageComposerPort();
  const initialComposer = readComposerPreferences(composerStorage);
  const [composer, setComposer] = createSyncedSignal(initialComposer);
  // readComposerPreferences turns a saved legacy `openrouter` target into `acp` with no harness,
  // and applyHarnesses() then auto-selects the first available harness.
  const [route, setRouteSignal] = createSyncedSignal<ComposerRoute>(
    initialComposer.lastTarget?.route ?? 'acp',
  );
  const [allHarnesses, setHarnesses] = createSyncedSignal<readonly HarnessSummary[]>([]);
  let shownHarnesses: {
    readonly all: readonly HarnessSummary[];
    readonly distro: string | null;
    readonly list: readonly HarnessSummary[];
  } | null = null;
  /** The harnesses as they are where a chat runs: on Windows, or in the WSL distro of its project. */
  const harnesses = (projectId?: string | null): readonly HarnessSummary[] => {
    const all = allHarnesses();
    if (all.length === 0) return all;
    const distro = options.distro?.(projectId) ?? null;
    if (shownHarnesses?.all !== all || shownHarnesses.distro !== distro) {
      shownHarnesses = {
        all,
        distro,
        list: distro ? all.map((harness) => harnessInDistro(harness, distro)) : all,
      };
    }
    return shownHarnesses.list;
  };
  const [selectedHarnessId, setSelectedHarnessIdSignal] = createSyncedSignal<string | null>(
    initialComposer.lastTarget?.harnessId ?? null,
  );

  const currentTarget = (): ComposerTarget => ({ route: route(), harnessId: selectedHarnessId() });
  const modelId = () => composer().models[composerTargetKey(currentTarget())] ?? null;
  const providerId = () => composer().providers?.[composerTargetKey(currentTarget())] ?? null;
  const effort = () => composer().effort ?? 'default';
  /** Permissions picked per chat. A chat without a pick goes on with its last turn's, a new one starts with the default. */
  const [chatPermissions, setChatPermissions] = createSyncedSignal<
    ReadonlyMap<string, ChatPermission | null>
  >(new Map());
  const permission = (): ChatPermission | null => {
    if (chatPermissions().has(draftKey())) return chatPermissions().get(draftKey()) ?? null;
    const thread = activeThreadId();
    const last =
      activeThread()?.threadId === thread ? activeThread()?.turns.at(-1)?.permission : null;
    const level = last ?? options.projectPermission?.() ?? composer().defaultPermission;
    return level ? chatPermission(level) : null;
  };
  const setPermission = (value: PermissionLevel | null): void => {
    setChatPermissions((prev) =>
      value === null
        ? withoutKey(prev, draftKey())
        : new Map(prev).set(draftKey(), chatPermission(value)),
    );
    const threadId = activeThreadId();
    const effective = value ?? permission();
    if (!effective || !threadId || !ipc.setThreadPermission) return;
    void ipc
      .setThreadPermission({ threadId, permission: effective })
      .then((res) => {
        if (res.applied && !life.disposed) {
          onPermissionApplied?.(threadId);
        }
      })
      .catch(() => undefined);
  };
  const saveComposer = (next: ComposerPreferences): void => {
    setComposer(next);
    composerStorage.save(next);
  };
  const setRoute = (nextRoute: ComposerRoute): void => {
    setRouteSignal(nextRoute);
    saveComposer({
      ...composer(),
      lastTarget: {
        route: nextRoute,
        harnessId: nextRoute === 'acp' ? selectedHarnessId() : null,
      },
    });
  };
  const setSelectedHarnessId = (nextHarnessId: string | null): void => {
    setSelectedHarnessIdSignal(nextHarnessId);
    if (
      composer().lastTarget?.harnessId === nextHarnessId &&
      composer().lastTarget?.route === route()
    ) {
      return;
    }
    saveComposer({
      ...composer(),
      lastTarget: { route: route(), harnessId: nextHarnessId },
    });
  };
  const defaultNewSession = (): SavedSessionModel | null => composer().defaultNewSession ?? null;
  const setDefaultNewSession = (next: SavedSessionModel | null): void => {
    const { defaultNewSession: _prev, ...rest } = composer();
    saveComposer(next ? { ...rest, defaultNewSession: next } : rest);
  };
  const setModelSelection: ChatSession['setModelSelection'] = (
    selection,
    target = currentTarget(),
  ) => {
    const id = selection.modelId;
    const endpoint = selection.providerId ?? null;
    if (id !== null && !modelIdSchema.safeParse(id).success) return;
    if (endpoint !== null && !/^[A-Za-z0-9._:+-]{1,64}$/.test(endpoint)) return;
    const key = composerTargetKey(target);
    const models = { ...composer().models };
    const providers = { ...(composer().providers ?? {}) };
    if (id === null) delete models[key];
    else models[key] = id;
    if (id === null || endpoint === null) delete providers[key];
    else providers[key] = endpoint;
    saveComposer({ ...composer(), models, providers, lastTarget: target });
  };
  const setModelId: ChatSession['setModelId'] = (id, target = currentTarget()) =>
    setModelSelection({ modelId: id, providerId: null }, target);
  const localFavoriteKey = (id: string, target: ComposerTarget) =>
    JSON.stringify([composerTargetKey(target), id]);
  const isLocalFavorite: ChatSession['isLocalFavorite'] = (id, target = currentTarget()) =>
    composer().favorites[localFavoriteKey(id, target)] === true;
  const setLocalFavorite: ChatSession['setLocalFavorite'] = (
    id,
    favorite,
    target = currentTarget(),
  ) => {
    if (!modelIdSchema.safeParse(id).success) return;
    const key = localFavoriteKey(id, target);
    const favorites = { ...composer().favorites };
    if (favorite) favorites[key] = true;
    else delete favorites[key];
    saveComposer({ ...composer(), favorites });
  };
  const turnSelection = (effortOverride?: ReasoningEffort) => {
    const activeRoute = route();
    const chosenModel = modelId();
    const chosenProvider = providerId();
    const chosenEffort = effortOverride ?? composer().effort;
    const chosenPermission = permission();
    return {
      presetId: preset(),
      route: activeRoute,
      harnessId: activeRoute === 'acp' ? selectedHarnessId() : null,
      ...(chosenModel !== null ? { modelId: chosenModel } : {}),
      ...(chosenModel !== null && chosenProvider !== null && activeRoute !== 'fake'
        ? { providerId: chosenProvider }
        : {}),
      ...(chosenEffort !== null ? { effort: chosenEffort } : {}),
      ...(chosenPermission !== null ? { permission: chosenPermission } : {}),
      ...(options.renderMode ? { renderMode: options.renderMode() } : {}),
    };
  };

  const applyHarnesses = (all: readonly HarnessSummary[]): void => {
    setHarnesses(all);
    const list = harnesses();
    const currentId = selectedHarnessId();
    const current = list.find((h) => h.harnessId === currentId);
    if (current?.availability === 'available' || (current?.endpointOnly && providerId())) return;

    // The selected harness is missing or unavailable (uninstalled, or a restored target from an
    // older build). Auto-select the first available harness so Send is never silently blocked;
    // this is in-memory only, so the saved target is not overwritten. With nothing available, a
    // listed-but-unavailable harness stays selected (the composer's no-harness alert explains);
    // one missing from the roster is cleared so no phantom tab is shown.
    const nextId = list.find((h) => h.availability === 'available')?.harnessId ?? null;
    if (nextId === null && current !== undefined) return;
    if (nextId !== currentId) {
      setSelectedHarnessIdSignal(nextId);
    }
  };

  const refreshHarnesses = async (): Promise<void> => {
    try {
      const list = await ipc.listHarnesses();
      if (!life.disposed) {
        applyHarnesses(list);
      }
    } catch (err) {
      captureError(err);
    }
  };

  /** What the composer had picked before a project's own model replaced it. */
  let beforeProject: {
    readonly target: ComposerTarget;
    readonly modelId: string | null;
    readonly providerId: string | null;
    readonly effort: ReasoningEffort | null;
  } | null = null;
  /** The model a new chat has to start with: its project's, else its agent's. */
  const newSessionChoice = (projectId: string | null): HarnessModelChoice | null => {
    const own = projectId ? options.projectModel?.(projectId) : null;
    if (own) return own;
    const agent = agentSource.start(projectId);
    return agentSource.all().find((entry) => entry.id === agent)?.model ?? null;
  };
  /** Puts the chat on a project's or an agent's model; false when there is none or it can't run now. */
  const applyModelChoice = (
    choice: HarnessModelChoice | null,
    projectId?: string | null,
  ): boolean => {
    const usable =
      choice &&
      harnesses(projectId).some(
        (h) =>
          h.harnessId === choice.harnessId &&
          (h.availability === 'available' || (h.endpointOnly && !!choice.providerId)),
      );
    if (choice && usable) {
      beforeProject ??= {
        target: currentTarget(),
        modelId: modelId(),
        providerId: providerId(),
        effort: composer().effort,
      };
      const target: ComposerTarget = { route: 'acp', harnessId: choice.harnessId };
      setRouteSignal('acp');
      setSelectedHarnessIdSignal(choice.harnessId);
      setModelSelection({ modelId: choice.modelId, providerId: choice.providerId }, target);
      saveComposer({ ...composer(), effort: choice.effort });
      return true;
    }
    return false;
  };
  /** Starts a new chat on the model it has to use, or gives back what was picked before one did. */
  const applyProjectModel = (projectId: string | null): boolean => {
    if (applyModelChoice(newSessionChoice(projectId), projectId)) return true;
    const before = beforeProject;
    beforeProject = null;
    if (before) {
      setRouteSignal(before.target.route);
      setSelectedHarnessIdSignal(before.target.harnessId ?? null);
      setModelSelection({ modelId: before.modelId, providerId: before.providerId }, before.target);
      saveComposer({ ...composer(), effort: before.effort });
    }
    return false;
  };

  /** Applies the pinned default route, harness and model for a fresh session, when one is set and usable. */
  const applyDefaultNewSession = (projectId: string | null = null): void => {
    if (applyProjectModel(projectId)) return;
    const pinnedDefault = defaultNewSession();
    if (
      pinnedDefault &&
      (pinnedDefault.route !== 'acp' ||
        harnesses(projectId).some(
          (h) =>
            h.harnessId === pinnedDefault.harnessId &&
            (h.availability === 'available' || (h.endpointOnly && !!pinnedDefault.providerId)),
        ))
    ) {
      const harnessId = pinnedDefault.route === 'acp' ? (pinnedDefault.harnessId ?? null) : null;
      setRouteSignal(pinnedDefault.route);
      setSelectedHarnessIdSignal(harnessId);
      if (pinnedDefault.modelId !== undefined) {
        setModelSelection(
          {
            modelId: pinnedDefault.modelId ?? null,
            providerId: pinnedDefault.providerId ?? null,
          },
          { route: pinnedDefault.route, harnessId },
        );
      }
    }
  };
  /** After the open draft moved to another project: takes that project's model, or gives back the earlier pick. */
  const applyMovedDraft = (projectId: string | null): void => {
    if (beforeProject || newSessionChoice(projectId)) applyDefaultNewSession(projectId);
  };
  /** Forgets the agent and permission picked for a blank draft (no active turn to notify). */
  const dropPicks = (key: string): void => {
    setAgentPicks((prev) => withoutKey(prev, key));
    setChatPermissions((prev) => withoutKey(prev, key));
  };
  /** Hands a sent draft's agent and permission to the thread it created. */
  const movePicks = (from: string, threadId: string, presetId: string): void => {
    setAgentPicks((prev) => new Map(withoutKey(prev, from)).set(threadId, presetId));
    const draftPermission = chatPermissions().get(from);
    if (draftPermission !== undefined) {
      setChatPermissions((prev) => new Map(withoutKey(prev, from)).set(threadId, draftPermission));
    }
  };
  const lastThreadId = () => composer().lastThreadId;
  const rememberThread = (threadId: string): void => {
    if (composer().lastThreadId !== threadId) {
      saveComposer({ ...composer(), lastThreadId: threadId });
    }
  };

  return {
    preset,
    setPreset,
    agents: chatAgents,
    route,
    setRoute,
    selectedHarnessId,
    modelId,
    providerId,
    defaultNewSession,
    setDefaultNewSession,
    effort,
    permission,
    setPermission,
    isLocalFavorite,
    setLocalFavorite,
    harnesses: () => harnesses(),
    harnessPicker: () => composer().harnessPicker,
    setHarnessPicker: (harnessPicker: HarnessPickerPreferences) =>
      saveComposer({ ...composer(), harnessPicker }),
    setSelectedHarnessId: (id: string | null) => {
      beforeProject = null;
      setSelectedHarnessId(id);
    },
    setModelId: (id: string | null, target?: ComposerTarget) => {
      beforeProject = null;
      setModelId(id, target);
    },
    setModelSelection: (
      selection: Parameters<ChatSession['setModelSelection']>[0],
      target?: ComposerTarget,
    ) => {
      beforeProject = null;
      setModelSelection(selection, target);
    },
    setEffort: (value: ReasoningEffort) => saveComposer({ ...composer(), effort: value }),
    appPermission: () => composer().defaultPermission,
    setAppPermission: (defaultPermission: ChatPermission) =>
      saveComposer({ ...composer(), defaultPermission }),
    appModel: (): HarnessModelChoice | null => {
      const pinned = defaultNewSession();
      const before = beforeProject;
      const target = pinned ?? before?.target ?? currentTarget();
      if (target.route !== 'acp' || !target.harnessId) return null;
      const key = composerTargetKey(target);
      return {
        harnessId: target.harnessId,
        modelId: pinned?.modelId ?? before?.modelId ?? composer().models[key] ?? null,
        providerId: pinned?.providerId ?? before?.providerId ?? composer().providers?.[key] ?? null,
        effort: before?.effort ?? composer().effort ?? 'default',
      };
    },
    turnSelection,
    applyHarnesses,
    refreshHarnesses,
    applyDefaultNewSession,
    applyMovedDraft,
    dropPicks,
    movePicks,
    lastThreadId,
    rememberThread,
  };
}

export type ComposerSelection = ReturnType<typeof createComposerSelection>;
export type TurnSelection = ReturnType<ComposerSelection['turnSelection']>;
