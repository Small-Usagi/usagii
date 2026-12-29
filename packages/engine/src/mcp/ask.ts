import type { SettingsChange } from '@usagii/shared';

/** One call an agent wants to make, as a question to the user. */
export interface McpAsk {
  /** `mcp__<server>__<tool>`: what permission rules and "allow in this chat" go by. */
  readonly toolKey: string;
  readonly title: string;
  /** Ask even when the chat allows everything. */
  readonly force: boolean;
  /** Changes nothing, so it may also be asked for in a read-only chat. */
  readonly reads?: boolean;
  /** Shown on the card instead of the title when it is about Usagii's own settings. */
  readonly change?: SettingsChange;
  /** The user's yes, given outside the chat while the card is open. */
  readonly yes?: AbortSignal;
}
