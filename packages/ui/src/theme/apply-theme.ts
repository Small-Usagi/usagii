import {
  type AppearanceSettings,
  type AppearanceState,
  COLOR_TOKEN_VARS,
  type ColorTokenVar,
  compositeOver,
  DEFAULT_APPEARANCE_SETTINGS,
  formatHexColor,
  parseCssColor,
  resolveOpaqueCanvas,
  type ThemeColorMap,
} from '@usagii/shared';
import { setActiveSyntaxThemeFromResolved } from '../lib/syntax-theme';
import { applyCodeTheme } from './code-theme';
import {
  type MediaPreferences,
  type MediaQueryPort,
  type ResolvedAppearance,
  resolveEffectiveAppearance,
  subscribeMediaPreferences,
} from './media-queries';

/** Handle for updating appearance state on a live root and tearing down media listeners. */
export interface ThemeController {
  update(state: AppearanceState): void;
  dispose(): void;
}

/** Singleton holder for the shell's active theme controller so later updates reuse one subscription. */
export const appThemeController: { current: ThemeController | null } = {
  current: null,
};

const FROSTED_SURFACE_VAR: ColorTokenVar = '--ura-surface-frosted-bg';
const ELEVATED_BG_VAR: ColorTokenVar = '--ura-bg-elevated';

function resolveOpaqueFrostedBg(tokens: ThemeColorMap): string | null {
  const elevated = parseCssColor(tokens[ELEVATED_BG_VAR]);
  if (elevated !== null) {
    return formatHexColor({ r: elevated.r, g: elevated.g, b: elevated.b, a: 1 });
  }
  const frosted = parseCssColor(tokens[FROSTED_SURFACE_VAR]);
  if (frosted !== null) {
    return formatHexColor({ r: frosted.r, g: frosted.g, b: frosted.b, a: 1 });
  }
  return null;
}

const CANVAS_BG_VAR: ColorTokenVar = '--ura-bg-canvas';

/** Safety backgrounds (`--ura-safety-*-bg`) may be imported translucent; opaque mode flattens them. */
function isSafetyBackground(tokenVar: ColorTokenVar): boolean {
  return tokenVar.startsWith('--ura-safety-') && tokenVar.endsWith('-bg');
}

/**
 * Flattens a translucent safety background onto the theme's canvas, so opaque mode renders the same colour its
 * contrast was checked against over the canvas, without letting the stylesheet's built-in colour replace it.
 */
function resolveOpaqueOverCanvas(tokens: ThemeColorMap, raw: string): string | null {
  const color = parseCssColor(raw);
  if (color === null) return null;
  if (color.a >= 1) return raw;
  const canvas = parseCssColor(tokens[CANVAS_BG_VAR]);
  if (canvas === null) return null;
  return formatHexColor(compositeOver(color, resolveOpaqueCanvas(canvas)));
}

function collectInlineColorVars(resolved: ResolvedAppearance): Map<ColorTokenVar, string> {
  const nextVars = new Map<ColorTokenVar, string>();
  const { activeTheme } = resolved;
  if (activeTheme === null) {
    return nextVars;
  }

  // Opaque mode and HC must never leave frosted surfaces translucent or pointing at an alpha elevated var.
  const opaqueFrosted = resolved.reducedTransparency || resolved.mode === 'hc';
  for (const tokenVar of COLOR_TOKEN_VARS) {
    if (tokenVar === FROSTED_SURFACE_VAR && opaqueFrosted) {
      const opaqueBg = resolveOpaqueFrostedBg(activeTheme.tokens);
      if (opaqueBg !== null) {
        nextVars.set(tokenVar, opaqueBg);
      }
      continue;
    }

    const rawValue = activeTheme.tokens[tokenVar];
    if (opaqueFrosted && isSafetyBackground(tokenVar) && typeof rawValue === 'string') {
      const opaque = resolveOpaqueOverCanvas(activeTheme.tokens, rawValue);
      if (opaque !== null) nextVars.set(tokenVar, opaque);
      continue;
    }
    if (typeof rawValue === 'string' && parseCssColor(rawValue) !== null) {
      nextVars.set(tokenVar, rawValue);
    }
  }

  return nextVars;
}

