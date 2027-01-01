import type { JSX } from '@solidjs/web';
import type {
  QueuedFollowUpItem,
  SendQueueMode,
  SubagentProfile,
  SubagentRunState,
  TimeFormat,
} from '@usagii/shared';
import { createEffect, createMemo, createSignal, onCleanup, Show, untrack } from 'solid-js';
import { ApprovalDock } from '../components/chat/ApprovalDock';
import { ChatErrorAlert } from '../components/chat/ChatErrorAlert';
import { Composer, type ComposerModelSource } from '../components/chat/Composer';
import { ComposerStatus } from '../components/chat/composer/ComposerStatus';
import { createInlineApprovals, InlineApprovalsContext } from '../components/chat/inline-approvals';
import { RewindUndoBanner } from '../components/chat/rewind/RewindUndoBanner';
import {
  createRewindActions,
  type RewindChoice,
  type RewindUndo,
} from '../components/chat/rewind/rewind-actions';
import { SessionHeading, type SessionHeadingProps } from '../components/chat/SessionHeading';
import { Timeline } from '../components/chat/Timeline';
import type { CompactionSummaryTarget } from '../components/chat/timeline/ContextDividers';
import { turnModelName } from '../components/chat/timeline/turn-model-name';
import { WhereYouLeftOffMarker } from '../features/chat/WhereYouLeftOffMarker';
import type { GenUiQuotedReference } from '../features/genui';
import { Inspector, type InspectorProps } from '../features/inspector';
import type { ChatSession } from '../lib/chat-session';
import type { ClipboardErrorWatcher } from '../lib/clipboard-error-watcher';
import type { ContextSession } from '../lib/context-session';
import type { PayloadOf } from '../lib/engine-ipc';
import type { FilePickerFn } from '../lib/file-picker';
import type { InlineShellSession } from '../lib/inline-shell-session';
import type { MockPreviewReceipt } from '../lib/mock-preview-controller';
import { insertTextAt, type OrderedDraftState } from '../lib/ordered-draft';
import { appendPromptToDraft, insertSentPrompt } from '../lib/sent-prompt-draft';
import type { SessionRecapStore } from '../lib/session-recap';
import type { WorkspaceSession } from '../lib/workspace-session';
import { ComposerOverlayDock } from '../primitives/overlay/ComposerOverlayDock';
import { spawnToast, usePrimitiveTranslate } from '../primitives/shared';

