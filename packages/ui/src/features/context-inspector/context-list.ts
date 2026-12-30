import type { ContextItem } from '@usagii/shared';
import { itemKey } from './context-items-store';

export type ContextOrder = 'size' | 'prompt';

/** Rows a group starts with, and how many more each press of Show More adds. */
export const GROUP_ROWS = 5;
export const MORE_ROWS = 20;

/** One line of plain words, without the marks of its Markdown. */
export const plainLabel = (item: ContextItem): string =>
  item.label.replace(/`+|\*\*|^#+\s+/g, '').trim();

export type ListRow =
  | {
      readonly kind: 'heading';
      readonly id: string;
      /** A type of item, a prompt's group, or a named part of the list. */
      readonly of: ContextItem['kind'] | 'request' | 'summary' | 'fixed';
      /** What the person asked, over a prompt's group; empty when the list has no prompt for it. */
      readonly prompt?: string;
      /** Items in the group, also those behind Show More. */
      readonly count?: number;
      /** Left out where the part takes no space of its own, as when a summary replaced all of it. */
      readonly tokens?: number;
    }
  | {
      readonly kind: 'item';
      readonly id: string;
      readonly item: ContextItem;
      /** Removed along with the message it belongs to, so the message's own Undo brings it back. */
      readonly withMessage: boolean;
      /** The heading it stands under, which decides what the row itself still has to say. */
      readonly under: 'kind' | 'request' | 'summary';
      /** A summary replaced it, and its heading does not say so for the whole group. */
      readonly saysSummarized: boolean;
    }
  | {
      readonly kind: 'more';
      readonly id: string;
      readonly group: string;
      /** How many rows the next press shows. */
      readonly count: number;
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
 * The page's rows, top to bottom, in groups that each show a few rows and then Show More. Largest
 * first groups by type; what is removed still counts for the order, so a row and its group stay where
 * they are when it goes and its Undo is under the same pointer. Items a summary replaced come after
 * the rest. By prompt keeps the order of the chat.
 */
export function buildListRows(input: {
  readonly items: readonly ContextItem[];
  readonly order: ContextOrder;
  /** How many rows of a group are shown, by the group's id. */
  readonly shown: (group: string) => number;
  readonly system: number;
  readonly tools: number;
}): readonly ListRow[] {
  const messageExclusion = new Map<string | null, string>();
  for (const item of input.items) {
    if (item.partKey === '' && item.kind === 'prompt' && item.exclusion) {
      messageExclusion.set(item.turnId, item.exclusion.id);
    }
  }
  const row = (
    item: ContextItem,
    under: 'kind' | 'request' | 'summary',
    saysSummarized: boolean,
  ): ListRow => ({
    kind: 'item',
    id: itemKey(item),
    item,
    under,
    saysSummarized,
    withMessage:
      item.partKey !== '' &&
      item.exclusion !== null &&
      messageExclusion.get(item.turnId) === item.exclusion.id,
  });
  const rows: ListRow[] = [];
  const live = (list: readonly ContextItem[]): number =>
    list.reduce((n, item) => n + (item.compacted || isGone(item) ? 0 : item.tokens), 0);
  const add = (
    group: string,
    list: readonly ContextItem[],
    under: 'kind' | 'request' | 'summary',
  ) => {
    const mixed = under === 'request' && !list.every((item) => item.compacted);
    const limit = input.shown(group);
    for (const item of list.slice(0, limit)) rows.push(row(item, under, mixed && item.compacted));
    const rest = list.length - limit;
    if (rest > 0) {
      rows.push({ kind: 'more', id: `more:${group}`, group, count: Math.min(rest, MORE_ROWS) });
    }
  };
  const groupBy = <K>(key: (item: ContextItem) => K, from: readonly ContextItem[]) => {
    const groups = new Map<K, ContextItem[]>();
    for (const item of from) {
      const known = groups.get(key(item));
      if (known) known.push(item);
      else groups.set(key(item), [item]);
    }
    return groups;
  };
  if (input.order === 'size') {
    const kinds = groupBy(
      (item) => item.kind,
      input.items.filter((item) => !item.compacted),
    );
    const size = (list: readonly ContextItem[]) => list.reduce((n, item) => n + item.tokens, 0);
    for (const [kind, list] of [...kinds].sort(([, a], [, b]) => size(b) - size(a))) {
      const id = `kind:${kind}`;
      rows.push({ kind: 'heading', id, of: kind, count: list.length, tokens: live(list) });
      add(
        id,
        list.sort((a, b) => b.tokens - a.tokens),
        'kind',
      );
    }
    const summarized = input.items.filter((item) => item.compacted);
    if (summarized.length > 0) {
      rows.push({ kind: 'heading', id: 'summary', of: 'summary', count: summarized.length });
      add('summary', summarized, 'summary');
    }
  } else {
    for (const [turnId, list] of groupBy((item) => item.turnId ?? '', input.items)) {
      const id = `turn:${turnId}`;
      const asked = list.find((item) => item.kind === 'prompt' && item.partKey === '');
      const prompt = asked ? plainLabel(asked) : '';
      const all = list.every((item) => item.compacted);
      const cost = all ? {} : { tokens: live(list) };
      rows.push({ kind: 'heading', id, of: 'request', prompt, ...cost });
      add(id, list, 'request');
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
