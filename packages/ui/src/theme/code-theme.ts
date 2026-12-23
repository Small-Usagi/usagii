import {
  BUILTIN_THEMES,
  builtinThemeForSlot,
  COLOR_TOKEN_VARS,
  parseCssColor,
} from '@usagii/shared';
import type { CodeAppearance } from './media-queries';

/** Everything that shows code. `.ura-code-scope` is for reading the colours without such an element on screen. */
const CODE_SURFACES = [
  '.ura-code-scope',
  '.ura-code-block',
  '.ura-pierre-file-view',
  '.ura-explorer-code',
  '.ura-git-code-well',
  '.ura-terminal-screen',
] as const;

let sheet: CSSStyleSheet | undefined;

/**
 * @primitive applyCodeTheme
 * @invariants
 * - Gives every code surface the colour tokens of the code theme; the rest of the page keeps the app theme. Without
 *   a code theme the rule is empty and code looks like the app.
 * - One constructed stylesheet for the document, so it needs no inline style on the surfaces and passes the CSP.
 * - `data-code-theme` on the root changes with every theme, because the terminal watches root attributes;
 *   `data-code-polarity` picks the terminal's ANSI colours in tokens.css.
 * - Colours come from validated snapshots or built-ins, and are checked again here.
 * @consumers `apply-theme.ts`, `features/terminal/xtermTheme.ts` (reads `.ura-code-scope`)
 */
export function applyCodeTheme(root: HTMLElement, code: CodeAppearance | undefined): void {
  if (!code) {
    root.removeAttribute('data-code-theme');
    root.removeAttribute('data-code-polarity');
    sheet?.replaceSync('');
    return;
  }
  const tokens =
    code.activeTheme?.tokens ?? BUILTIN_THEMES[builtinThemeForSlot(code.underlyingPolarity)];
  const colors = COLOR_TOKEN_VARS.filter((name) => parseCssColor(tokens[name]) !== null)
    .map((name) => `${name}:${tokens[name]};`)
    .join('');
  if (typeof CSSStyleSheet === 'function' && 'adoptedStyleSheets' in document) {
    if (!sheet) {
      sheet = new CSSStyleSheet();
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    }
    sheet.replaceSync(
      `:root[data-code-theme] :is(${CODE_SURFACES.join(',')}){${colors}background-color:var(--ura-bg-surface);color:var(--ura-fg-primary);}`,
    );
  }
  root.setAttribute('data-code-polarity', code.underlyingPolarity);
  root.setAttribute(
    'data-code-theme',
    code.activeTheme
      ? `${code.activeTheme.themeId}-${code.activeTheme.digest.slice(0, 12)}`
      : builtinThemeForSlot(code.underlyingPolarity),
  );
}
