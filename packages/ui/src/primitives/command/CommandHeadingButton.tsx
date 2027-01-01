import type { JSX } from '@solidjs/web';

export interface CommandHeadingButtonProps {
  readonly onPress: () => void;
  readonly children: JSX.Element;
}

/**
 * @primitive CommandHeadingButton
 * @invariants
 * - A `<CommandGroup heading />` that can be clicked, as a shortcut for something that can also be typed: headings are
 *   hidden from screen readers, and Tab never stops here.
 * - The focus stays where it was, so an outside input that drives the list goes on typing.
 * @consumers `<ComposerTriggerPopover />`
 */
export function CommandHeadingButton(props: CommandHeadingButtonProps): JSX.Element {
  return (
    <button
      type="button"
      tabindex={-1}
      class="ura-command-heading-button"
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => props.onPress()}
    >
      {props.children}
    </button>
  );
}
