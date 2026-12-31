import type { HydratedActivity } from '../../../lib/chat-session';

const SENTENCE_OVER_RE = /[.!?:;…。！？：；)\]"'`*]\s*$|\n\s*$/;
const CONTINUES_RE = /^(?: \S|\p{Ll}|[,.;:)])/u;
const SENTENCE_END_RE = /[.!?。！？](?=\s|$)|\n/;

/**
 * Gives a sentence its end back when a tool call cut it in two ("Appro" / tool / "vals core."): the rest of the
 * sentence moves up to where it began. Chats saved before the engine stored text ahead of tool calls need this.
 */
export function finishSentences(
  activity: readonly HydratedActivity[],
): readonly HydratedActivity[] {
  let out: HydratedActivity[] | undefined;
  const last = { thought: -1, message: -1 };
  for (const [index, item] of activity.entries()) {
    if (item.kind === 'tool') {
      out?.push(item);
      continue;
    }
    const at = last[item.kind];
    const before = at < 0 ? undefined : (out ?? activity)[at];
    if (
      before?.kind === item.kind &&
      at < (out?.length ?? index) - 1 &&
      !SENTENCE_OVER_RE.test(before.text.slice(-8)) &&
      CONTINUES_RE.test(item.text)
    ) {
      const end = SENTENCE_END_RE.exec(item.text);
      const cut = end ? end.index + 1 : item.text.length;
      out ??= activity.slice(0, index);
      out[at] = { ...before, text: before.text + item.text.slice(0, cut) };
      const rest = item.text.slice(cut);
      if (!rest.trim()) {
        // Blank rests stay, so the text as a whole keeps its length.
        if (rest) out.push({ ...item, text: rest });
        continue;
      }
      out.push({ ...item, text: rest });
    } else {
      out?.push(item);
    }
    if (item.text.trim()) last[item.kind] = (out?.length ?? index + 1) - 1;
  }
  return out ?? activity;
}
