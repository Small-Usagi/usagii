/** Computed `--ura-*` theme snapshot passed to a Tier 1 isolated-world menu at open time. */
export interface ComputedBrowserMenuTheme {
  readonly bg: string;
  readonly border: string;
  readonly fgPrimary: string;
  readonly fgMuted: string;
  readonly elementFillHover: string;
  readonly elementFillSelected: string;
  readonly accentSolid: string;
  readonly accentSubtle: string;
  readonly focusRing: string;
  readonly fontFamily: string;
  readonly codeFontFamily: string;
  readonly colorScheme: 'light' | 'dark';
  readonly reducedMotion: boolean;
}

function readVar(cs: CSSStyleDeclaration | null, name: string, fallback: string): string {
  const value = cs?.getPropertyValue(name)?.trim();
  return value && !/[;{}\\\r\n]/.test(value) ? value : fallback;
}

/**
 * Reads the active computed `--ura-*` design tokens from `document.documentElement` to theme
 * a Tier 1 isolated-world Closed Shadow DOM menu at open time.
 */
export function readComputedBrowserMenuTheme(): ComputedBrowserMenuTheme {
  const root = typeof document !== 'undefined' ? document.documentElement : null;
  const cs = root && typeof getComputedStyle === 'function' ? getComputedStyle(root) : null;
  const modeAttr = root?.getAttribute('data-mode');
  const colorSchemeRaw = readVar(cs, '--ura-color-scheme', modeAttr === 'dark' ? 'dark' : 'light');
  const colorScheme: 'light' | 'dark' = colorSchemeRaw === 'dark' ? 'dark' : 'light';
  const reducedMotion =
    root?.getAttribute('data-reduced-motion') === 'true' ||
    root?.getAttribute('data-instant-motion') === 'true' ||
    (typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  return {
    bg: readVar(cs, '--ura-glass-floating-bg', 'rgba(28, 27, 30, 0.78)'),
    border: readVar(cs, '--ura-border-subtle', 'rgba(255, 255, 255, 0.12)'),
    fgPrimary: readVar(cs, '--ura-fg-primary', 'CanvasText'),
    fgMuted: readVar(cs, '--ura-fg-muted', 'GrayText'),
    elementFillHover: readVar(cs, '--ura-element-fill-hover', 'rgba(128, 128, 128, 0.14)'),
    elementFillSelected: readVar(cs, '--ura-element-fill-selected', 'rgba(128, 128, 128, 0.22)'),
    accentSolid: readVar(cs, '--ura-accent-solid', 'Highlight'),
    accentSubtle: readVar(cs, '--ura-accent-subtle', 'rgba(229, 163, 26, 0.16)'),
    focusRing: readVar(cs, '--ura-safety-focus-ring', 'Highlight'),
    fontFamily: readVar(cs, '--ura-font-ui', 'system-ui, sans-serif'),
    codeFontFamily: readVar(cs, '--ura-font-code', 'monospace'),
    colorScheme,
    reducedMotion,
  };
}
