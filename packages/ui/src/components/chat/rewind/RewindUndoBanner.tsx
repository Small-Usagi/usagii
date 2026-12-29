import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import { Button } from '../../../primitives';
import { usePrimitiveTranslate } from '../../../primitives/shared';

/**
 * @feature RewindUndoBanner
 * @invariants Docked above the composer while the newest rewind can still be taken back: until the
 * next turn starts in that folder. `role="status"`, so a rewind is announced without taking focus.
 * @consumers `ChatWorkspace`, the component kit
 */
export function RewindUndoBanner(props: {
  readonly text: string;
  /** Files the rewind left alone. */
  readonly note?: string | undefined;
  readonly undoing?: boolean;
  readonly onUndo: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <div class="ura-chat-column ura-chat-composer-dock pb-2">
      <div class="ura-rewind-banner" role="status">
        <p>
          {props.text}
          <Show when={props.note}>{(note) => <span> {note()}</span>}</Show>
        </p>
        <Button size="sm" variant="secondary" loading={props.undoing} onClick={props.onUndo}>
          {t('chat.rewind.undo')}
        </Button>
      </div>
    </div>
  );
}