type BundledFont = Exclude<AppearanceSettings['interfaceFont'], `device:${string}`>;

const INTERFACE_FONT_FAMILIES: Record<BundledFont, string | null> = {
  // Allo is the tokens.css default (and leads the CJK stacks), so it needs no override.
  allo: null,
  inter: '"Inter", "Segoe UI Variable", system-ui, sans-serif',
  system: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  segoe: '"Segoe UI Variable", "Segoe UI", system-ui, sans-serif',
};

/** The font stack of an interface font; `null` for the default one. */
export function interfaceFontFamily(font: AppearanceSettings['interfaceFont']): string | null {
  // The schema keeps quotes, backslashes and control characters out of device font names.
  if (font.startsWith('device:')) return `"${font.slice(7)}", system-ui, sans-serif`;
  return INTERFACE_FONT_FAMILIES[font as BundledFont];
}

const CODE_FONT_FAMILIES: Record<AppearanceSettings['codeFont'], string | null> = {
  'jetbrains-mono': null,
  'cascadia-code': '"Cascadia Code", "JetBrains Mono", "Consolas", monospace',
  consolas: '"Consolas", "Cascadia Code", "JetBrains Mono", monospace',
};

const LABEL_WEIGHT_VALUES: Record<AppearanceSettings['interfaceFontWeight'], string> = {
  light: '300',
  regular: '400',
  balanced: '500',
  strong: '600',
};

const CHAT_WIDTH_VALUES: Record<AppearanceSettings['chatWidth'], string | null> = {
  default: null,
  wider: '960px',
  full: '100%',
};

function setOrClearVar(root: HTMLElement, name: string, value: string | null): void {
  if (value === null) {
    root.style.removeProperty(name);
  } else {
    root.style.setProperty(name, value);
  }
}

function applyAppearancePreferences(root: HTMLElement, settings: AppearanceSettings): void {
  root.setAttribute('data-font-weight', settings.interfaceFontWeight);
  root.setAttribute('data-button-ripple', String(settings.buttonRipple));

  setOrClearVar(root, '--ura-font-ui', interfaceFontFamily(settings.interfaceFont));
  setOrClearVar(root, '--ura-font-code', CODE_FONT_FAMILIES[settings.codeFont]);
  // Custom (Allo) style, only while Allo is the interface font (theme.css body reads both).
  const allo = settings.interfaceFont === 'allo';
  setOrClearVar(
    root,
    '--ura-font-ui-roundness',
    allo && settings.alloRoundness !== DEFAULT_APPEARANCE_SETTINGS.alloRoundness
      ? String(settings.alloRoundness)
      : null,
  );
  setOrClearVar(
    root,
    '--ura-font-ui-alternates',
    allo && settings.alloStylisticSets.length > 0
      ? `styleset(${[...settings.alloStylisticSets].sort().join(', ')})`
      : null,
  );

  if (settings.interfaceFontSize === DEFAULT_APPEARANCE_SETTINGS.interfaceFontSize) {
    root.style.removeProperty('--ura-ui-font-scale');
    root.style.removeProperty('--ura-type-body');
    root.style.removeProperty('--ura-type-caption');
  } else {
    const scale = settings.interfaceFontSize / 100;
    root.style.setProperty('--ura-ui-font-scale', String(scale));
    root.style.setProperty('--ura-type-body', `${(14 * scale).toFixed(2)}px`);
    root.style.setProperty('--ura-type-caption', `${(12 * scale).toFixed(2)}px`);
  }

  setOrClearVar(
    root,
    '--ura-chat-body-size',
    settings.chatFontSize === DEFAULT_APPEARANCE_SETTINGS.chatFontSize
      ? null
      : `${((13.5 * settings.chatFontSize) / 100).toFixed(2)}px`,
  );

  setOrClearVar(root, '--ura-label-weight', LABEL_WEIGHT_VALUES[settings.interfaceFontWeight]);
  setOrClearVar(
    root,
    '--ura-text-weight',
    settings.interfaceFontWeight === 'light' ? LABEL_WEIGHT_VALUES.light : null,
  );

  setOrClearVar(
    root,
    '--ura-terminal-font-size',
    settings.terminalFontSize === DEFAULT_APPEARANCE_SETTINGS.terminalFontSize
      ? null
      : `${settings.terminalFontSize}px`,
  );

  setOrClearVar(
    root,
    '--ura-editor-font-size',
    settings.editorFontSize === DEFAULT_APPEARANCE_SETTINGS.editorFontSize
      ? null
      : `${settings.editorFontSize}px`,
  );

  if (settings.spacingDensity === DEFAULT_APPEARANCE_SETTINGS.spacingDensity) {
    root.removeAttribute('data-density');
    root.style.removeProperty('--ura-density-scale');
  } else {
    root.setAttribute('data-density', String(settings.spacingDensity));
    root.style.setProperty('--ura-density-scale', String(settings.spacingDensity / 100));
  }

  setOrClearVar(root, '--ura-chat-column-width', CHAT_WIDTH_VALUES[settings.chatWidth]);
}

