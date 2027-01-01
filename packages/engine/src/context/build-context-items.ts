import { type ContextItem, fileRefPath, parseUserTurnEnvelope } from '@usagii/shared';
import type { HandoffSourceRow as Row } from '../acp/handoff';
import { resolveRowPin } from '../db/event-metadata';
import { toolField, toolText } from './context-item-text';
import {
  type ContextExclusion,
  estimateImageTokens,
  estimateOutputTokens,
  formatOneLine,
  itemKeyOf,
  parsePayload,
  promptParts,
} from './exclusions';

export interface AttachedImage {
  readonly ordinal: number;
  readonly label: string;
  readonly width?: number;
  readonly height?: number;
}

/** The list entry, with what pruning it needs to know. */
export interface ItemDetail extends ContextItem {
  readonly seq: string;
  /** Events of the item, its own `eventId` first. */
  readonly events: readonly string[];
  /** Files whose text it holds, as written in the event. */
  readonly paths: readonly string[];
  /** What it says, and where the rest is kept when that is too long for the event. */
  readonly text: string;
  readonly outputDigest?: string | undefined;
  /** Exclusion belonging directly to this item (not inherited from a parent prompt). */
  readonly ownExclusion: ContextExclusion | null;
}

/** Everything of the conversation a person can prune, oldest first. */
export function buildContextItems(input: {
  readonly rows: readonly Row[];
  readonly images: ReadonlyMap<string, readonly AttachedImage[]>;
  readonly exclusions: readonly ContextExclusion[];
  readonly pinnedItemIds: ReadonlySet<string>;
  /** Last turn a compaction summary replaced. */
  readonly compactedUpTo: string | null;
  readonly countTokens: (text: string) => number;
}): ItemDetail[] {
  const { rows, countTokens } = input;
  const turnOrder = [...new Set(rows.flatMap((r) => r.turnId ?? []))];
  const compactedTurns = new Set(
    input.compactedUpTo && turnOrder.includes(input.compactedUpTo)
      ? turnOrder.slice(0, turnOrder.indexOf(input.compactedUpTo) + 1)
      : [],
  );
  const rootTurn = rows.find((r) => r.kind === 'turn.started')?.turnId ?? null;

  interface Group {
    readonly key: string;
    readonly first: Row;
    readonly turnId: string;
    readonly rows: { readonly row: Row; readonly payload: Record<string, unknown> }[];
  }
  const groups = new Map<string, Group>();
  for (const row of rows) {
    const payload = parsePayload(row.payloadJson);
    const key = itemKeyOf({ ...row, payload });
    if (!key || !row.turnId || !row.eventId) continue;
    const group = groups.get(key) ?? { key, first: row, turnId: row.turnId, rows: [] };
    group.rows.push({ row, payload });
    groups.set(key, group);
  }

  const exclusionsOf = new Map<string, ContextExclusion[]>();
  for (const exclusion of input.exclusions) {
    const known = exclusionsOf.get(exclusion.eventId);
    if (known) known.push(exclusion);
    else exclusionsOf.set(exclusion.eventId, [exclusion]);
  }

  const items: ItemDetail[] = [];
  for (const { first, turnId, rows: members } of groups.values()) {
    const events = members.flatMap((m) => m.row.eventId ?? []);
    const excluded = events.flatMap((id) => exclusionsOf.get(id) ?? []);
    const add = (
      kind: ContextItem['kind'],
      item: Pick<ContextItem, 'label' | 'tokens'> &
        Partial<Pick<ItemDetail, 'partKey' | 'paths' | 'text' | 'outputDigest'>>,
      pinId: string,
    ): void => {
      const partKey = item.partKey ?? '';
      const byPart = (key: string) => excluded.find((e) => e.partKey === key);
      const own = byPart(partKey);
      const parent = partKey !== '' ? byPart('') : undefined;
      // Pruning a whole message prunes its attachments too; the message counts their tokens.
      const superseded = parent?.state === 'active';
      const by = superseded ? parent : (own ?? parent);
      items.push({
        eventId: by?.eventId ?? events[0] ?? '',
        partKey,
        turnId,
        kind,
        label: formatOneLine(item.label),
        tokens: item.tokens,
        pinned:
          !by?.unpinned &&
          (input.pinnedItemIds.has(`turn:${turnId}:${pinId}`) ||
            members.some((m) => resolveRowPin(m.row, m.payload).isPinned)),
        rootGoal: kind === 'prompt' && turnId === rootTurn,
        compacted: compactedTurns.has(turnId),
        exclusion: by
          ? {
              id: by.id,
              state: by.state,
              recallPolicy: by.recallPolicy,
              tokensSaved: own && !superseded ? by.tokenSavedEst : 0,
            }
          : null,
        seq: first.seq,
        events,
        paths: item.paths ?? [],
        text: item.text ?? item.label,
        outputDigest: item.outputDigest,
        ownExclusion: own ?? null,
      });
    };
    const last = members.at(-1)?.payload ?? {};
    const joined = (): string => members.map((m) => String(m.payload.text ?? '')).join('');
    if (first.kind === 'turn.started') {
      const prompt = typeof last.prompt === 'string' ? last.prompt : '';
      const parts = promptParts(prompt);
      const attached = parts.map((part) => ({
        partKey: part.key,
        label: part.label,
        tokens: countTokens(part.content),
        text: part.content,
        paths: [fileRefPath(part.ref) ?? []].flat(),
      }));
      const partTokens = attached.reduce((sum, part) => sum + part.tokens, 0);
      add(
        'prompt',
        {
          label: parseUserTurnEnvelope(prompt).prompt,
          tokens: Math.max(0, countTokens(prompt) - partTokens),
          paths: attached.flatMap((part) => part.paths),
        },
        'user',
      );
      for (const part of attached) add('attachment', part, 'user');
      for (const image of input.images.get(turnId) ?? []) {
        const partKey = `image:${image.ordinal}`;
        add(
          'attachment',
          { partKey, label: image.label, tokens: estimateImageTokens(image), text: '' },
          'user',
        );
      }
    } else if (first.kind === 'turn.steer') {
      const prompt = typeof last.prompt === 'string' ? last.prompt : '';
      const itemId = typeof last.itemId === 'string' ? last.itemId : 'note';
      add(
        'prompt',
        { label: prompt, tokens: countTokens(prompt), text: prompt },
        `steer:${itemId}`,
      );
    } else if (first.kind === 'text.range') {
      add('reply', { label: joined(), tokens: countTokens(joined()) }, 'assistant');
    } else if (first.kind === 'thought.range') {
      add('thinking', { label: joined(), tokens: countTokens(joined()) }, 'thought');
    } else if (first.kind === 'plan.update') {
      const text = JSON.stringify(last.entries ?? []);
      const entries = Array.isArray(last.entries) ? (last.entries as { content?: unknown }[]) : [];
      const label = entries.map((entry) => String(entry.content ?? '')).join(', ');
      add('plan', { label, tokens: countTokens(text) }, 'plan');
    } else {
      const all = members.map((m) => m.payload);
      const field = (name: string): string => toolField(all, name);
      const shown = [field('title'), field('command'), field('summary')].filter(Boolean).join('\n');
      const output = Math.max(0, ...all.map((p) => estimateOutputTokens(p, countTokens)));
      const paths = [...new Set(all.flatMap((p) => (Array.isArray(p.paths) ? p.paths : [])))];
      const tokens = countTokens(shown) + output;
      const id = String(members[0]?.payload.toolCallId ?? '');
      const label = field('title');
      add('tool', { label, tokens, paths: paths.map(String), ...toolText(all) }, `tool:${id}`);
    }
  }
  return items;
}
