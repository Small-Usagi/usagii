import type { JSX } from '@solidjs/web';
import { InlineAlert } from '../../../primitives/controls';
import { Button } from '../../../primitives/controls/Button';
import { usePrimitiveTranslate } from '../../../primitives/shared';

/** No usable harness: a docked notice attached above the composer, never inside the input. */
export function NoHarnessNotice(props: {
  readonly onOpenHarnesses: (() => void) | undefined;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <div class="ura-chat-column ura-chat-composer-dock">
      <InlineAlert
        tone="warning"
        variant="docked"
        message={t('chat.composer.noHarnesses')}
        action={
          props.onOpenHarnesses ? (
            <Button variant="secondary" size="sm" onClick={() => props.onOpenHarnesses?.()}>
              {t('providers.binding.openHarnesses')}
            </Button>
          ) : undefined
        }
      />
    </div>
  );
}
