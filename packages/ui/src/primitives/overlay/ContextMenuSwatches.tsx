import type { JSX } from '@solidjs/web';
import { createMemo, For } from 'solid-js';
import { ContextMenuGroup } from './ContextMenu';
import { swatchesOf } from './context-menu-swatches';

/** Props for {@link ContextMenuSwatches}. */
export interface ContextMenuSwatchesProps {
  /** A small heading over the swatches, which also names them for screen readers. */
  readonly heading: string;
  /** `id` is a `data-role-color` of the theme; `label` is its name, shown as a tooltip. */
  readonly options: readonly { readonly id: string; readonly label: string }[];
  readonly value: string | null | undefined;
  readonly onSelect: (id: string) => void;
}

/**
 * @primitive ContextMenuSwatches
 * @invariants
 * - One line of round color choices under a heading: a `menuitemradio` each, named by its color.
 * - One stop for ArrowUp/ArrowDown and Tab (the chosen swatch, else the first); ArrowLeft/ArrowRight move inside it.
 * - Selecting does not close the menu, so a color can be tried out on what the menu belongs to.
 * @consumers `<ProjectThreadGroup />` (the project's color)
 */
export function ContextMenuSwatches(props: ContextMenuSwatchesProps): JSX.Element {
  const stopId = createMemo(
    () => props.options.find((option) => option.id === props.value)?.id ?? props.options[0]?.id,
  );
  const move = (ev: KeyboardEvent): void => {
    if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
    const at = ev.target;
    const line = at instanceof HTMLElement ? swatchesOf(at) : null;
    if (!line) return;
    ev.preventDefault();
    ev.stopPropagation();
    const all = Array.from(line.querySelectorAll('button'));
    const next = all.indexOf(at as HTMLButtonElement) + (ev.key === 'ArrowRight' ? 1 : -1);
    all[(next + all.length) % all.length]?.focus();
  };
  return (
    <ContextMenuGroup heading={props.heading}>
      <div class="ura-context-menu-swatches">
        <For each={props.options}>
          {(option) => (
            <button
              type="button"
              role="menuitemradio"
              aria-checked={props.value === option.id ? 'true' : 'false'}
              aria-label={option.label}
              title={option.label}
              tabindex={stopId() === option.id ? 0 : -1}
              data-role-color={option.id}
              class="ura-context-menu-swatch ura-role-tint ura-role-ink"
              onKeyDown={move}
              onClick={(ev) => {
                ev.stopPropagation();
                props.onSelect(option.id);
              }}
            />
          )}
        </For>
      </div>
    </ContextMenuGroup>
  );
}
