import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import { GlassPopover, type GlassPopoverProps } from '../overlay/GlassPopover';
import { CommandEmpty, CommandInput, CommandList, CommandRoot } from './Command';

/** Props for {@link CommandPopover}. */
export interface CommandPopoverProps
  extends Pick<GlassPopoverProps, 'open' | 'onClose' | 'anchorEl' | 'align' | 'placement'> {
  /** Names the popover and its list. */
  readonly label: string;
  readonly searchLabel?: string;
  readonly placeholder?: string;
  /** Shown when nothing matches the search. */
  readonly emptyText: string;
  /** Stays below the list while it scrolls, e.g. a "New ..." action. */
  readonly footer?: JSX.Element;
  /** `<CommandGroup />`s and `<CommandItem />`s. */
  readonly children: JSX.Element;
}

/**
 * @primitive CommandPopover
 * @invariants
 * - A searchable list in a `<GlassPopover />`: the search field stays on top, `footer` at the bottom, and only the
 *   list between them scrolls.
 * - Opens with the search focused and empty; arrows, Home, End and Enter come from `<CommandRoot />`.
 * - Zero `features/*`, `adapters/*` or domain-schema imports.
 * @consumers `GitBranchPicker`; intended for project and session pickers
 */
export function CommandPopover(props: CommandPopoverProps): JSX.Element {
  return (
    <GlassPopover
      open={props.open}
      onClose={props.onClose}
      anchorEl={props.anchorEl}
      align={props.align}
      placement={props.placement}
      role="dialog"
      ariaLabel={props.label}
      class="ura-command-popover"
    >
      <CommandRoot label={props.label} onEscape={() => props.onClose()}>
        <CommandInput autoFocus ariaLabel={props.searchLabel} placeholder={props.placeholder} />
        <CommandList>
          {props.children}
          <CommandEmpty>{props.emptyText}</CommandEmpty>
        </CommandList>
        <Show when={props.footer}>
          <div class="ura-command-popover-footer">{props.footer}</div>
        </Show>
      </CommandRoot>
    </GlassPopover>
  );
}
