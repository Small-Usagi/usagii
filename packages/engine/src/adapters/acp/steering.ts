import { AcpAgentError } from '../../acp/transport/errors';
import type { AdapterEvent, UsageReport } from '../contract';

const HUNG_AFTER_MS = 60 * 60_000;
/** When the message is gone by the time the harness has stopped for it. */
const CARRY_ON = 'Carry on with what you were doing.';
const NOTE = 'The user sent this while you were working. Take it into account and carry on:';

/**
 * @primitive AcpSteering (`packages/engine/src/adapters/acp/steering.ts`)
 * @invariants
 * - ACP has no way to add to a running prompt, so a steer cancels it and goes out as the next
 *   prompt of the same session and turn. A harness that ignores the cancel gets it when its run ends.
 * - Only while a prompt runs and none of its tool calls is open, so no tool is cut off halfway.
 * - The message stays with its owner until the cancelled prompt has ended; only then `take` is called.
 *   So one that a crash overtakes, even right after that, goes to the next turn, and the user can still remove it. When the
 *   user stops the turn, it is cleared with the rest of the queue.
 * - An error the harness answers a cancelled prompt with is not the turn's: the next prompt decides.
 * @consumers `AcpAdapter`, `packages/engine/test/acp-steering.test.ts`,
 *   `packages/engine/test/acp-steering.integration.test.ts`
 */
export class AcpSteering {
  private readonly openTools = new Set<string>();
  private readonly endedTools = new Set<string>();
  private take: (() => string | null) | null = null;
  private running = false;
  private lastEventAt = 0;

  constructor(private readonly cancel: () => void) {}

  reset(): void {
    this.openTools.clear();
    this.endedTools.clear();
    this.take = null;
  }

  track(ev: AdapterEvent): void {
    this.lastEventAt = Date.now();
    if (ev.kind !== 'tool_call' && ev.kind !== 'tool_call_update') return;
    if (ev.status === 'completed' || ev.status === 'failed') {
      this.openTools.delete(ev.toolCallId);
      this.endedTools.add(ev.toolCallId);
    } else if (!this.endedTools.has(ev.toolCallId)) {
      // More output of a tool that has ended also comes as "in progress".
      this.openTools.add(ev.toolCallId);
    }
  }

  /** Whether a tool call is running. One that has said nothing for an hour counts as hung. */
  toolOpen(): boolean {
    return this.openTools.size > 0 && Date.now() - this.lastEventAt < HUNG_AFTER_MS;
  }

  /** Cancels the prompt to make room for the message. `false` when now is not the time. */
  steer(take: () => string | null): boolean {
    if (!this.running || this.take || this.openTools.size > 0) return false;
    this.take = take;
    this.cancel();
    return true;
  }

  /** Sends one prompt. */
  async run(send: () => Promise<unknown>): Promise<unknown> {
    this.running = true;
    try {
      return await send();
    } catch (error) {
      if (this.take && error instanceof AcpAgentError) return null;
      throw error;
    } finally {
      this.running = false;
      this.openTools.clear();
    }
  }

  /** The prompt to send next, once. Throws `closedBy`, why the connection ended, and leaves the message where it is. */
  next(closedBy?: Error): string | null {
    const { take } = this;
    if (!take) return null;
    if (closedBy) throw closedBy;
    this.take = null;
    const text = take();
    return text ? `${NOTE}\n${text}` : CARRY_ON;
  }
}

/**
 * The usage of two prompts of one turn, `b` the later one. One that reported nothing doesn't count.
 * `contextTokens` is not a sum: it is what the later prompt held.
 */
export function addUsage(a: UsageReport, b: UsageReport): UsageReport {
  if (b.provenance !== 'reported') return a;
  if (a.provenance !== 'reported') return b;
  const sum = (key: 'cacheReadTokens' | 'cacheWriteTokens') =>
    a[key] === undefined && b[key] === undefined ? {} : { [key]: (a[key] ?? 0) + (b[key] ?? 0) };
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    ...sum('cacheReadTokens'),
    ...sum('cacheWriteTokens'),
    contextTokens: b.contextTokens ?? b.inputTokens,
    provenance: 'reported',
  };
}