const MORE_CONTRAST_VARS: readonly ColorTokenVar[] = [
  '--ura-border-subtle',
  '--ura-fg-muted',
  '--ura-fg-secondary',
];

function applyResolvedAppearance(
  root: HTMLElement,
  resolved: ResolvedAppearance,
  settings: AppearanceSettings,
  ownedVars: Set<ColorTokenVar>,
): void {
  root.setAttribute('data-mode', resolved.mode);
  root.setAttribute('data-reduced-motion', String(resolved.reducedMotion));
  root.setAttribute('data-reduced-transparency', String(resolved.reducedTransparency));
  root.setAttribute('data-forced-colors', String(resolved.forcedColors));
  applyAppearancePreferences(root, settings);

  const nextVars = collectInlineColorVars(resolved);
  const moreContrast = settings.increasedContrast && resolved.mode !== 'hc';
  root.setAttribute('data-increased-contrast', String(moreContrast));
  // The stylesheet mixes these from the theme's own colours; an inline value would win over it.
  if (moreContrast) for (const tokenVar of MORE_CONTRAST_VARS) nextVars.delete(tokenVar);
  for (const ownedVar of ownedVars) {
    if (!nextVars.has(ownedVar)) {
      root.style.removeProperty(ownedVar);
      ownedVars.delete(ownedVar);
    }
  }

  for (const [tokenVar, value] of nextVars) {
    root.style.setProperty(tokenVar, value);
    ownedVars.add(tokenVar);
  }
  applyCodeTheme(root, resolved.code);
  setActiveSyntaxThemeFromResolved(resolved.code ?? resolved);
}

/**
 * Starts a synchronous theme controller on `root`, applying `initialState` immediately and
 * keeping dataset attributes and allowlisted inline color tokens in sync with OS media queries.
 * `onApplied` runs synchronously after each root write with the same resolution that was applied.
 */
export function startThemeController(
  root: HTMLElement,
  initialState: AppearanceState,
  port: MediaQueryPort = window,
  onApplied?: (resolved: ResolvedAppearance) => void,
): ThemeController {
  let currentState = initialState;
  let disposed = false;
  const ownedVars = new Set<ColorTokenVar>();

  const applyWithMedia = (media: MediaPreferences): void => {
    const resolved = resolveEffectiveAppearance(currentState, media);
    applyResolvedAppearance(root, resolved, currentState.settings, ownedVars);
    onApplied?.(resolved);
  };

  const subscription = subscribeMediaPreferences(applyWithMedia, port);
  applyWithMedia(subscription.getPreferences());

  return {
    update(nextState: AppearanceState): void {
      if (disposed) {
        return;
      }
      currentState = nextState;
      applyWithMedia(subscription.getPreferences());
    },
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      subscription.dispose();
    },
  };
}
