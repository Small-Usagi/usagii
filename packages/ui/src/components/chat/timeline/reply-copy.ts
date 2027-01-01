import type { HydratedActivity } from '../../../lib/chat-session';
import { renderSafeMarkdown } from '../../../lib/markdown';
import { getPassageText } from '../../../lib/passage-anchor';
import { finishSentences } from '../thinking/finish-sentences';
import { withLiveText } from '../thinking/turn-text';

/** Everything the agent wrote in a turn, message by message; `replyText` alone runs them together. */
function replyMessages(activity: readonly HydratedActivity[], replyText: string): string[] {
  const messages: string[] = [];
  let joins = false;
  for (const item of finishSentences(withLiveText(activity, '', replyText))) {
    if (item.kind === 'message') {
      if (joins) messages[messages.length - 1] += item.text;
      else if (item.text.trim()) messages.push(item.text);
      if (item.text.trim()) joins = true;
    } else if (item.kind === 'tool' || item.text.trim()) {
      joins = false;
    }
  }
  return messages.map((text) => text.trim());
}

/** The whole reply as markdown. */
export const copySource = (activity: readonly HydratedActivity[], replyText: string): string =>
  replyMessages(activity, replyText).join('\n\n');

/** The whole reply as it reads on screen, with the messages that are folded away. */
export function copyReadable(
  activity: readonly HydratedActivity[],
  replyText: string,
  shown: HTMLElement | undefined,
): string {
  const messages = replyMessages(activity, replyText);
  if (messages.length < 2 && shown) return getPassageText(shown);
  return messages
    .map((text) => {
      const el = document.createElement('div');
      el.innerHTML = renderSafeMarkdown(text);
      return getPassageText(el);
    })
    .join('\n\n');
}
