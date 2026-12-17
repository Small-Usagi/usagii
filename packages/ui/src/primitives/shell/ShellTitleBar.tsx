import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import { cn } from '../../lib/cn';
import { isMacPlatform } from '../../lib/platform';

/** Which window chrome the title bar lays out around. */
export type ShellTitleBarPlatform = 'mac' | 'default';

/** Props for {@link ShellTitleBar}. */
export interface ShellTitleBarProps {
  /** Product lockup (`<AppLogo />`). Left on Windows/Linux; on macOS it takes the right edge. */
  readonly brand: JSX.Element;
  /** Controls pinned at the start, after the brand (or after the traffic lights on macOS), e.g. the sidebar toggle. */
  readonly leading?: JSX.Element;
  /** App controls at the end (inspector, terminal, ...). */
  readonly trailing?: JSX.Element;
  /** Frameless minimize / maximize / close (`<WindowControls />`). Not drawn on macOS, which uses native traffic lights. */
  readonly windowControls?: JSX.Element;
  /** Defaults to the running platform. */
  readonly platform?: ShellTitleBarPlatform;
}

/**
 * @primitive ShellTitleBar
 * @invariants
 * - The recessed shell's `--ura-control-height` title bar (`[data-shell-topbar="true"]`, `bg-bg-surface`), a Tauri
 *   drag region everywhere except its controls: the bar, the brand and the flexible spacer all carry
 *   `data-tauri-drag-region` (the brand's SVG ignores pointers so presses reach its draggable wrapper).
 * - Windows/Linux (`default`): `[brand][leading] ··· [trailing] | [windowControls]`.
 * - macOS (`mac`): `[traffic-light inset][leading] ··· [trailing] | [brand]`. The inset
 *   (`.ura-titlebar-traffic-inset`) keeps the native close/minimize/zoom buttons clear and stays draggable;
 *   `windowControls` is not rendered.
 * - Fixed positions: nothing here moves with the left drawer, so the sidebar toggle never glides or overlaps tabs.
 * - Zero imports from `features/*`, `adapters/*`, or domain schemas.
 * @consumers `<WorkspaceShell />` `topBar` slot (`AppShell.tsx`)
 */
export function ShellTitleBar(props: ShellTitleBarProps): JSX.Element {
  const mac = (): boolean => (props.platform ?? (isMacPlatform() ? 'mac' : 'default')) === 'mac';
  const brand = (): JSX.Element => (
    <div data-tauri-drag-region data-shell-brand="true" class="ura-titlebar-brand">
      {props.brand}
    </div>
  );
  return (
    <header
      data-tauri-drag-region
      data-shell-topbar="true"
      data-platform={mac() ? 'mac' : 'default'}
      class={cn(
        'h-control-height pr-2 flex items-center gap-2 shrink-0 bg-bg-surface',
        mac() ? 'pl-0' : 'pl-2',
      )}
    >
      <Show when={mac()} fallback={brand()}>
        <div data-tauri-drag-region aria-hidden="true" class="ura-titlebar-traffic-inset" />
      </Show>
      <Show when={props.leading}>{(slot) => slot()}</Show>
      <div data-tauri-drag-region class="flex-1 min-w-0 self-stretch" />
      <div class="flex items-center gap-1 shrink-0">
        {props.trailing}
        <Show when={mac() || props.windowControls}>
          <div aria-hidden="true" class="w-0 h-4 mx-1 shrink-0 ura-divider-l" />
        </Show>
        <Show when={mac()} fallback={props.windowControls}>
          {brand()}
        </Show>
      </div>
    </header>
  );
}
