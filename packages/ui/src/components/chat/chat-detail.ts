import type { ChatDetail } from '@usagii/shared';
import { createContext, useContext } from 'solid-js';

/** How much a chat shows of each reply (Settings / General / Chat). */
export interface ChatDetailOptions {
  readonly chatDetail: ChatDetail;
  readonly showReplyModel: boolean;
  readonly showReplyTime: boolean;
  readonly showReplySpeed: boolean;
}

const DEFAULTS: ChatDetailOptions = {
  chatDetail: 'normal',
  showReplyModel: true,
  showReplyTime: true,
  showReplySpeed: false,
};

/** Set by `AppShell`; every chat below it (main, side, subagent) reads the same options. */
export const ChatDetailContext = createContext<(() => ChatDetailOptions) | null>(null);

/** The chat's detail options; the defaults outside the app shell. */
export function useChatDetail(): () => ChatDetailOptions {
  return useContext(ChatDetailContext) ?? (() => DEFAULTS);
}
