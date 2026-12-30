import type { AhpClient } from '../ahp-client';
import type { ChatSessionIpc } from '../engine-ipc';
import {
  draftTitle,
  type OrderedDraftState,
  rememberAnnotations,
  toPlainPrompt,
  toWireParts,
} from '../ordered-draft';
import { AHP_ERROR_CODE, ahpSendable } from './ahp-bridge';
import type { ChatSession, ChatSessionOptions } from './api';
import type { ComposerSelection } from './composer-selection';
import type { DraftsBridge } from './drafts-bridge';
import { parseRowsIntoTurns } from './hydrate';
import type { FollowUpQueue } from './queue';
import {
  fitSessionContext,
  sessionContextHeader,
  THREAD_SEND_PROMPT_MAX_BYTES,
  truncateToGraphemes,
  utf8Length,
} from './session-context';
import type { ChatState } from './state';
import type { Streaming } from './streaming';
import type { ThreadHydration } from './thread-hydration';
import type { ThreadList } from './threads';
import type { TurnActions } from './turn-actions';
import type { NewSessionCheckout } from './types';

/** Pages of 16 rows read from an attached session: far past any real session, still bounded. */
const ATTACHED_SESSION_MAX_PAGES = 4_096;

/**
 * @primitive createSending
 * @invariants
 * - One composer send at a time. A send clears only the draft it consumed, and only if it was not edited since.
 * - A new session's thread is bound to its project before the first turn; if that fails, the thread is dropped
 *   and the draft stays.
 * - An AHP send that timed out is never sent again over v1: the turn may already run.
 * @consumers `createChatSession`
 */
