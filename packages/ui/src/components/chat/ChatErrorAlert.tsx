import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import type { CatalogKey } from '../../i18n/types';
import { IconButton } from '../../primitives/controls/IconButton';
import { InlineAlert } from '../../primitives/controls/InlineAlert';
import { X } from '../../primitives/icon';
import { usePrimitiveTranslate } from '../../primitives/shared';

const MESSAGES = new Map<string, CatalogKey>([
  ['key_required', 'chat.error.keyRequired'],
  ['not_found', 'chat.error.notFound'],
  ['harness_unavailable', 'chat.error.harnessUnavailable'],
  ['plan_disabled', 'chat.error.planDisabled'],
  ['approvals_unsupported', 'chat.error.approvalsUnsupported'],
  ['prompt_blocked', 'chat.error.promptBlocked'],
  ['thread_busy', 'chat.error.threadBusy'],
  ['prompt_too_long', 'chat.error.tooLong'],
  ['send_stopped', 'chat.error.sendStopped'],
  ['pending_images', 'chat.composer.pendingImagesBlocked'],
]);

/** A chat's last failed action, docked on its composer, where most of them start. Used by the main and side chat. */
export function ChatErrorAlert(props: {
  readonly code: string | null;
  readonly onDismiss: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const message = (code: string): string => {
    const key = MESSAGES.get(code);
    return key ? t(key) : t('chat.error.generic', { code });
  };
  return (
    <Show when={props.code}>
      {(code) => (
        <div class="ura-chat-column ura-chat-composer-dock">
          <InlineAlert
            variant="docked"
            message={message(code())}
            action={
              <IconButton
                size="xs"
                variant="ghost"
                ariaLabel={t('primitive.close')}
                onClick={() => props.onDismiss()}
                icon={<X class="size-3.5 shrink-0" aria-hidden="true" />}
              />
            }
          />
        </div>
      )}
    </Show>
  );
}
