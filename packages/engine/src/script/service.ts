import { type Message, PROTOCOL_VERSION, type ScriptMessage } from '@usagii/shared';
import type { InlineScriptAgentEvent, MacroRunner } from './macro-runner';

/** Inbound `script:*` request frames handled by {@link ScriptService}. */
export const SCRIPT_INBOUND_TYPES: ReadonlySet<string> = new Set([
  'script:listMacros',
  'script:runMacro',
  'script:abort',
  'script:setIncludeInPrompt',
]);

export type ScriptInboundMessage = Extract<
  ScriptMessage,
  {
    readonly type:
      | 'script:listMacros'
      | 'script:runMacro'
      | 'script:abort'
      | 'script:setIncludeInPrompt';
  }
>;

/**
 * @primitive ScriptService
 * @invariants
 * - Maps `script:listMacros`, `script:runMacro`, `script:abort`, and `script:setIncludeInPrompt`
 *   onto one shared `MacroRunner` and answers with the matching `.result` frame.
 * - Broadcasts `inline_script_started` / `inline_script_completed` events as `script:event` push frames.
 * @consumers Dormant (not yet wired into `EnginePipeServer` / `main.ts`), `packages/engine/test/psychoscript-vm.integration.test.ts`
 */
export class ScriptService {
  private readonly listeners = new Set<(msg: Message) => void>();
  private pushSeq = 0;

  constructor(private readonly runner: MacroRunner) {}

  publish(event: InlineScriptAgentEvent): void {
    this.pushSeq += 1;
    const frame: Message = {
      v: PROTOCOL_VERSION,
      id: `script-event-${this.pushSeq}`,
      type: 'script:event',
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

  async handleCommand(msg: ScriptInboundMessage): Promise<Message> {
    switch (msg.type) {
      case 'script:listMacros': {
        const macros = this.runner.listMacros(msg.payload.worktreePath);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'script:listMacros.result',
          payload: { macros: [...macros] },
        };
      }
      case 'script:runMacro': {
        const { threadId, name, args, worktreePath, runId } = msg.payload;
        const run = await this.runner.runMacro({
          threadId,
          name,
          ...(args !== undefined ? { args } : {}),
          ...(worktreePath !== undefined ? { worktreePath } : {}),
          ...(runId !== undefined ? { runId } : {}),
        });
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'script:runMacro.result',
          payload: { run },
        };
      }
      case 'script:abort': {
        const { threadId, runId } = msg.payload;
        const aborted = this.runner.abort(threadId, runId);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'script:abort.result',
          payload: { threadId, runId, aborted },
        };
      }
      case 'script:setIncludeInPrompt': {
        const { threadId, runId, includeInNextPrompt } = msg.payload;
        const updated = this.runner.setIncludeInPrompt(threadId, runId, includeInNextPrompt);
        const current = this.runner.getRun(runId);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'script:setIncludeInPrompt.result',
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
