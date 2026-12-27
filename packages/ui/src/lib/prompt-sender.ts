import type { ChatSession } from './chat-session';
import { createOrderedDraft } from './ordered-draft';

/** Sends a prompt a command wrote in the open chat, in place of what was typed to call it. */
export function createPromptSender(
  chat: Pick<
    ChatSession,
    | 'currentDraftKey'
    | 'updateDraftForKey'
    | 'updateDraftForThread'
    | 'activeThreadId'
    | 'sendCurrentDraft'
  >,
): (prompt: string) => unknown {
  return (prompt) => {
    const replace = () => createOrderedDraft(prompt);
    const key = chat.currentDraftKey?.();
    if (key !== undefined && chat.updateDraftForKey) chat.updateDraftForKey(key, replace);
    else chat.updateDraftForThread?.(chat.activeThreadId(), replace);
    return chat.sendCurrentDraft();
  };
}
