import type { JSX } from '@solidjs/web';
import { focusField } from '../../../lib/focus-field';
import { isIMECompositionEvent } from '../../../lib/ime';

export interface SidebarRenameInputProps {
  readonly label: string;
  readonly value: string;
  readonly onInput: (value: string) => void;
  readonly onCommit: () => void;
  readonly onCancel: () => void;
}

/**
 * The name of a session, folder or group while it is renamed. It has the name's own type and place, with the
 * field drawn around it, so nothing in the row moves.
 */
export function SidebarRenameInput(props: SidebarRenameInputProps): JSX.Element {
  return (
    <input
      type="text"
      value={props.value}
      aria-label={props.label}
      ref={focusField}
      onClick={(ev) => ev.stopPropagation()}
      onInput={(ev) => props.onInput(ev.currentTarget.value)}
      onBlur={() => props.onCommit()}
      onKeyDown={(ev) => {
        ev.stopPropagation();
        // Enter or Escape that confirms or cancels an IME candidate is not a rename action.
        if (isIMECompositionEvent(ev)) return;
        if (ev.key === 'Enter') {
          ev.preventDefault();
          props.onCommit();
        } else if (ev.key === 'Escape') {
          ev.preventDefault();
          props.onCancel();
        }
      }}
      class="ura-sidebar-rename"
    />
  );
}