export function createSending(deps: {
  readonly state: ChatState;
  readonly ipc: ChatSessionIpc;
  readonly ahp: AhpClient | undefined;
  readonly onNewSessionThreadCreated: ChatSessionOptions['onNewSessionThreadCreated'];
  readonly drafts: DraftsBridge;
  readonly composer: ComposerSelection;
  readonly streaming: Streaming;
  readonly hydration: ThreadHydration;
  readonly threads: ThreadList;
  readonly queue: FollowUpQueue;
  readonly actions: TurnActions;
}) {
  const { ahp, ipc, onNewSessionThreadCreated } = deps;
  const { activeThreadId, activeThread, switchReplayOverride, setErrorCode, captureError } =
    deps.state;
  const { draftKey, newSessionProjectId, setLastNewSessionThread, getDraftForKey, clearSentDraft } =
    deps.drafts;
  const { turnSelection, movePicks } = deps.composer;
  const { beginTurn } = deps.streaming;
  const { fetchAllThreadRows, hydrateThread } = deps.hydration;
  const { refreshThreads } = deps.threads;
  const { listQueue } = deps.queue;
  const { switchThreadHarness } = deps.actions;
  let sendingDraft = false;

  /**
   * The model reads the prompt text, so an attached session ("session:<threadId>" reference) is
   * expanded into that session's transcript after the person's own words. The whole prompt must
   * stay within `thread.send`'s UTF-8 byte limit, so the transcripts share the bytes the person's
   * words leave, and each keeps its newest turns. A session that can't be read, or that no room is
   * left for, keeps only its bracketed reference.
   */
  const withSessionContext = async (prompt: string, draft: OrderedDraftState): Promise<string> => {
    const seen = new Set<string>();
    const found: { header: string; transcript: string }[] = [];
    for (const part of draft.parts) {
      if (part.kind !== 'forge_ref' || part.kindTag !== 'session') continue;
      const threadId = part.refId.startsWith('session:')
        ? part.refId.slice('session:'.length)
        : part.refId;
      if (!threadId || seen.has(threadId)) continue;
      seen.add(threadId);
      try {
        // Read to the end: rows come oldest first, and the newest turns are the ones kept.
        const { title, rows } = await fetchAllThreadRows(
          threadId,
          ATTACHED_SESSION_MAX_PAGES,
          // Reading another session to attach it must never start that session's queued turn.
          true,
        );
        const transcript = parseRowsIntoTurns(rows, new Map(), threadId)
          .map((turn) =>
            [
              `User: ${turn.prompt.trim()}`,
              turn.assistantText.trim() && `Assistant: ${turn.assistantText.trim()}`,
            ]
              .filter(Boolean)
              .join('\n\n'),
          )
          .join('\n\n');
        if (!transcript) continue;
        found.push({
          header: sessionContextHeader(title || part.label, part.refId),
          transcript,
        });
      } catch {
        // Unreadable session: the bracketed reference in the prompt still names it.
      }
    }
    return fitSessionContext(prompt, found);
  };

  const sendCurrentDraft: ChatSession['sendCurrentDraft'] = async (effortOverride) => {
    if (sendingDraft) return 'rejected';
    const keyBefore = draftKey();
    const draft = getDraftForKey(keyBefore);
    const prompt = toPlainPrompt(draft);
    if (!prompt) return 'rejected';
    if (utf8Length(prompt) > THREAD_SEND_PROMPT_MAX_BYTES) {
      setErrorCode('prompt_too_long');
      return 'rejected';
    }

    let parts: ReturnType<typeof toWireParts>;
    try {
      parts = toWireParts(draft);
    } catch {
      setErrorCode('pending_images');
      return 'rejected';
    }

    sendingDraft = true;
    let settledOutcome: 'accepted' | 'unknown' | null = null;
    try {
      setErrorCode(null);
      const selection = turnSelection(effortOverride);
      let targetThreadId = activeThreadId();
      const lastTurn = activeThread()?.turns.at(-1);
      const handoff = lastTurn?.handoffs.at(-1);
      const currentRoute = handoff?.targetRoute ?? lastTurn?.route;
      const currentHarnessId = handoff ? handoff.targetHarnessId : lastTurn?.harnessId;
      const currentProviderId = handoff ? handoff.targetProviderId : (lastTurn?.providerId ?? null);
      const providerChanged =
        selection.route === 'acp' &&
        currentProviderId !== undefined &&
        (currentProviderId ?? null) !== (selection.providerId ?? null);
      if (
        targetThreadId &&
        currentRoute &&
        (currentRoute !== selection.route ||
          (selection.route === 'acp' &&
            (currentHarnessId !== selection.harnessId || providerChanged)))
      ) {
        if (
          !(await switchThreadHarness(selection.route, selection.harnessId, {
            replayMode: switchReplayOverride() ?? undefined,
            targetModelId: selection.modelId,
            targetProviderId: selection.providerId,
          }))
        ) {
          return 'rejected';
        }
      }
      if (!targetThreadId) {
        const draftProjectId = newSessionProjectId();
        const accepted = await ipc.createThread(truncateToGraphemes(draftTitle(draft), 64));
        targetThreadId = accepted.threadId;
        // Bind the thread to the draft's project before its first turn runs. If that fails, the
        // turn must not run somewhere else: drop the empty thread and keep the draft to retry.
        let checkout: NewSessionCheckout | undefined;
        try {
          checkout = await onNewSessionThreadCreated?.(targetThreadId, draftProjectId);
        } catch (err) {
          captureError(err);
          try {
            await ipc.deleteThread?.(targetThreadId);
          } catch {
            // Left behind empty; it holds no turns.
          }
          void refreshThreads();
          return 'rejected';
        }
        movePicks(keyBefore, targetThreadId, selection.presetId);
        setLastNewSessionThread({
          threadId: targetThreadId,
          projectId: draftProjectId,
          draftKey: keyBefore,
          ...(checkout?.branch
            ? { branch: checkout.branch, worktree: checkout.worktree === true }
            : {}),
        });
      }
      // What the model reads: the person's words plus any attached session's transcript.
      const modelPrompt = await withSessionContext(prompt, draft);
      let sentViaAhp = false;
      const ahpTurn = ahp ? ahpSendable(selection, parts) : null;
      if (ahp && ahpTurn) {
        const result = await ahp.dispatch({
          type: 'send_turn',
          threadId: targetThreadId,
          prompt: modelPrompt,
          ...ahpTurn,
        });
        if (result.status === 'rejected') {
          setErrorCode(AHP_ERROR_CODE[result.errorCode]);
          return 'rejected';
        }
        // No ACK in time: the turn may already have started, so never resend it over v1.
        if (result.status === 'timeout') {
          setErrorCode('ahp_timeout');
          settledOutcome = 'unknown';
          await hydrateThread(targetThreadId);
          return 'unknown';
        }
        sentViaAhp = result.status === 'ok';
      }
      let turnId: string | null = null;
      if (!sentViaAhp) {
        const res = await ipc.sendTurn({
          threadId: targetThreadId,
          prompt: modelPrompt,
          ...selection,
          parts,
        });
        turnId = res.turnId;
      }
      settledOutcome = 'accepted';
      clearSentDraft(keyBefore, draft, targetThreadId);
      if (turnId) beginTurn(turnId);
      await refreshThreads();
      await hydrateThread(targetThreadId);
      return 'accepted';
    } catch (err) {
      captureError(err);
      return settledOutcome ?? 'rejected';
    } finally {
      sendingDraft = false;
    }
  };

  const sendMidStream: ChatSession['sendMidStream'] = async (mode, prompt, draft) => {
    const clean = prompt.trim();
    const tid = activeThreadId();
    if (!clean || !tid) return false;
    if (utf8Length(clean) > THREAD_SEND_PROMPT_MAX_BYTES) {
      setErrorCode('prompt_too_long');
      return false;
    }
    try {
      setErrorCode(null);
      const attached = draft?.parts.some((part) => part.kind !== 'text' && part.kind !== 'mention');
      const hasImage = draft?.parts.some(
        (part) => part.kind === 'image' || part.kind === 'browser_annotation',
      );
      if (draft) rememberAnnotations(draft);
      const selection = turnSelection();
      const accepted = await ipc.sendTurn({
        threadId: tid,
        prompt: draft && attached ? await withSessionContext(clean, draft) : clean,
        ...(draft && attached ? { parts: toWireParts(draft) } : {}),
        ...selection,
        queueMode: hasImage ? 'queue' : mode,
      });
      // The turn can end just before this send lands; the engine then starts a fresh turn
      // instead of buffering (no `queue.updated`, `firstSeq` past the `'0'` buffered marker).
      // Hydrate like a regular send so that turn shows up and streams.
      if (accepted.firstSeq !== '0') {
        if (accepted.turnId) beginTurn(accepted.turnId);
        await refreshThreads();
        await hydrateThread(tid);
        return true;
      }
      // No follow-up queue.list: the engine pushes `queue.updated` for the enqueue, and a
      // racing list reply could only be older than that push. Clients without the push
      // channel still refresh explicitly.
      if (!ipc.subscribeQueue) await listQueue(tid);
      return true;
    } catch (err) {
      captureError(err);
      return false;
    }
  };

  return { sendCurrentDraft, sendMidStream };
}
