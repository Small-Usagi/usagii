import type { ChatSession } from './chat-session';
import {
  createOrderedDraft,
  insertTextAt,
  type OrderedDraftState,
  replaceDraftParts,
} from './ordered-draft';
import { appendPromptToDraft } from './sent-prompt-draft';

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
}

export interface PromptSender {
  /** Sends a prompt a command wrote in the open chat, in place of what was typed to call it. */
  sendNow(prompt: string): unknown;
  target(): PromptTarget;
}

const hasWords = (draft: OrderedDraftState): boolean =>
  draft.parts.some((part) => part.kind === 'text' && part.text.trim().length > 0);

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
      place().update(() => appendPromptToDraft(createOrderedDraft(), prompt));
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
          update(() => {
            const message = appendPromptToDraft(createOrderedDraft(), prompt);
            return replaceDraftParts(message, [...message.parts, ...attached]);
          });
          const sending = chat.sendCurrentDraft();
          if (hasWords(typed)) {
            const words = typed.parts.filter((part) => part.kind === 'text');
            update(() => replaceDraftParts(createOrderedDraft(), words));
            void Promise.resolve(sending).then((outcome) => {
              // Not sent: next to the new words, so neither is lost.
              if (outcome === 'rejected') update((prev) => appendPromptToDraft(prev, prompt));
            });
          }
          return true;
        },
        restore(text) {
          update((prev) =>
            hasWords(prev) ? prev : insertTextAt(prev, text, { partIndex: 0, offset: 0 }),
          );
        },
      };
    },
  };
}
