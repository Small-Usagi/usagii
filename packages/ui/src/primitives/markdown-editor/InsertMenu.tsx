import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, For } from 'solid-js';
import { Plus } from '../icon';
import { ContextMenu, ContextMenuItem } from '../overlay/ContextMenu';
import { usePrimitiveTranslate } from '../shared';

/** A word in the text that is replaced when it is used, such as `{{arguments}}`. */
export interface MarkdownVariable {
  readonly token: string;
  /** An older spelling that still works: the preview shows it the same way. */
  readonly older?: string;
  /** What stands there in the preview, and its name in the Insert menu. */
  readonly label: string;
  /** Tooltip of its toolbar button; what it stands for in the Insert menu. */
  readonly hint: string;
}

/** Props for {@link InsertMenu}. */
export interface InsertMenuProps {
  readonly variables: readonly MarkdownVariable[];
  readonly disabled?: boolean;
  readonly onInsert: (token: string) => void;
}

/**
 * @primitive InsertMenu
 * @invariants
 * - One "Insert" pill that opens a `<ContextMenu />` with a row per variable: its name and what it stands for.
 * - Opening it leaves the caret in the text; `onInsert` puts the token there and takes focus back.
 * - Zero `features/*`, `adapters/*` or domain-schema imports.
 * @consumers `<MarkdownEditor look="quiet" />`, `AutomationPrompt` (`features/automations`, commands)
 */
export function InsertMenu(props: InsertMenuProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [open, setOpen] = createSignal(false);
  let trigger: HTMLButtonElement | undefined;
  createEffect(
    () => props.disabled,
    (disabled) => {
      if (disabled) setOpen(false);
    },
  );
  const isOpen = (): boolean => open() && !props.disabled;
  return (
    <>
      <button
        type="button"
        ref={(el) => {
          trigger = el;
        }}
        class="ura-md-insert"
        aria-haspopup="menu"
        aria-expanded={isOpen() ? 'true' : 'false'}
        disabled={props.disabled}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => setOpen((value) => !value)}
      >
        <Plus class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />
        {t('mdEditor.insert')}
      </button>
      <ContextMenu
        open={isOpen()}
        onClose={() => setOpen(false)}
        ariaLabel={t('mdEditor.insert')}
        placement="up"
        align="start"
        anchorEl={() => trigger}
      >
        <For each={props.variables}>
          {(variable) => (
            <ContextMenuItem
              hint={variable.hint}
              onSelect={() => {
                setOpen(false);
                props.onInsert(variable.token);
              }}
            >
              {variable.label}
            </ContextMenuItem>
          )}
        </For>
      </ContextMenu>
    </>
  );
}
