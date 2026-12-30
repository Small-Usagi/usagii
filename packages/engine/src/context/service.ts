import {
  type ContextSettings,
  type ContextStats,
  type Message,
  PROTOCOL_VERSION,
  type SwitchPreflight,
  type SwitchReplayMode,
} from '@usagii/shared';
import type { LocalCache } from '../cache/local-cache';
import type { SqliteWorkerClient } from '../db/worker-client';
import type { CompactionOutcome } from './background-compactor';
import type { ContextItems } from './context-items';

export type ContextInboundMessage = Extract<
  Message,
  {
    readonly type:
      | 'context.settings.get'
      | 'context.settings.update'
      | 'context.stats.get'
      | 'context.cache.clear'
      | 'context.switch.preflight'
      | 'context.compact.run'
      | 'context.items.list'
      | 'context.item.preview'
      | 'context.item.exclude'
      | 'context.item.restore'
      | 'context.reseed';
  }
>;

export const CONTEXT_INBOUND_TYPES = new Set<string>([
  'context.settings.get',
  'context.settings.update',
  'context.stats.get',
  'context.cache.clear',
  'context.switch.preflight',
  'context.compact.run',
  'context.items.list',
  'context.item.preview',
  'context.item.exclude',
  'context.item.restore',
  'context.reseed',
]);

export interface ContextChatDelegate {
  preflightSwitch(input: {
    readonly threadId: string;
    readonly targetRoute: 'fake' | 'openrouter' | 'acp';
    readonly targetHarnessId: string | null;
    readonly targetModelId?: string;
    readonly targetProviderId?: string;
    readonly replayMode?: SwitchReplayMode;
  }): Promise<SwitchPreflight>;
  runManualCompaction(threadId: string): Promise<CompactionOutcome>;
  readonly contextItems: ContextItems;
}

export class ContextService {
  constructor(
    private readonly options: {
      readonly worker: SqliteWorkerClient;
      readonly localCache: LocalCache;
      readonly chatDelegate?: ContextChatDelegate;
    },
  ) {}

  async handleCommand(msg: ContextInboundMessage): Promise<Message> {
    switch (msg.type) {
      case 'context.settings.get': {
        const settings = await this.options.worker.contextOp<ContextSettings>('getContextSettings');
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'context.settings',
          payload: { settings },
        };
      }
      case 'context.settings.update': {
        const settings = await this.options.worker.contextOp<ContextSettings>(
          'updateContextSettings',
          msg.payload.settings,
        );
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'context.settings',
          payload: { settings },
        };
      }
      case 'context.stats.get': {
        const stats = await this.options.localCache.getStats();
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'context.stats',
          payload: stats,
        };
      }
      case 'context.cache.clear': {
        await this.options.localCache.clear(msg.payload.namespace);
        const stats: ContextStats = await this.options.localCache.getStats();
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'context.stats',
          payload: stats,
        };
      }
      case 'context.switch.preflight': {
        if (!this.options.chatDelegate) {
          throw new Error('context_chat_delegate_unavailable');
        }
        const preflight = await this.options.chatDelegate.preflightSwitch(msg.payload);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'context.switch.preflight.result',
          payload: preflight,
        };
      }
      case 'context.items.list':
      case 'context.item.preview':
      case 'context.item.exclude':
      case 'context.item.restore':
      case 'context.reseed':
        return this.handleItems(msg);
      case 'context.compact.run': {
        if (!this.options.chatDelegate) {
          throw new Error('context_chat_delegate_unavailable');
        }
        const outcome = await this.options.chatDelegate.runManualCompaction(msg.payload.threadId);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'context.compact.result',
          payload: {
            threadId: msg.payload.threadId,
            compacted: outcome.compacted,
            checkpointId: outcome.checkpointId,
            summaryTokens: outcome.summaryTokens,
            sourceTokens: outcome.sourceTokens,
            ...(outcome.reason ? { reason: outcome.reason } : {}),
          },
        };
      }
    }
  }

  private async handleItems(
    msg: Extract<
      ContextInboundMessage,
      {
        readonly type:
          | 'context.items.list'
          | 'context.item.preview'
          | 'context.item.exclude'
          | 'context.item.restore'
          | 'context.reseed';
      }
    >,
  ): Promise<Message> {
    const items = this.options.chatDelegate?.contextItems;
    if (!items) throw new Error('context_chat_delegate_unavailable');
    const reply = { v: PROTOCOL_VERSION, id: msg.id } as const;
    switch (msg.type) {
      case 'context.items.list':
        return {
          ...reply,
          type: 'context.items.list.result',
          payload: await items.list(msg.payload.threadId),
        };
      case 'context.item.preview':
        return {
          ...reply,
          type: 'context.item.preview.result',
          payload: await items.preview(msg.payload),
        };
      case 'context.item.exclude':
        return {
          ...reply,
          type: 'context.exclusion.result',
          payload: await items.exclude(msg.payload),
        };
      case 'context.item.restore':
        return {
          ...reply,
          type: 'context.exclusion.result',
          payload: await items.restore(msg.payload),
        };
      case 'context.reseed':
        return {
          ...reply,
          type: 'context.reseed.result',
          payload: await items.reseed(msg.payload.threadId),
        };
    }
  }
}
