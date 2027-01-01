import type {
  Agent,
  ChecklistItem,
  HarnessModelChoice,
  HarnessSummary,
  PendingApprovalItem,
  PermissionLevel,
  QueuedFollowUpItem,
  ReasoningEffort,
  SearchHitItem,
  SwitchReplayMode,
  ThreadFilter,
  ThreadListItem,
} from '@usagii/shared';
import type { Accessor } from 'solid-js';
import type {
  ComposerRoute,
  ComposerTarget,
  HarnessPickerPreferences,
  SavedSessionModel,
} from '../composer-preferences';
import type { PayloadOf } from '../engine-ipc';
import type { GenUiBlockState } from '../genui-store';
import type { NewSessionDraft } from '../new-session-drafts';
import type { DraftPosition, OrderedDraftState } from '../ordered-draft';
import type { PassageAnchor } from '../passage-anchor';
import type {
  CompactionInProgress,
  HydratedThread,
  NewSessionThreadRecord,
  SavedNote,
  SideChatState,
} from './types';

/** What a chat session shows, as reactive reads only: no command, setter, timer or transport. */
export interface ChatReadModel {
  readonly threads: Accessor<readonly ThreadListItem[]>;
  readonly filter: Accessor<ThreadFilter>;
  readonly activeThreadId: Accessor<string | null>;
  readonly activeThread: Accessor<HydratedThread | null>;
  readonly streamingTextByTurn: Accessor<Readonly<Record<string, string>>>;
  readonly streamingReasoningByTurn?: Accessor<Readonly<Record<string, string>>>;
  readonly searchQuery: Accessor<string>;
  readonly searchHits: Accessor<readonly SearchHitItem[]>;
  readonly preset: Accessor<string>;
  /** The agents in this chat's menu, with the one it uses. */
  readonly agents?: Accessor<readonly Agent[]>;
  readonly route: Accessor<ComposerRoute>;
  readonly harnesses: Accessor<readonly HarnessSummary[]>;
  readonly harnessPicker: Accessor<HarnessPickerPreferences>;
  readonly selectedHarnessId: Accessor<string | null>;
  readonly modelId: Accessor<string | null>;
  /** Custom endpoint of the chosen model on the current target; null = built-in default. */
  readonly providerId: Accessor<string | null>;
  /** Optional explicit default model/target for newly created sessions (null = use last used). */
  readonly defaultNewSession?: Accessor<SavedSessionModel | null>;
  readonly effort: Accessor<ReasoningEffort>;
  /** The open chat's level; `null` asks on writes. */
  readonly permission: Accessor<PermissionLevel | null>;
  /** What new sessions start with, whatever the open chat or its project says. */
  readonly appPermission?: Accessor<PermissionLevel | null>;
  /** What new sessions start with when their project does not set a model. */
  readonly appModel?: Accessor<HarnessModelChoice | null>;
  readonly isLocalFavorite: (modelId: string, target?: ComposerTarget) => boolean;
  readonly pendingApprovals: Accessor<readonly PendingApprovalItem[]>;
  /** True when the active thread has a pending blocking question (independent of approvals and sidebar filter). */
  readonly hasPendingQuestion?: Accessor<boolean>;
  readonly lastHandoff: Accessor<PayloadOf<'harness.switched'> | null>;
  readonly switchReplayOverride: Accessor<SwitchReplayMode | null>;
  readonly currentDraft: Accessor<OrderedDraftState>;
  readonly checklistTurnId: Accessor<string | null>;
  readonly checklistItems: Accessor<readonly ChecklistItem[]>;
  readonly checklistStale: Accessor<boolean>;
  readonly attachments: Accessor<Readonly<Record<string, PayloadOf<'attachment.result'>>>>;
  readonly notes: Accessor<readonly SavedNote[]>;
  readonly highlightedAnchor: Accessor<PassageAnchor | null>;
  /** The message the chat should scroll to; a new object for each jump. */
  readonly turnJump: Accessor<{ readonly turnId: string } | null>;
  readonly thumbsUp: Accessor<Readonly<Record<string, boolean>>>;
  readonly sideChat: Accessor<SideChatState>;
  readonly errorCode: Accessor<string | null>;
  /**
   * The new-session drafts with words or attachments in them, newest first. Erasing or sending one
   * takes it out. Optional for test doubles.
   */
  readonly newSessionDrafts?: Accessor<readonly NewSessionDraft[]>;
  /** The new-session draft the composer shows; null while a thread is open. */
  readonly openDraftId?: Accessor<string | null>;
  /** The project whose new-session draft is open while no thread is (null: the Workspace). */
  readonly newSessionProjectId?: () => string | null;
  /** The last thread a new-session draft created, with the draft's project; null until one is. */
  readonly lastNewSessionThread?: () => NewSessionThreadRecord | null;
  /** Currently hydrated thread IDs kept in the JS MRU cache (ordered oldest -> newest). */
  readonly hotThreadIds?: () => readonly string[];
  /** The composer's caret in the current draft, so attachments from elsewhere go in there. */
  readonly draftCaret?: Accessor<DraftPosition | undefined>;
  /**
   * Opaque key of the draft the composer shows now (a thread's, or a new session's). An async flow captures it before awaiting and writes back through
   * `updateDraftForKey` / `attachImageAsync({ draftKey })`, so a switch mid-flight never edits
   * the wrong draft. Optional so lightweight test doubles can omit it.
   */
  readonly currentDraftKey?: () => string;
  readonly queuedItems: () => readonly QueuedFollowUpItem[];
  /** Set while the active thread's context is being compacted; null otherwise. */
  readonly compactionInProgress: () => CompactionInProgress | null;
  readonly genUiBlocksForTurn?: (turnId: string) => readonly GenUiBlockState[];
}

