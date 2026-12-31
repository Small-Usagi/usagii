import { AcpAgentError } from '../../acp/transport/errors';
import type { AdapterEvent, UsageReport } from '../contract';

const NOTE = 'The user sent this while you were working. Take it into account and carry on:';

/**
 * @primitive AcpSteering (`packages/engine/src/adapters/acp/steering.ts`)
 * @invariants
 * - ACP has no way to add to a running prompt, so a steer cancels it and goes out as the next
 *   prompt of the same session and turn. A harness that ignores the cancel gets it when its run ends.
 * - Only while a prompt runs and none of its tool calls is open, so no tool is cut off halfway.
 *   Otherwise `take` is not called and the message stays with its owner.
 * - An error the harness answers a cancelled prompt with is not the turn's: the next prompt decides.
 * @consumers `AcpAdapter`, `packages/engine/test/acp-steering.test.ts`
 */
export class AcpSteering {
  private readonly openTools = new Set<string>();
  private text: string | null = null;
  private running = false;

  constructor(private readonly cancel: () => void) {}

  reset(): void {
    this.openTools.clear();
    this.text = null;
  }

  track(ev: AdapterEvent): void {
    if (ev.kind !== 'tool_call' && ev.kind !== 'tool_call_update') return;
    if (ev.status === 'completed' || ev.status === 'failed') this.openTools.delete(ev.toolCallId);
    else this.openTools.add(ev.toolCallId);
  }

  /** Takes the message and cancels the prompt, or returns `null` when now is not the time. */
  steer(take: () => string | null): string | null {
    if (!this.running || this.text !== null || this.openTools.size > 0) return null;
    this.text = take();
    if (this.text !== null) this.cancel();
    return this.text;
  }

  /** Sends one prompt. */
  async run(send: () => Promise<unknown>): Promise<unknown> {
    this.running = true;
    try {
      return await send();
    } catch (error) {
      if (this.text !== null && error instanceof AcpAgentError) return null;
      throw error;
    } finally {
      this.running = false;
      this.openTools.clear();
    }
  }

  /** The prompt to send next, once. */
  next(): string | null {
    const text = this.text;
    this.text = null;
    return text === null ? null : `${NOTE}\n${text}`;
  }
}

/** The usage of two prompts of one turn. One that reported nothing doesn't count. */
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
    provenance: 'reported',
  };
}
