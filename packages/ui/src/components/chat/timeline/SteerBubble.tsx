import type { JSX } from '@solidjs/web';
import { parseUserTurnEnvelope, readAnnotationTokens } from '@usagii/shared';
import { withoutSessionContext } from '../../../lib/chat-session';
import { sentReferences } from '../../../lib/sent-references';
import { ChatBubble } from '../../../primitives/display/ChatBubble';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { MessageText } from './SentPromptBody';

/** A message the user sent while the turn ran, where the model got it. */
export function SteerBubble(props: { readonly prompt: string }): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <div class="ura-user-steer-wrap" data-steer="true">
      <span class="sr-only">{t('chat.timeline.userRole')}</span>
      <ChatBubble tail={false} class="ura-chat-user-bubble">
        <span class="ura-chat-user-text">
          <MessageText
            text={readAnnotationTokens(
              withoutSessionContext(parseUserTurnEnvelope(props.prompt).prompt),
            )}
            references={sentReferences(props.prompt)}
          />
        </span>
      </ChatBubble>
    </div>
  );
}