export interface ChatWorkspaceProps {
  readonly session: ChatSession;
  readonly contextSession?: ContextSession;
  readonly workspaceSession?: WorkspaceSession;
  /** Project and folder the open chat runs in. */
  readonly chatHome?: SessionHeadingProps['chatHome'];
  readonly pickFile?: FilePickerFn;
  readonly sessionTitle?: string;
  readonly hideHeader?: boolean;
  readonly headerTrailing?: JSX.Element;
  readonly inspectorOpen: boolean;
  readonly rightPane?: InspectorProps['rightPane'];
  /** Clipboard error offered above the composer. */
  readonly clipboardError?: ClipboardErrorWatcher;
  /** "Where you left off" facts for the open session. */
  readonly recap?: SessionRecapStore;
  readonly onOpenGit?: () => void;
  readonly onOpenHistory?: () => void;
  readonly onDeleteThread?: (threadId: string, projectId: string | null, title: string) => void;
  readonly onOpenFile?: (path: string) => void;
  /** Opens a compaction's summary (a finished one, or the one being written) in the side panel. */
  readonly onOpenCompactionSummary?: (target: CompactionSummaryTarget) => void;
  /** The summary the side panel shows. */
  readonly activeCompactionSummary?: CompactionSummaryTarget | null;
  /** Inline shell runs for Run on shell code fences. */
  readonly inlineShell?: InlineShellSession;
  readonly onOpenTerminal?: () => void;
  readonly subagentRuns?: readonly SubagentRunState[];
  readonly subagentProfiles?: readonly SubagentProfile[];
  readonly activeSubagentSideChatId?: string | null;
  readonly onOpenSubagentSideChat?: (runId: string) => void;
  readonly onAbortSubagent?: (run: SubagentRunState) => void;
  readonly onRetrySubagent?: (run: SubagentRunState) => void;
  readonly composerModels?: ComposerModelSource;
  /** Shown under the composer while a blank new-session draft is open (its project / branch row). */
  readonly draftTargetBar?: JSX.Element;
  /** The draft's branch plan for the Inspector (e.g. "New worktree from dev"); null when nothing differs. */
  readonly draftNote?: string | null;
  readonly followStreaming?: boolean;
  readonly collapseLongUserMessages?: boolean;
  readonly stickyUserHeader?: boolean;
  readonly promptNavigator?: boolean;
  readonly inlineAssistantActions?: boolean;
  readonly timeFormat?: TimeFormat;
  /** `threadId` is the thread captured when the rewind was requested (before the confirm). */
  readonly onRewindTurn?: (
    turnId: string,
    choice: RewindChoice,
    threadId?: string,
  ) =>
    | Promise<PayloadOf<'turn.rewind.result'> | null | undefined>
    | PayloadOf<'turn.rewind.result'>
    | null
    | undefined;
  /**
   * Asks what to rewind (AppShell routes it through `<ModalHost />`); `null` means the person left
   * it. Every rewind entry point awaits it; without it, rewind is not offered at all.
   */
  readonly confirmRewind?: (turnId: string) => Promise<RewindChoice | null>;
  readonly checkpointTurnIds?: ReadonlySet<string>;
  /** The newest rewind while the engine can still take it back. */
  readonly rewindUndo?: RewindUndo | null;
  readonly onUndoRewind?: (
    threadId: string,
  ) => Promise<PayloadOf<'turn.rewind.undo.result'> | null>;
  /** Opens the list of everything in the context. */
  readonly onOpenContextInspector?: () => void;
  readonly activeTurnSendMode?: SendQueueMode;
  readonly queuedFollowUps?: readonly QueuedFollowUpItem[];
  readonly onSendMidStream?: (
    mode: SendQueueMode,
    prompt: string,
    draft?: OrderedDraftState,
  ) => Promise<boolean | undefined> | boolean | undefined;
  /** `threadId` is the item's own thread, so the action holds across thread switches. */
  readonly onPromoteQueuedToSteer?: (
    id: string,
    threadId?: string,
  ) => Promise<boolean | undefined> | boolean | undefined;
  /** Resolves false when the item was already gone (dispatched) or the cancel failed. */
  readonly onCancelQueued?: (
    id: string,
    threadId?: string,
  ) => Promise<boolean | undefined> | boolean | undefined;
  readonly mockPreviewBaseUrl?: string | null;
  readonly mockPreviewReceiptsForTurn?: (turnId: string) => readonly MockPreviewReceipt[];
  readonly onOpenMockPreview?: (url: string, title: string) => void;
}

export function ChatWorkspace(props: ChatWorkspaceProps): JSX.Element {
  const inlineApprovals = createInlineApprovals();
  onCleanup(() => inlineApprovals.dispose());
  return (
    <InlineApprovalsContext value={inlineApprovals}>
      <ChatWorkspaceView {...props} />
    </InlineApprovalsContext>
  );
}

