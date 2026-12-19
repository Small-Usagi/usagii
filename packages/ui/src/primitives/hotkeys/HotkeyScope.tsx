import type { JSX } from '@solidjs/web';
import { HotkeysProvider, type HotkeysProviderProps } from '@tanstack/solid-hotkeys';

/** Props for {@link HotkeyScope}. */
export interface HotkeyScopeProps {
  /** Scope name active while mounted and enabled (e.g. `'modal:settings'`, `'browser'`, `'composer'`). */
  readonly scope: string;
  /**
   * When `true` or `{ allow: [...] }`, suspends all other scopes (including `'global'`)
   * except nested scopes and explicitly allowed scopes.
   */
  readonly exclusive?: HotkeysProviderProps['exclusive'];
  /** Toggle scope activation without unmounting. Defaults to `true`. */
  readonly enabled?: boolean;
  readonly children?: JSX.Element;
}

/**
 * @primitive HotkeyScope
 * @invariants
 * - Thin Solid 2.0 wrapper over a nested `@tanstack/solid-hotkeys` `<HotkeysProvider />` that activates
 *   a named scope (and optional exclusivity) while mounted and enabled.
 * - Zero imports from `features/*`, `adapters/*`, or domain schemas.
 * - Inherits `appHotkeys`, `customHotkeys`, and `defaultOptions` from the nearest ancestor `<HotkeysProvider />`.
 * @consumers `<ModalHost />`, `<AppShell />` (`browser`, `composer` scopes), `<DetachedPaneShell />` (`detached` scope)
 */
export function HotkeyScope(props: HotkeyScopeProps): JSX.Element {
  return (
    <HotkeysProvider scope={props.scope} exclusive={props.exclusive} enabled={props.enabled}>
      {props.children}
    </HotkeysProvider>
  );
}
