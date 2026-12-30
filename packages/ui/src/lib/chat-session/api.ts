/** The public contract of `createChatSession`: its options, and its reads plus commands. */
import type {
  Agent,
  ApprovalDecision,
  BlobMediaType,
  ChatPermission,
  HarnessModelChoice,
  JsonPatchOp,
  PermissionLevel,
  QueuedFollowUpItem,
  ReasoningEffort,
  SearchHitItem,
  SendQueueMode,
  SwitchReplayMode,
  ThreadFilter,
  ToolOutputRef,
} from '@usagii/shared';
import type { AhpClient } from '../ahp-client';
import type {
  ComposerRoute,
  ComposerStoragePort,
  ComposerTarget,
  HarnessPickerPreferences,
  SavedSessionModel,
} from '../composer-preferences';
import type { PayloadOf } from '../engine-ipc';
import type { DraftStorage } from '../new-session-drafts';
import type { DraftPosition, OrderedDraftState } from '../ordered-draft';
import type { PassageAnchor } from '../passage-anchor';
import type { ChatReadModel } from './read-model';
import type { NewSessionCheckout, SavedNote } from './types';

export interface ChatSessionOptions {
  readonly pollIntervalMs?: number;
  readonly composerStorage?: ComposerStoragePort;
  /** Keeps unsent new sessions across restarts. Without it they last until the app closes. */
  readonly draftStorage?: DraftStorage;
  /**
   * AHP client (desktop). When live, stop, approvals, checklist toggles and AHP-expressible sends
   * go through AHP; v1 stays authoritative for snapshots, streamed text and checklist revisions,
   * and every other case falls back to v1.
   */
  readonly ahp?: AhpClient;
  /** The permission level of the open chat's project, when it sets its own. */
  readonly projectPermission?: () => PermissionLevel | null;
  /** The WSL distro the project of a new chat lives in; without `projectId`, the open chat's project. */
  readonly distro?: (projectId?: string | null) => string | null;
  /** The model new chats of a project start with, when it sets its own. */
  readonly projectModel?: (projectId: string) => HarnessModelChoice | null;
  /** The agents a chat can use. Omitted: Build and Ask. */
  readonly agents?: SessionAgents;
  /** Optional dynamic render mode resolver (`auto` vs `text-only` when visual responses are disabled). */
  readonly renderMode?: () => 'auto' | 'cards' | 'text-only';
  /**
   * Runs when sending a new-session draft creates its thread, before the first turn is sent, so the
   * host can bind the thread to the draft's project (its worktree root). `projectId` is null for the
   * Workspace draft.
   */
  readonly onNewSessionThreadCreated?: (
    threadId: string,
    projectId: string | null,
  ) => Promise<NewSessionCheckout | undefined> | NewSessionCheckout | undefined;
}

/** Where a chat session gets its agents from. */
export interface SessionAgents {
  /** Every agent, also those not in the menu. */
  readonly all: () => readonly Agent[];
  /** The menu of the open chat's project. */
  readonly menu: () => readonly Agent[];
  /** The agent new sessions of a project start with; without `projectId`, the open chat's project. */
  readonly start: (projectId?: string | null) => string;
}

