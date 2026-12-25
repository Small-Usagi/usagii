import type { JSX } from '@solidjs/web';
import { createMemo, Show } from 'solid-js';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import { createUpdateStatus } from '../../lib/update-status';
import { ChromeIconButton } from '../../primitives/controls/ChromeIconButton';
import { Download } from '../../primitives/icon';

/**
 * Says in the title bar that a new version was found or is ready to install, and leads to the Updates page. It never
 * downloads or restarts anything itself, and it is gone while there is nothing for the user to decide.
 */
export function UpdateTitlebarButton(props: { readonly onOpen: () => void }): JSX.Element {
  const t = usePrimitiveTranslate();
  const status = createUpdateStatus();
  const label = createMemo((): string | undefined => {
    const version = status.target();
    switch (status.moment()) {
      case 'available':
        return t('updates.card.available', { version });
      case 'ready':
      case 'busy':
        return t('about.ready', { version });
      default:
        return undefined;
    }
  });

  return (
    <Show when={label()}>
      {(text) => (
        <span class="ura-update-button relative inline-flex shrink-0">
          <ChromeIconButton
            variant="toolbar"
            ariaLabel={text()}
            title={text()}
            onClick={() => props.onOpen()}
            icon={() => (
              <Download
                class="stroke-icon ura-shell-toolbar-icon shrink-0 text-accent-fg"
                aria-hidden="true"
              />
            )}
          />
          <span
            class="ura-update-button-dot rounded-pill bg-accent-solid pointer-events-none"
            aria-hidden="true"
          />
        </span>
      )}
    </Show>
  );
}
