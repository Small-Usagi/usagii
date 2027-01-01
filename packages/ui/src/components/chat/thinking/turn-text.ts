import type { HydratedActivity } from '../../../lib/chat-session';

type TextKind = 'thought' | 'message';

/** All thinking or all reply text of a turn, in the order it was written; both when no kind is given. */
export function joinText(activity: readonly HydratedActivity[], kind?: TextKind): string {
  let text = '';
  for (const item of activity) {
    if (item.kind !== 'tool' && (kind === undefined || item.kind === kind)) text += item.text;
  }
  return text;
}

function unsavedText(activity: readonly HydratedActivity[], kind: TextKind, live: string): string {
  const saved = joinText(activity, kind);
  return live.length > saved.length && live.startsWith(saved) ? live.slice(saved.length) : '';
}

/** Adds text that streamed in after the saved activity, where it belongs in the order. */
export function withLiveText(
  activity: readonly HydratedActivity[],
  thoughtText: string,
  replyText: string,
): readonly HydratedActivity[] {
  const tails: Record<TextKind, string> = {
    thought: unsavedText(activity, 'thought', thoughtText),
    message: unsavedText(activity, 'message', replyText),
  };
  if (!tails.thought && !tails.message) return activity;
  const out = [...activity];
  // What was being written goes on first; otherwise an agent thinks before it speaks.
  const order: TextKind[] =
    out.at(-1)?.kind === 'message' ? ['message', 'thought'] : ['thought', 'message'];
  for (const kind of order) {
    const text = tails[kind];
    if (!text) continue;
    const last = out.at(-1);
    if (last?.kind === kind) out[out.length - 1] = { ...last, text: last.text + text };
    else out.push({ kind, id: `${kind}-live`, text });
  }
  return out;
}

/** Activity as it was when the first `length` characters of its text had been written. */
export function cutAtText(
  activity: readonly HydratedActivity[],
  length: number,
): readonly HydratedActivity[] {
  const out: HydratedActivity[] = [];
  let left = length;
  for (const item of activity) {
    if (item.kind !== 'tool' && item.text.length > left) {
      if (left > 0) out.push({ ...item, text: item.text.slice(0, left) });
      break;
    }
    out.push(item);
    if (item.kind !== 'tool') left -= item.text.length;
  }
  return out;
}

/**
 * Takes the reply out of a turn's activity: the message at its end. Once the turn is over it is the last message,
 * whatever came after it, so a reply is never left among the folded steps. Blank text is dropped.
 */
export function splitReply(
  activity: readonly HydratedActivity[],
  over: boolean,
): { readonly work: readonly HydratedActivity[]; readonly reply: string } {
  const items = activity.filter((item) => item.kind === 'tool' || item.text.trim());
  const at = over
    ? items.findLastIndex((item) => item.kind === 'message')
    : items.at(-1)?.kind === 'message'
      ? items.length - 1
      : -1;
  if (at < 0) return { work: items, reply: '' };
  let start = at;
  while (start > 0 && items[start - 1]?.kind === 'message') start -= 1;
  const reply = items
    .slice(start, at + 1)
    .map((item) => (item.kind === 'message' ? item.text : ''))
    .join('');
  return { work: [...items.slice(0, start), ...items.slice(at + 1)], reply };
}