/**
 * @primitive createReadModel
 * @invariants
 * - Copies the reads of {@link ChatReadModel} one by one, so handing it a whole `ChatSession` gives a view that
 *   carries none of its commands.
 * - The reads are the session's own accessors: same values, same reactivity, no polling of their own.
 * @consumers `createChatSession`; the seam for UI mods that observe a chat
 */
export function createReadModel(source: ChatReadModel): ChatReadModel {
  return {
    threads: source.threads,
    filter: source.filter,
    activeThreadId: source.activeThreadId,
    activeThread: source.activeThread,
    streamingTextByTurn: source.streamingTextByTurn,
    streamingReasoningByTurn: source.streamingReasoningByTurn,
    searchQuery: source.searchQuery,
    searchHits: source.searchHits,
    preset: source.preset,
    agents: source.agents,
    route: source.route,
    harnesses: source.harnesses,
    harnessPicker: source.harnessPicker,
    selectedHarnessId: source.selectedHarnessId,
    modelId: source.modelId,
    providerId: source.providerId,
    defaultNewSession: source.defaultNewSession,
    effort: source.effort,
    permission: source.permission,
    appPermission: source.appPermission,
    appModel: source.appModel,
    isLocalFavorite: source.isLocalFavorite,
    pendingApprovals: source.pendingApprovals,
    hasPendingQuestion: source.hasPendingQuestion,
    lastHandoff: source.lastHandoff,
    switchReplayOverride: source.switchReplayOverride,
    currentDraft: source.currentDraft,
    checklistTurnId: source.checklistTurnId,
    checklistItems: source.checklistItems,
    checklistStale: source.checklistStale,
    attachments: source.attachments,
    notes: source.notes,
    highlightedAnchor: source.highlightedAnchor,
    turnJump: source.turnJump,
    thumbsUp: source.thumbsUp,
    sideChat: source.sideChat,
    errorCode: source.errorCode,
    newSessionDrafts: source.newSessionDrafts,
    openDraftId: source.openDraftId,
    newSessionProjectId: source.newSessionProjectId,
    lastNewSessionThread: source.lastNewSessionThread,
    hotThreadIds: source.hotThreadIds,
    draftCaret: source.draftCaret,
    currentDraftKey: source.currentDraftKey,
    queuedItems: source.queuedItems,
    compactionInProgress: source.compactionInProgress,
    genUiBlocksForTurn: source.genUiBlocksForTurn,
  };
}
