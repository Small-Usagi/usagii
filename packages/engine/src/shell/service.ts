import { type Message, PROTOCOL_VERSION, type ShellMessage } from '@usagii/shared';
import type { InlineShellAgentEvent, InlineShellRunner } from './inline-shell-runner';

/** Inbound `shell:*` request frames handled by {@link InlineShellService}. */
export const SHELL_INBOUND_TYPES: ReadonlySet<string> = new Set([
  'shell:runInline',
  'shell:abortInline',
  'shell:setIncludeInPrompt',
]);

export type ShellInboundMessage = Extract<
  ShellMessage,
  { readonly type: 'shell:runInline' | 'shell:abortInline' | 'shell:setIncludeInPrompt' }
>;

/**
 * @primitive InlineShellService
 * @invariants
 * - Maps `shell:runInline` / `shell:abortInline` / `shell:setIncludeInPrompt` onto one shared
 *   `InlineShellRunner` and answers with the matching `.result` frame. Runner errors (a reused or
 *   live `runId`) propagate as throws, which `EnginePipeServer` maps to `worker_failed`.
 * - `publish` wraps every runner event in an unsolicited `shell:event` frame for `subscribePush`
 *   listeners (the pipe server broadcasts them to every connection; the owner-only engine pipe is
 *   single-tenant, so every connection is the same user's UI, and consumers filter by the event's
 *   `threadId`).
 * @consumers `main.ts`, `EnginePipeServer`, `packages/engine/test/pipe-server-shell.integration.test.ts`
 */
export class InlineShellService {
  private readonly listeners = new Set<(msg: Message) => void>();
  private pushSeq = 0;

  /**
   * @param prepare Resolves a thread's run context (worktree, distro, rules) before
   *   `shell:runInline`, so the runner's synchronous getters read fresh values. A failure rejects
   *   the command (`worker_failed`) instead of running in the runner's default directory.
   */
  constructor(
    private readonly runner: InlineShellRunner,
    private readonly prepare?: (threadId: string) => Promise<void>,
  ) {}

  publish(event: InlineShellAgentEvent): void {
    this.pushSeq += 1;
    const frame: Message = {
      v: PROTOCOL_VERSION,
      id: `shell-event-${this.pushSeq}`,
      type: 'shell:event',
      payload: { event },
    };
    for (const listener of this.listeners) listener(frame);
  }

  subscribePush(listener: (msg: Message) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async handleCommand(msg: ShellInboundMessage): Promise<Message> {
    switch (msg.type) {
      case 'shell:runInline': {
        const { threadId, command, cwd, runId, approved } = msg.payload;
        await this.prepare?.(threadId);
        const { initial, completion } = this.runner.startInline({
          threadId,
          command,
          ...(cwd !== undefined ? { cwd } : {}),
          ...(runId !== undefined ? { runId } : {}),
          ...(approved !== undefined ? { approved } : {}),
        });
        // Run executes in the background and delivers its terminal record via `inline_shell_completed`.
        void completion.catch(() => undefined);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'shell:runInline.result',
          payload: { run: initial },
        };
      }
      case 'shell:abortInline': {
        const { threadId, runId } = msg.payload;
        const aborted = await this.runner.abortInline(threadId, runId);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'shell:abortInline.result',
          payload: { threadId, runId, aborted },
        };
      }
      case 'shell:setIncludeInPrompt': {
        const { threadId, runId, includeInNextPrompt } = msg.payload;
        const updated = this.runner.setIncludeInPrompt(threadId, runId, includeInNextPrompt);
        const current = this.runner.getRun(runId);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'shell:setIncludeInPrompt.result',
          payload: {
            threadId,
            runId,
            includeInNextPrompt: updated
              ? includeInNextPrompt
              : (current?.includeInNextPrompt ?? false),
          },
        };
      }
    }
  }
}
