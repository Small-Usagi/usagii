import { type HydratedMessagePart, parseUserTurnEnvelope } from '@usagii/shared';
import { type HydratedTurn, withoutSessionContext } from '../../lib/chat-session';

/** The prompt and parts a side-chat bubble shows: envelope blocks and the first turn's quote prefix are model-only. */
export function sideChatPromptDisplay(
  turn: HydratedTurn,
  quotePrefix: string,
  firstTurnId: string | undefined,
): { readonly prompt: string; readonly parts: readonly HydratedMessagePart[] } {
  const isFirst = quotePrefix.length > 0 && turn.turnId === firstTurnId;
  const { prompt } = parseUserTurnEnvelope(turn.prompt);
  const shownPrompt =
    isFirst && prompt.startsWith(quotePrefix) ? prompt.slice(quotePrefix.length) : prompt;
  let stripped = !isFirst;
  const parts = turn.parts.map((part) => {
    if (part.kind !== 'text') return part;
    const text = withoutSessionContext(part.text ?? '');
    if (!stripped && text.startsWith(quotePrefix)) {
      stripped = true;
      return { ...part, text: text.slice(quotePrefix.length) };
    }
    return text === (part.text ?? '') ? part : { ...part, text };
  });
  return { prompt: withoutSessionContext(shownPrompt), parts };
}
