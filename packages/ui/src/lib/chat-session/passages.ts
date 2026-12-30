import type { ChatSessionIpc } from '../engine-ipc';
import { formatAnchoredPassageQuote, type PassageAnchor } from '../passage-anchor';
import { createSyncedSignal } from '../sync-signal';
import type { ComposerSelection } from './composer-selection';
import type { DraftsBridge } from './drafts-bridge';
import { truncateToGraphemes } from './session-context';
import type { ChatState } from './state';
import type { ThreadHydration } from './thread-hydration';
import type { ThreadList } from './threads';
import type { SavedNote, SideChatEntry, SideChatState } from './types';

/**
 * @primitive createPassages
 * @invariants
 * - Notes, thumbs and the side chat about a marked passage. They stay in memory; only `promoteSideChat` sends.
 * @consumers `createChatSession`
 */
export function createPassages(deps: {
  readonly state: ChatState;
  readonly ipc: ChatSessionIpc;
  readonly drafts: DraftsBridge;
  readonly composer: ComposerSelection;
  readonly hydration: ThreadHydration;
  readonly threads: ThreadList;
}) {
  const { ipc } = deps;
  const { activeThread, activeThreadId, captureError } = deps.state;
  const { updateCurrentDraft } = deps.drafts;
  const { turnSelection } = deps.composer;
  const { hydrateThread, whenWhole } = deps.hydration;
  const { createAndOpenThread, refreshThreads } = deps.threads;
  const [notes, setNotes] = createSyncedSignal<readonly SavedNote[]>([]);
  const [highlightedAnchor, setHighlightedAnchor] = createSyncedSignal<PassageAnchor | null>(null);
  /** The message the chat should scroll to; a new object for each jump. */
  const [turnJump, setTurnJump] = createSyncedSignal<{ readonly turnId: string } | null>(null);
  const [thumbsUp, setThumbsUp] = createSyncedSignal<Readonly<Record<string, boolean>>>({});
  const [sideChat, setSideChat] = createSyncedSignal<SideChatState>({
    open: false,
    anchor: null,
    entries: [],
  });

  const commentOnPassage = (anchor: PassageAnchor): void => {
    const quote = formatAnchoredPassageQuote(anchor);
    updateCurrentDraft((prev) => ({
      ...prev,
      parts: [...prev.parts, { id: `quote-${prev.nextSeq}`, kind: 'text', text: quote }],
      nextSeq: prev.nextSeq + 1,
    }));
  };

  const addPassageToNotes = (anchor: PassageAnchor): void => {
    const id = `note-${anchor.messageId}-${anchor.utf16Start}-${notes().length + 1}`;
    setNotes((prev) => [...prev, { id, anchor, createdAt: Date.now() }]);
  };

  const togglePassageThumbsUp = (messageId: string): void => {
    setThumbsUp((prev) => ({
      ...prev,
      [messageId]: !prev[messageId],
    }));
  };

  const jumpToNote = async (note: SavedNote): Promise<void> => {
    setHighlightedAnchor(note.anchor);
  };

  let jumpRequest = 0;
  const jumpToTurn = (turnId: string): void => {
    jumpRequest += 1;
    if (activeThread()?.turns.some((turn) => turn.turnId === turnId)) {
      setTurnJump({ turnId });
      return;
    }
    // The turn may be on a page of the thread that is still being read.
    const request = jumpRequest;
    const threadId = activeThreadId();
    void whenWhole().then(() => {
      if (request === jumpRequest && activeThreadId() === threadId) setTurnJump({ turnId });
    });
  };

  const openSideChat = (anchor: PassageAnchor): void => {
    setSideChat((prev) => ({
      open: true,
      anchor,
      entries: prev.entries,
    }));
  };

  const hideSideChat = (): void => {
    setSideChat((prev) => ({ ...prev, open: false }));
  };

  const discardSideChat = (): void => {
    setSideChat({ open: false, anchor: null, entries: [] });
  };

  const askSideChat = (question: string): void => {
    const trimmed = question.trim();
    if (!trimmed) return;
    setSideChat((prev) => {
      const nextEntries: SideChatEntry[] = [
        ...prev.entries,
        { id: `sc-u-${prev.entries.length + 1}`, role: 'user', text: trimmed },
        {
          id: `sc-a-${prev.entries.length + 2}`,
          role: 'assistant',
          text: prev.anchor
            ? `Aside on "${truncateToGraphemes(prev.anchor.text, 64)}": ${trimmed}`
            : `Scratch reply: ${trimmed}`,
        },
      ];
      return { ...prev, entries: nextEntries };
    });
  };

  const promoteSideChat = async (): Promise<void> => {
    const state = sideChat();
    const lines: string[] = [];
    if (state.anchor) {
      lines.push(formatAnchoredPassageQuote(state.anchor).trimEnd());
    }
    for (const entry of state.entries) {
      lines.push(`${entry.role === 'user' ? 'Question' : 'Note'}: ${entry.text}`);
    }
    const prompt = lines.join('\n').trim();
    if (!prompt) {
      discardSideChat();
      return;
    }
    const selection = turnSelection();
    let threadId = activeThreadId();
    if (!threadId) {
      threadId = await createAndOpenThread(truncateToGraphemes(prompt, 64));
    }
    if (!threadId) return;
    try {
      await ipc.sendTurn({
        threadId,
        prompt,
        ...selection,
      });
      discardSideChat();
      await refreshThreads();
      await hydrateThread(threadId);
    } catch (err) {
      captureError(err);
    }
  };

  return {
    notes,
    highlightedAnchor,
    turnJump,
    thumbsUp,
    sideChat,
    commentOnPassage,
    addPassageToNotes,
    togglePassageThumbsUp,
    jumpToNote,
    jumpToTurn,
    openSideChat,
    hideSideChat,
    discardSideChat,
    askSideChat,
    promoteSideChat,
  };
}