export interface ChatSession extends ChatReadModel {
  readonly setPreset: (preset: string) => void;
  readonly setRoute: (route: ComposerRoute) => void;
  readonly setHarnessPicker: (preferences: HarnessPickerPreferences) => void;
  readonly setSelectedHarnessId: (harnessId: string | null) => void;
  readonly setModelId: (modelId: string | null, target?: ComposerTarget) => void;
  /** Chooses a model and the endpoint it belongs to in one step (D7). */
  readonly setModelSelection: (
    selection: { readonly modelId: string | null; readonly providerId?: string | null },
    target?: ComposerTarget,
  ) => void;
  readonly setDefaultNewSession?: (next: SavedSessionModel | null) => void;
  readonly setEffort: (effort: ReasoningEffort) => void;
  /** Changes this chat only. */
  readonly setPermission: (permission: PermissionLevel | null) => void;
  readonly setAppPermission?: (permission: ChatPermission) => void;
  readonly setLocalFavorite: (modelId: string, favorite: boolean, target?: ComposerTarget) => void;
  /**
   * Re-reads `approval.list` for `threadId` (default: the active thread) and updates
   * `pendingApprovals` when it is still active. For approvals that open without a running turn
   * (user `/spawn:` dispatches), which no AHP gate event announces.
   */
  readonly refreshApprovals: (threadId?: string) => Promise<void>;
  /** Clears `errorCode` once the user has read it. */
  dismissError(): void;
  readonly setSwitchReplayOverride: (mode: SwitchReplayMode | null) => void;
  readonly load: () => Promise<void>;
  readonly refreshThreads: () => Promise<void>;
  readonly refreshHarnesses: () => Promise<void>;
  readonly switchThreadHarness: (
    targetRoute: ComposerRoute,
    targetHarnessId?: string | null,
    options?: {
      readonly replayMode?: SwitchReplayMode;
      readonly targetModelId?: string | null;
      readonly targetProviderId?: string | null;
    },
  ) => Promise<boolean>;
  readonly respondToApproval: (requestId: string, decision: ApprovalDecision) => Promise<void>;
  readonly setThreadWorktree: (rootPath: string) => Promise<boolean>;
  readonly setFilter: (next: ThreadFilter) => Promise<void>;
  readonly createAndOpenThread: (title: string) => Promise<string | null>;
  /**
   * Opens a blank new-session draft in a project (null or omitted: the Workspace, no project). A
   * draft with anything in it is kept and stays in `newSessionDrafts`. The thread is created when
   * the first message is sent.
   */
  readonly startNewSession: (projectId?: string | null) => void;
  /** Goes back to one of `newSessionDrafts`; a no-op when it is gone. */
  readonly openNewSessionDraft?: (id: string) => void;
  /**
   * Writes waiting draft changes now, and loads the saved drafts if that has not worked yet. Run it
   * before the app closes and after the engine comes back.
   */
  readonly syncDrafts?: () => Promise<void>;
  /**
   * Moves the open new-session draft to another project (null: the Workspace), carrying what is
   * typed. Drafts already in that project are left alone. No-op while a thread is open. Optional
   * for test doubles.
   */
  readonly retargetNewSession?: (projectId: string | null) => void;
  /**
   * Called after a project is removed: its new-session drafts can no longer start a turn there, so
   * if one is open a blank Workspace draft opens instead. The drafts stay with the project (never
   * moved or sent elsewhere), so they are back if the same folder is added again. Returns `kept`
   * when any had content, or `empty`. Optional for test doubles.
   */
  readonly releaseProjectDraft?: (projectId: string) => 'kept' | 'empty';
  readonly selectThread: (threadId: string) => Promise<void>;
  /** Evicts cold hydrated threads beyond the 1+2 MRU budget and trims Markdown highlight caches. */
  readonly evictColdThreads?: (keepMax?: number) => number;
  /**
   * Renames a session: shows at once, then locks the title in the engine. A rename the engine did
   * not take stays stored on this device and is sent again at the next start.
   */
  readonly renameThread?: (threadId: string, title: string) => Promise<void>;
  /** True once the engine has saved it, also when the list could not be read again after. */
  readonly archiveThread: (threadId: string, archived: boolean) => Promise<boolean>;
  /**
   * Deletes a session for good (the engine hides it from every list). Resolves false when it could
   * not be deleted, for example while a turn runs (`thread_busy`). Optional for test doubles.
   */
  /** Deletes a session. `homeProjectId` is its project, where a blank new-session draft opens if it was open. */
  readonly deleteThread?: (threadId: string, homeProjectId?: string | null) => Promise<boolean>;
  readonly pinThread: (threadId: string, pinned: boolean) => Promise<void>;
  readonly search: (query: string) => Promise<void>;
  readonly jumpToSearchHit: (hit: SearchHitItem) => Promise<void>;
  readonly updateCurrentDraft: (updater: (prev: OrderedDraftState) => OrderedDraftState) => void;
  readonly setDraftCaret?: (pos: DraftPosition | undefined) => void;
  /**
   * Updates the draft of a specific thread (`null` = the no-thread draft). Async flows resolve the
   * thread before awaiting and write back here, so a thread switch mid-flight never edits the
   * wrong draft. Optional so lightweight test doubles can omit it (callers fall back).
   */
  readonly updateDraftForThread?: (
    threadId: string | null,
    updater: (prev: OrderedDraftState) => OrderedDraftState,
  ) => void;
  /**
   * Updates the draft under a key from `currentDraftKey`; does nothing and returns false when that
   * draft is gone (its session was deleted). Optional for test doubles.
   */
  readonly updateDraftForKey?: (
    key: string,
    updater: (prev: OrderedDraftState) => OrderedDraftState,
  ) => boolean;
  /**
   * Reserves an image slot and resolves it once the bytes are stored. `draftKey` (from
   * `currentDraftKey`) targets that draft, and nothing is attached when it is gone; without it
   * the slot goes in the current draft.
   */
  readonly attachImageAsync: (input: {
    readonly mediaType: BlobMediaType;
    readonly width: number;
    readonly height: number;
    readonly contentBase64?: string;
    readonly readBase64?: () => Promise<string>;
    readonly label: string;
    readonly pos?: DraftPosition;
    readonly draftKey?: string;
  }) => Promise<void>;
  readonly sendCurrentDraft: (
    effortOverride?: ReasoningEffort,
  ) => Promise<'accepted' | 'rejected' | 'unknown' | undefined>;
  /**
   * Sends while a turn runs. `draft` adds its attachments; pictures can't join a running turn, so a
   * steer with one is queued as the next message instead.
   */
  readonly sendMidStream: (
    mode: SendQueueMode,
    prompt: string,
    draft?: OrderedDraftState,
  ) => Promise<boolean>;
  /**
   * `threadId` pins the thread captured when the rewind was requested, so a thread switch while
   * the confirm is open can never send one thread's turn id to another. Defaults to the active one.
   */
  readonly rewindTurn: (
    turnId: string,
    options?: Pick<PayloadOf<'turn.rewind'>, 'scope' | 'restorePromptToComposer'>,
    threadId?: string,
  ) => Promise<PayloadOf<'turn.rewind.result'> | null>;
  /** Takes the thread's newest rewind back. Optional for test doubles. */
  readonly undoRewind?: (threadId: string) => Promise<PayloadOf<'turn.rewind.undo.result'> | null>;
  readonly listQueue: (threadId?: string) => Promise<readonly QueuedFollowUpItem[]>;
  /**
   * Resolves false when the item was already gone (dispatched/cancelled) or the call failed.
   * `threadId` (the item's own thread) defaults to the active thread.
   */
  readonly cancelQueued: (itemId: string, threadId?: string) => Promise<boolean>;
  /** Resolves false when the item was already gone or the call failed. */
  readonly promoteQueued: (itemId: string, threadId?: string) => Promise<boolean>;
  readonly stopActiveTurn: (turnId: string) => Promise<void>;
  readonly retryTurn: (turnId: string) => Promise<void>;
  readonly splitFromTurn: (turnId: string, caretByte: number) => Promise<void>;
  readonly toggleChecklistItem: (
    itemId: string,
    expectedRevision: number,
    checked: boolean,
  ) => Promise<void>;
  readonly refreshChecklist: () => Promise<void>;
  readonly refreshAttachments: (threadId?: string) => Promise<void>;
  readonly grantAttachment: (refId: string) => Promise<void>;
  readonly revokeAttachment: (refId: string) => Promise<void>;
  readonly commentOnPassage: (anchor: PassageAnchor) => void;
  readonly addPassageToNotes: (anchor: PassageAnchor) => void;
  readonly togglePassageThumbsUp: (messageId: string) => void;
  readonly jumpToNote: (note: SavedNote) => Promise<void>;
  /** Scrolls the open chat to one of its messages. */
  readonly jumpToTurn: (turnId: string) => void;
  /**
   * Lazily fetches the full output behind a tool step's `outputRef` (text blob). Resolves
   * `undefined` when the engine/IPC cannot serve it; callers keep showing `summary`.
   */
  readonly fetchToolOutput?: (ref: ToolOutputRef) => Promise<string | undefined>;
  /** A sent picture as a `data:` URL; `undefined` when it can't be read. */
  readonly readImage?: (digest: string) => Promise<string | undefined>;
  readonly openSideChat: (anchor: PassageAnchor) => void;
  readonly hideSideChat: () => void;
  readonly discardSideChat: () => void;
  readonly askSideChat: (question: string) => void;
  readonly promoteSideChat: () => Promise<void>;
  readonly submitUiInteraction?: (input: {
    readonly turnId: string;
    readonly blockId: string;
    readonly value: unknown;
  }) => Promise<PayloadOf<'ui_action_result'> | null>;
  /**
   * Applies `/state` patches locally, then saves them to the block's own thread (`threadId`, or
   * the active thread when omitted); resolves `false` when the save failed. The paths of failed
   * ops are kept per block until a later save of that path (or a path above it) or
   * {@link ChatSession.retryUiLocalSave} lands, and the block's `localSaveError` stays set while any
   * are left. A save waits for any save in flight that touches the same value, so the newest edit
   * of a value is the last one the engine records.
   */
  readonly dispatchUiLocalPatch?: (input: {
    readonly threadId?: string;
    readonly turnId: string;
    readonly blockId: string;
    readonly patches: readonly JsonPatchOp[];
  }) => Promise<boolean>;
  /**
   * Saves the block's current value at every `/state` path whose save failed (a list whole); a
   * failed list with a `test` op is sent again as it was, followed by the current values it
   * changed, as one save (a later edit of the tested value can still make history skip it, as it
   * would the first send). Resolves `false` if any still fail.
   */
  readonly retryUiLocalSave?: (input: {
    readonly threadId?: string;
    readonly turnId: string;
    readonly blockId: string;
  }) => Promise<boolean>;
  readonly dispose: () => void;
}
