import type { ContextItem } from '@usagii/shared';
import { itemKey } from './context-items-store';

export type ContextOrder = 'size' | 'message';

export type ListRow =
  | {
      readonly kind: 'heading';
      readonly id: string;
      /** The message's place in the chat, or the name of a part of the list. */
      readonly of: number | 'summary' | 'fixed';
      /** Left out where the part takes no space of its own. */
      readonly tokens?: number;
    }
  | {
      readonly kind: 'item';
      readonly id: string;
      readonly item: ContextItem;
      /** Removed along with the message it belongs to, so the message's own Undo brings it back. */
      readonly withMessage: boolean;
    }
  | { readonly kind: 'fixed'; readonly id: 'system' | 'tools'; readonly tokens: number };

const isGone = (item: ContextItem): boolean => item.exclusion?.state === 'active';

/** Tokens of the attachments and of everything else that the next message sends. */
export function itemTotals(
  items: readonly ContextItem[],
  /** The engine's own total, which also counts items the list left out. */
  sent: number,
): { readonly files: number; readonly messages: number } {
  let files = 0;
  for (const item of items) {
    if (item.kind === 'attachment' && !item.compacted && !isGone(item)) files += item.tokens;
  }
  files = Math.min(files, Math.max(0, sent));
  return { files, messages: Math.max(0, sent - files) };
}

/**
 * The page's rows, top to bottom. Largest first ignores what is removed, so a row stays where it is
 * when it goes and its Undo is under the same pointer. Items a summary replaced come after the rest.
 */
export function buildListRows(input: {
  readonly items: readonly ContextItem[];
  readonly order: ContextOrder;
  /** Place of each message in the whole chat, so a cut-off list still counts right. */
  readonly messageNumber: ReadonlyMap<string, number>;
  readonly system: number;
  readonly tools: number;
}): readonly ListRow[] {
  const messageExclusion = new Map<string | null, string>();
  for (const item of input.items) {
    if (item.partKey === '' && item.kind === 'prompt' && item.exclusion) {
      messageExclusion.set(item.turnId, item.exclusion.id);
    }
  }
  const row = (item: ContextItem): ListRow => ({
    kind: 'item',
    id: itemKey(item),
    item,
    withMessage:
      item.partKey !== '' &&
      item.exclusion !== null &&
      messageExclusion.get(item.turnId) === item.exclusion.id,
  });
  const rows: ListRow[] = [];
  if (input.order === 'size') {
    const live = input.items.filter((item) => !item.compacted);
    const summarized = input.items.filter((item) => item.compacted);
    for (const item of live.sort((a, b) => b.tokens - a.tokens)) rows.push(row(item));
    if (summarized.length > 0) rows.push({ kind: 'heading', id: 'summary', of: 'summary' });
    for (const item of summarized) rows.push(row(item));
  } else {
    const byTurn = new Map<string, ContextItem[]>();
    for (const item of input.items) {
      const known = byTurn.get(item.turnId ?? '');
      if (known) known.push(item);
      else byTurn.set(item.turnId ?? '', [item]);
    }
    let index = 0;
    for (const [turnId, list] of byTurn) {
      index += 1;
      rows.push({
        kind: 'heading',
        id: `turn:${turnId}`,
        of: input.messageNumber.get(turnId) ?? index,
        tokens: list.reduce((n, item) => n + (item.compacted || isGone(item) ? 0 : item.tokens), 0),
      });
      for (const item of list) rows.push(row(item));
    }
  }
  const fixed = input.system + input.tools;
  if (fixed > 0) {
    rows.push({ kind: 'heading', id: 'fixed', of: 'fixed', tokens: fixed });
    if (input.system > 0) rows.push({ kind: 'fixed', id: 'system', tokens: input.system });
    if (input.tools > 0) rows.push({ kind: 'fixed', id: 'tools', tokens: input.tools });
  }
  return rows;
}

/** The size every row's little bar is measured against. */
export function largestRow(rows: readonly ListRow[]): number {
  let most = 1;
  for (const row of rows) {
    if (row.kind === 'item' && !row.item.compacted) most = Math.max(most, row.item.tokens);
    if (row.kind === 'fixed') most = Math.max(most, row.tokens);
  }
  return most;
}