function ChatWorkspaceView(props: ChatWorkspaceProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [localQueued, setLocalQueued] = createSignal<readonly QueuedFollowUpItem[]>([]);
  const activeThreadId = () => props.session.activeThread()?.threadId ?? 'default';
  /** A new session before its first message: no thread yet, so the composer sits in the middle. */
  const isBlankSession = (): boolean =>
    props.session.activeThreadId() === null && props.session.activeThread() === null;
  const isTurnRunning = () =>
    Boolean(props.session.activeThread()?.turns.some((turn) => turn.status === 'open'));
  const [composerDockHeight, setComposerDockHeight] = createSignal(0);
  const displayedQueued = (): readonly QueuedFollowUpItem[] =>
    props.queuedFollowUps ?? localQueued().filter((item) => item.threadId === activeThreadId());
  const pendingSteers = (): readonly QueuedFollowUpItem[] =>
    displayedQueued().filter(
      (item) => item.mode === 'steer' && item.status !== 'consumed' && item.status !== 'cancelled',
    );

  const handleSendMidStream = async (
    mode: SendQueueMode,
    prompt: string,
    draft?: OrderedDraftState,
  ): Promise<boolean> => {
    if (props.onSendMidStream) {
      const ok = await props.onSendMidStream(mode, prompt, draft);
      return ok !== false;
    }
    const item: QueuedFollowUpItem = {
      id: `queued-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      threadId: activeThreadId(),
      prompt,
      mode,
      status: mode === 'steer' ? 'steer_queued' : 'queued',
      createdAt: Date.now(),
    };
    setLocalQueued((prev) => [...prev, item]);
    return true;
  };

  /** The item's own thread (queue actions must not follow a later thread switch). */
  const threadOfItem = (id: string): string | undefined =>
    displayedQueued().find((item) => item.id === id)?.threadId;

  const handlePromoteToSteer = async (id: string): Promise<void> => {
    if (props.onPromoteQueuedToSteer) {
      await props.onPromoteQueuedToSteer(id, threadOfItem(id));
      return;
    }
    setLocalQueued((prev) =>
      prev.map((item) =>
        item.id === id ? { ...item, mode: 'steer', status: 'steer_queued' } : item,
      ),
    );
  };

  const handleCancelQueued = async (id: string, threadId?: string): Promise<boolean> => {
    if (props.onCancelQueued) {
      return (await props.onCancelQueued(id, threadId ?? threadOfItem(id))) !== false;
    }
    setLocalQueued((prev) => prev.filter((item) => item.id !== id));
    return true;
  };

  const deleteQueued = async (id: string): Promise<void> => {
    await handleCancelQueued(id);
  };

  /**
   * Pulls a queued item back into the Composer. The item is cancelled first and only lands in
   * the draft once the cancel succeeded, so it can never be both queued and drafted; the text is
   * appended to (never replaces) whatever the user is already typing.
   */
  const handleEditBuffered = async (item: QueuedFollowUpItem): Promise<void> => {
    const cancelled = await handleCancelQueued(item.id, item.threadId);
    if (!cancelled) {
      spawnToast('info', t('chat.queue.editGone'));
      return;
    }
    // Written to the item's own thread draft, even if the user switched threads meanwhile.
    const appendPrompt = (prev: OrderedDraftState): OrderedDraftState => {
      const countAnnotations = (draft: OrderedDraftState): number =>
        draft.parts.filter((p) => p.kind === 'browser_annotation').length;
      const hasText = prev.parts.some((p) => p.kind === 'text' && p.text.trim().length > 0);
      const withAnnotations = insertSentPrompt(
        hasText ? insertTextAt(prev, '\n') : prev,
        item.prompt,
      );
      return countAnnotations(withAnnotations) > countAnnotations(prev)
        ? withAnnotations
        : appendPromptToDraft(prev, item.prompt);
    };
    if (props.session.updateDraftForThread) {
      props.session.updateDraftForThread(item.threadId, appendPrompt);
    } else {
      props.session.updateCurrentDraft(appendPrompt);
    }
  };

  /** Adds text to the open draft without sending it or replacing what is already typed. */
  const fillComposer = (text: string): void => {
    props.session.updateCurrentDraft((prev) => {
      if (prev.parts.length === 0) return insertSentPrompt(prev, text);
      const hasText = prev.parts.some((p) => p.kind === 'text' && p.text.trim().length > 0);
      return insertTextAt(prev, hasText ? `\n${text}` : text);
    });
  };

  const rewind = createRewindActions({
    t,
    session: untrack(() => props.session),
    confirmRewind: () => props.confirmRewind,
    onRewindTurn: () => props.onRewindTurn,
    undo: () => props.rewindUndo,
    onUndoRewind: () => props.onUndoRewind,
  });

  const [quotedGenUiRefs, setQuotedGenUiRefs] = createSignal<readonly GenUiQuotedReference[]>([]);

  const activeQuotedGenUiRefs = createMemo(() => {
    const activeThread = props.session.activeThreadId() ?? undefined;
    return quotedGenUiRefs().filter(
      (item) => item.threadId === undefined || item.threadId === activeThread,
    );
  });

  const handleQuoteGenUiBlock = (ref: GenUiQuotedReference): void => {
    const sourceThreadId = ref.threadId ?? props.session.activeThreadId() ?? undefined;
    setQuotedGenUiRefs((prev) => [...prev, { ...ref, threadId: sourceThreadId }]);
  };

  const [floatingHeaderEl, setFloatingHeaderEl] = createSignal<HTMLElement | undefined>(undefined);
  createEffect(floatingHeaderEl, (el) => {
    if (!el) return;
    const onMouseDown = (event: MouseEvent): void => {
      if (event.button !== 0 || event.detail > 2) return;
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest(
          'button, a, input, textarea, select, [role="button"], [contenteditable="true"]',
        )
      ) {
        return;
      }
      if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
        // Mirror Tauri's `data-tauri-drag-region`: a double-click toggles maximize, a press drags.
        const isDoubleClick = event.detail === 2;
        void import('@tauri-apps/api/window')
          .then(({ getCurrentWindow }) =>
            isDoubleClick
              ? getCurrentWindow().toggleMaximize()
              : getCurrentWindow().startDragging(),
          )
          .catch(() => undefined);
      }
    };
    el.addEventListener('mousedown', onMouseDown);
    return () => el.removeEventListener('mousedown', onMouseDown);
  });

  const [goToEnd, setGoToEnd] = createSignal<(() => void) | undefined>(undefined);

  return (
    <div
      data-no-floating-header={props.hideHeader ? 'true' : undefined}
      class="relative flex-1 min-w-0 min-h-0 flex bg-bg-canvas overflow-hidden"
    >
      <Show when={!props.hideHeader}>
        <header
          ref={setFloatingHeaderEl}
          data-chat-floating-header="true"
          class="ura-chat-floating-header"
        >
          <SessionHeading
            session={props.session}
            workspaceSession={props.workspaceSession}
            chatHome={props.chatHome}
            sessionTitle={props.sessionTitle}
            onOpenGit={props.onOpenGit}
            onDeleteThread={props.onDeleteThread}
            headerTrailing={props.headerTrailing}
          />
        </header>
      </Show>
      <div
        data-chat-main="true"
        data-chat-blank={isBlankSession() ? 'true' : undefined}
        class="relative flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden"
        style={{
          '--ura-composer-dock-h': isBlankSession() ? '0px' : `${composerDockHeight()}px`,
        }}
      >
        {/* Always mounted with hideHeader so an empty/blank title never collapses it (no layout shift). */}
        <Show when={props.hideHeader}>
          <div data-chat-title-bar="true" class="ura-chat-title-bar">
            <SessionHeading
              session={props.session}
              workspaceSession={props.workspaceSession}
              chatHome={props.chatHome}
              sessionTitle={props.sessionTitle}
              onOpenGit={props.onOpenGit}
              onDeleteThread={props.onDeleteThread}
              headerTrailing={props.headerTrailing}
            />
          </div>
        </Show>
        <Show when={isBlankSession()}>
          <div class="ura-chat-blank-spacer" aria-hidden="true" />
          <h2 class="ura-chat-blank-heading">{t('chat.blank.heading')}</h2>
        </Show>
        <Show when={!isBlankSession()}>
          <Timeline
            session={props.session}
            workspaceSession={props.workspaceSession}
            onOpenGit={props.onOpenGit}
            onOpenFile={props.onOpenFile}
            onOpenCompactionSummary={props.onOpenCompactionSummary}
            activeCompactionSummary={props.activeCompactionSummary}
            inlineShell={props.inlineShell}
            onOpenTerminal={props.onOpenTerminal}
            followStreaming={props.followStreaming}
            collapseLongUserMessages={props.collapseLongUserMessages}
            stickyUserHeader={props.stickyUserHeader}
            promptNavigator={props.promptNavigator}
            inlineAssistantActions={props.inlineAssistantActions}
            timeFormat={props.timeFormat}
            checkpointTurnIds={props.checkpointTurnIds}
            onRewindTurn={rewind.canRewind() ? rewind.rewind : undefined}
            pendingSteers={pendingSteers()}
            onEditSteer={handleEditBuffered}
            onCancelSteer={deleteQueued}
            onQuoteGenUiBlock={handleQuoteGenUiBlock}
            mockPreviewBaseUrl={props.mockPreviewBaseUrl}
            mockPreviewReceiptsForTurn={props.mockPreviewReceiptsForTurn}
            onOpenMockPreview={props.onOpenMockPreview}
            onAwayFromEnd={(go) => setGoToEnd(() => go)}
            tail={
              <Show when={props.recap}>
                {(store) => (
                  <WhereYouLeftOffMarker
                    recap={store().recap()}
                    onResume={(prompt) => {
                      fillComposer(prompt);
                      store().hide();
                    }}
                    onReviewDiff={props.onOpenGit}
                    onDismiss={() => store().dismiss()}
                  />
                )}
              </Show>
            }
          />
        </Show>
        <ComposerOverlayDock overlay={!isBlankSession()} onHeight={setComposerDockHeight}>
          <ComposerStatus
            onGoToEnd={isBlankSession() ? undefined : goToEnd()}
            turns={props.session.activeThread()?.turns ?? []}
            waitingForUser={
              props.session.pendingApprovals().length > 0 ||
              (props.session.hasPendingQuestion?.() ?? false)
            }
            modelName={(turn) =>
              turnModelName(props.session.harnesses(), turn, t('chat.composer.model.default'))
            }
          />
          <Composer
            session={props.session}
            models={props.composerModels}
            queuedFollowUps={{
              items: displayedQueued(),
              running: isTurnRunning(),
              onPromoteToSteer: handlePromoteToSteer,
              onEdit: handleEditBuffered,
              onCancel: deleteQueued,
            }}
            contextSession={props.contextSession}
            onOpenContextInspector={props.onOpenContextInspector}
            workspaceSession={props.workspaceSession}
            pickFile={props.pickFile}
            activeTurnSendMode={props.activeTurnSendMode}
            onSendMidStream={handleSendMidStream}
            onRewindTurn={rewind.canRewind() ? rewind.rewind : undefined}
            checkpointTurnIds={props.checkpointTurnIds}
            clipboardError={props.clipboardError}
            quotedReferences={activeQuotedGenUiRefs()}
            onRemoveQuotedReference={(id) =>
              setQuotedGenUiRefs((prev) => prev.filter((item) => item.id !== id))
            }
            onConsumeQuotedReferences={(ids) => {
              const consumed = new Set(ids);
              setQuotedGenUiRefs((prev) => prev.filter((item) => !consumed.has(item.id)));
            }}
            docked={
              <>
                <ApprovalDock session={props.session} />
                <Show when={rewind.banner()}>
                  {(done) => (
                    <RewindUndoBanner
                      text={done().text}
                      note={done().note}
                      undoing={rewind.undoing()}
                      onUndo={() => void rewind.undoRewind()}
                    />
                  )}
                </Show>
                <ChatErrorAlert
                  code={props.session.errorCode()}
                  onDismiss={() => props.session.dismissError()}
                />
              </>
            }
            belowShell={
              isBlankSession() && props.session.activeThreadId() === null
                ? props.draftTargetBar
                : undefined
            }
          />
        </ComposerOverlayDock>
        <Show when={isBlankSession()}>
          <div class="ura-chat-blank-spacer is-after" aria-hidden="true" />
        </Show>
      </div>

      <Inspector
        session={props.session}
        workspaceSession={props.workspaceSession}
        open={props.inspectorOpen}
        rightPane={props.rightPane}
        onOpenGit={props.onOpenGit}
        onOpenHistory={props.onOpenHistory}
        draftNote={props.draftNote}
        subagentRuns={props.subagentRuns}
        subagentProfiles={props.subagentProfiles}
        activeSubagentSideChatId={props.activeSubagentSideChatId}
        onOpenSubagentSideChat={props.onOpenSubagentSideChat}
        onAbortSubagent={props.onAbortSubagent}
        onRetrySubagent={props.onRetrySubagent}
      />
    </div>
  );
}
