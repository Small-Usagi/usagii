import {
  draftShellCommand,
  shellCommandText,
  withoutShellCommand,
} from '../features/composer/shell-draft';
import type { ChatSession } from './chat-session';
import {
  createOrderedDraft,
  type DraftPart,
  insertTextAt,
  type OrderedDraftState,
  replaceDraftParts,
} from './ordered-draft';
import { appendPromptToDraft } from './sent-prompt-draft';
import type { ShellLine } from './shell-line';

type SenderChat = Pick<
  ChatSession,
  | 'currentDraft'
  | 'currentDraftKey'
  | 'updateDraftForKey'
  | 'updateDraftForThread'
  | 'activeThreadId'
  | 'sendCurrentDraft'
>;

/** The chat a command was typed in, for a message that is ready later. */
export interface PromptTarget {
  /**
   * Sends the message there, with the attachments that wait in its draft; words typed since stay. Returns false when
   * another chat is open by now: the message then waits in that draft.
   */
  send(prompt: string): boolean;
  /** Puts the typed command back, unless something else was typed. */
  restore(text: string): void;
  /** Puts a whole draft back with its undo steps, next to what was attached since, unless something else was typed. Says if it did. */
  putBack(was: OrderedDraftState): boolean;
}

export interface PromptSender {
  /** Sends a prompt a command wrote in the open chat, in place of what was typed to call it. */
  sendNow(prompt: string): unknown;
  target(): PromptTarget;
}

const hasWords = (draft: OrderedDraftState): boolean =>
  draft.parts.some((part) => part.kind === 'text' && part.text.trim().length > 0);

/** An empty draft that goes on counting, so an id in it never repeats one of the parts kept from `prev`. */
const emptied = (prev: OrderedDraftState): OrderedDraftState => ({
  ...createOrderedDraft(),
  nextSeq: prev.nextSeq,
});

/** The draft with these parts too, each once. */
const withParts = (draft: OrderedDraftState, parts: readonly DraftPart[]): OrderedDraftState => {
  const here = new Set(draft.parts.map((part) => part.id));
  const missing = parts.filter((part) => !here.has(part.id));
  return missing.length > 0 ? replaceDraftParts(draft, [...draft.parts, ...missing]) : draft;
};

/** What was put back and not touched since, so that a second command that fails too doesn't take it for new words. */
const putBackParts = new WeakSet<readonly DraftPart[]>();

/**
 * Runs the draft's `!cmd`, if it is one. It comes back when it could not be typed into a terminal; `onLost` gets it when
 * there are new words by then, which stay.
 */
export function runShellDraft(
  chat: SenderChat & Pick<ChatSession, 'updateCurrentDraft'>,
  run: (line: ShellLine) => unknown,
  onLost?: (command: string) => void,
): boolean {
  const was = chat.currentDraft();
  const line = draftShellCommand(was);
  if (!line) return false;
  const target = createPromptSender(chat).target();
  const ran = Promise.resolve(run(line));
  chat.updateCurrentDraft((prev) =>
    replaceDraftParts(emptied(prev), withoutShellCommand(prev.parts)),
  );
  void ran.then((typed) => {
    if (typed === false && !target.putBack(was)) onLost?.(shellCommandText(was));
  });
  return true;
}

export function createPromptSender(chat: SenderChat): PromptSender {
  const place = () => {
    const key = chat.currentDraftKey?.();
    const threadId = chat.activeThreadId();
    return {
      isOpen: () =>
        key === undefined ? chat.activeThreadId() === threadId : chat.currentDraftKey?.() === key,
      update: (updater: (prev: OrderedDraftState) => OrderedDraftState): void => {
        if (key !== undefined && chat.updateDraftForKey) chat.updateDraftForKey(key, updater);
        else chat.updateDraftForThread?.(threadId, updater);
      },
    };
  };
  return {
    sendNow(prompt) {
      place().update((prev) => appendPromptToDraft(emptied(prev), prompt));
      return chat.sendCurrentDraft();
    },
    target() {
      const { isOpen, update } = place();
      return {
        send(prompt) {
          if (!isOpen()) {
            update((prev) => appendPromptToDraft(prev, prompt));
            return false;
          }
          const typed = chat.currentDraft();
          const attached = typed.parts.filter((part) => part.kind !== 'text');
          update((prev) => withParts(appendPromptToDraft(emptied(prev), prompt), attached));
          const sending = chat.sendCurrentDraft();
          if (hasWords(typed)) {
            const words = typed.parts.filter((part) => part.kind === 'text');
            update((prev) => replaceDraftParts(emptied(prev), words));
            void Promise.resolve(sending).then((outcome) => {
              // Not sent: next to the new words, with what was attached, so nothing is lost.
              if (outcome !== 'rejected') return;
              update((prev) => withParts(appendPromptToDraft(prev, prompt), attached));
            });
          }
          return true;
        },
        restore(text) {
          update((prev) =>
            hasWords(prev) ? prev : insertTextAt(prev, text, { partIndex: 0, offset: 0 }),
          );
        },
        putBack(was) {
          const attached = new Set(withoutShellCommand(was.parts).map((part) => part.id));
          let isBack = false;
          update((prev) => {
            // Two failed in a row: the later one shows, and undo brings back the earlier one.
            const earlier = putBackParts.has(prev.parts);
            if (hasWords(prev) && !earlier) return prev;
            const stayed = earlier ? withoutShellCommand(prev.parts) : prev.parts;
            // Attachments that stayed are taken as they are now: loaded, or removed.
            const now = new Map(stayed.map((part) => [part.id, part]));
            const back = was.parts.flatMap(
              (part) => now.get(part.id) ?? (attached.has(part.id) ? [] : part),
            );
            const asNow = (steps: OrderedDraftState['undoStack']) =>
              steps.map((parts) =>
                parts.map((part) => (part.kind === 'text' ? part : (now.get(part.id) ?? part))),
              );
            const whole = withParts(replaceDraftParts(prev, back), stayed);
            isBack = true;
            putBackParts.add(whole.parts);
            return {
              ...whole,
              // The draft may have been emptied since, and started counting again.
              nextSeq: Math.max(whole.nextSeq, was.nextSeq),
              undoStack: [
                ...(earlier ? [...prev.undoStack, prev.parts] : []),
                ...asNow(was.undoStack),
              ],
              redoStack: asNow(was.redoStack),
            };
          });
          return isBack;
        },
      };
    },
  };
}
