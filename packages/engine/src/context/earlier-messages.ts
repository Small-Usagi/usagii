import type { HandoffReplayItem, HandoffSourceRow } from '../acp/handoff';
import { maskRecallText } from '../tools/recall-page';
import { parsePayload, readPruneStub } from './exclusions';
import type { TokenCounter } from './tokenizer';

/** Most tokens the list takes from a handoff. */
export const EARLIER_MESSAGES_MAX_TOKENS = 250;
const LABEL_CHARS = 90;
const HEADING =
  '### Earlier Messages\nNot included in full here. The `recall_thread_history` tool or `usagii-lookup` command, if you have one, finds them by words or reads one in full by its event_id.';

function label(text: string): string {
  const line = maskRecallText(text).replace(/\s+/g, ' ').trim();
  return line.length > LABEL_CHARS ? `${line.slice(0, LABEL_CHARS).trimEnd()}...` : line;
}

/**
 * @primitive earlierMessages (`packages/engine/src/context/earlier-messages.ts`)
 * @invariants
 * - Lists the user's messages that a handoff leaves out, each with the `event_id` of the message and
 *   of its reply, so the next harness knows what `recall_thread_history` can fetch.
 * - The first message and then the newest ones that fit in `maxTokens`, oldest first; it says how
 *   many more there are. Empty when nothing was left out or not even one fits.
 * - Secrets are masked. Pruned messages (their text is a stub) are not listed, and a reply that is
 *   kept from lookups has no number.
 * @consumers `HandoffCompiler`, `packages/engine/test/earlier-messages.test.ts`
 */
export function earlierMessages(input: {
  readonly rows: readonly HandoffSourceRow[];
  readonly items: readonly HandoffReplayItem[];
  /** `itemId`s the handoff already holds. */
  readonly shown: ReadonlySet<string>;
  readonly maxTokens: number;
  readonly counter: TokenCounter;
  readonly targetFamily?: string;
}): string {
  const { items, shown, counter, targetFamily } = input;
  const missing = items.filter(
    (item) =>
      item.kind === 'turn' &&
      item.role === 'user' &&
      item.text.trim() !== '' &&
      readPruneStub(item.text) === null &&
      !shown.has(item.itemId),
  );
  if (missing.length === 0) return '';
  const replies = new Map<string, string | null>();
  for (const row of input.rows) {
    if (row.kind !== 'text.range' || !row.turnId) continue;
    const id = `turn:${row.turnId}:user`;
    const known = replies.get(id);
    if (known === null) continue;
    if (known !== undefined && BigInt(row.seq) >= BigInt(known)) continue;
    // The first piece of a pruned reply holds the stub.
    const { text } = parsePayload(row.payloadJson);
    const blocked = typeof text === 'string' && readPruneStub(text) === 'blocked';
    replies.set(id, blocked ? null : row.seq);
  }
  const line = (item: HandoffReplayItem): string => {
    const reply = replies.get(item.itemId);
    return `- event_id=${item.seq}${reply ? ` (reply: event_id=${reply})` : ''}: ${label(item.text)}`;
  };
  const render = (picked: ReadonlySet<HandoffReplayItem>): string => {
    const left = missing.length - picked.size;
    const lines = missing.filter((item) => picked.has(item)).map(line);
    if (left > 0) lines.push(`- and ${left} more`);
    return `${HEADING}\n${lines.join('\n')}`;
  };
  const picked = new Set<HandoffReplayItem>();
  const [first, ...later] = missing;
  for (const item of [first, ...later.toReversed()]) {
    if (!item) continue;
    picked.add(item);
    if (counter.countTokens(render(picked), targetFamily) > input.maxTokens) {
      picked.delete(item);
      break;
    }
  }
  return picked.size > 0 ? render(picked) : '';
}
