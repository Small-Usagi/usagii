import type { Message } from '@usagii/shared';

export interface ExecutionResult {
  /** `skipped`: what it needs is gone. */
  readonly status: 'succeeded' | 'failed' | 'cancelled' | 'skipped';
  readonly reason: string | null;
  readonly output: string | null;
}

export const failed = (reason: string, output: string | null = null): ExecutionResult => ({
  status: 'failed',
  reason: reason.slice(0, 64),
  output,
});
export const skipped = (reason: string): ExecutionResult => ({
  status: 'skipped',
  reason,
  output: null,
});
export const CANCELLED: ExecutionResult = {
  status: 'cancelled',
  reason: 'cancelled',
  output: null,
};

/** A refusal from the chat or workspace service, by its stable code. */
export class CommandRefused extends Error {}

export function expectReply<T extends Message['type']>(
  reply: Message,
  type: T,
): Extract<Message, { type: T }> {
  if (reply.type === 'error') throw new CommandRefused(reply.payload.code);
  if (reply.type !== type) throw new CommandRefused('unexpected_reply');
  return reply as Extract<Message, { type: T }>;
}
