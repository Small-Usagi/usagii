import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import { ChromeIconButton } from '../controls/ChromeIconButton';

/** Structural item contract rendered by {@link ActivityRailItem}. */
export interface ActivityRailItemEntry {
  readonly id: string;
  readonly label: string;
  readonly tooltip?: string;
  readonly shortcut?: string;
  readonly pressed: () => boolean;
  readonly icon: () => JSX.Element;
  readonly onClick: () => void;
  readonly onPreload?: () => void;
  /** A count shown on the button and read out after its name; `0` shows none. */
  readonly badge?: () => number;
}

/** Props for the internal {@link ActivityRailItem} button. */
export interface ActivityRailItemProps {
  readonly item: ActivityRailItemEntry;
}

/**
 * @primitive ActivityRailItem
 * @invariants
 * - Internal rail adapter for {@link ChromeIconButton}; preserves `data-rail-item`, accessible label, pressed state and shortcut metadata with no wrapper DOM.
 * - Owns no registry, drawer or feature state; the parent supplies a structural item and handles selection.
 * @consumers `<ActivityRail />`
 */
export function ActivityRailItem(props: ActivityRailItemProps): JSX.Element {
  const count = (): number => props.item.badge?.() ?? 0;
  return (
    <ChromeIconButton
      variant="rail"
      ariaLabel={count() > 0 ? `${props.item.label} (${count()})` : props.item.label}
      icon={() => (
        <>
          {props.item.icon()}
          <Show when={count() > 0}>
            <span class="ura-rail-badge">{count()}</span>
          </Show>
        </>
      )}
      pressed={props.item.pressed()}
      title={props.item.tooltip}
      railItemId={props.item.id}
      shortcut={props.item.shortcut}
      onClick={props.item.onClick}
      onPointerEnter={() => props.item.onPreload?.()}
    />
  );
}
