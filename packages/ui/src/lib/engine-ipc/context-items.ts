import type { EngineTransport, PayloadOf } from './transport';

/** Everything of a chat's context a person can take out, item by item. */
export interface ContextItemsIpc {
  listItems(threadId: string): Promise<PayloadOf<'context.items.list.result'>>;
  /** The start of one item's text. */
  previewItem(
    input: PayloadOf<'context.item.preview'>,
  ): Promise<PayloadOf<'context.item.preview.result'>>;
  excludeItem(
    input: PayloadOf<'context.item.exclude'>,
  ): Promise<PayloadOf<'context.exclusion.result'>>;
  restoreItem(
    input: PayloadOf<'context.item.restore'>,
  ): Promise<PayloadOf<'context.exclusion.result'>>;
  /** Starts the agent's session again, so what was pruned leaves its memory too. */
  reseed(threadId: string): Promise<PayloadOf<'context.reseed.result'>>;
}

export function createContextItemsIpc({
  request,
}: Pick<EngineTransport, 'request'>): ContextItemsIpc {
  return {
    listItems: (threadId) =>
      request('context.items.list', { threadId }, 'context.items.list.result'),
    previewItem: (input) => request('context.item.preview', input, 'context.item.preview.result'),
    excludeItem: (input) => request('context.item.exclude', input, 'context.exclusion.result'),
    restoreItem: (input) => request('context.item.restore', input, 'context.exclusion.result'),
    reseed: (threadId) => request('context.reseed', { threadId }, 'context.reseed.result'),
  };
}
