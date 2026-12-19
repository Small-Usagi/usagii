import { type Accessor, createSignal, onCleanup } from 'solid-js';

/**
 * Single source for the width at which the Inspector leaves its docked column and
 * is served by the titlebar popover instead. Both the docked aside and the titlebar
 * button read it through {@link useInspectorNarrow}, so they cannot drift apart.
 */
export const INSPECTOR_NARROW_QUERY = '(max-width: 1023px)';

export function useInspectorNarrow(): Accessor<boolean> {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => false;
  }
  const mql = window.matchMedia(INSPECTOR_NARROW_QUERY);
  const isCollapsedOrHidden = (): boolean =>
    window.innerWidth <= 0 ||
    (typeof document !== 'undefined' && document.visibilityState === 'hidden');
  // Seeded, not written: this hook runs in a component body, where Solid 2.0 forbids owned writes.
  const [narrow, setNarrow] = createSignal(isCollapsedOrHidden() ? false : Boolean(mql.matches));
  const onChange = (event: MediaQueryListEvent): void => {
    if (isCollapsedOrHidden()) return;
    setNarrow(Boolean(event.matches));
  };
  const onVisibilityChange = (): void => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      if (window.innerWidth <= 0) return;
      setNarrow(Boolean(mql.matches));
    }
  };
  mql.addEventListener('change', onChange);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
  onCleanup(() => {
    mql.removeEventListener('change', onChange);
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
  });
  return narrow;
}
