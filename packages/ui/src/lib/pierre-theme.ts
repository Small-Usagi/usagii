import { registerCustomTheme } from '@pierre/diffs';
import type { SyntaxThemeSpec } from './syntax-theme';

const registeredPierreThemes = new Set<string>();

/**
 * Registers a custom VS Code TextMate theme with `@pierre/diffs` once per unique
 * `shikiThemeName` so both the Shiki worker and `<PierreFileView />` resolve identical colors.
 *
 * Kept apart from `syntax-theme.ts`, which every page loads: this one brings the whole highlighter.
 * Whoever hands a theme to `@pierre/diffs` registers it here first.
 */
export function ensurePierreThemeRegistered(spec: SyntaxThemeSpec): void {
  const reg = spec.registration;
  if (!reg) return;
  if (registeredPierreThemes.has(spec.shikiThemeName)) return;
  registeredPierreThemes.add(spec.shikiThemeName);
  registerCustomTheme(
    spec.shikiThemeName,
    async () => ({
      name: reg.name,
      type: reg.type,
      colors: { ...reg.colors },
      tokenColors: reg.tokenColors.map((rule) => ({
        ...(rule.name !== undefined ? { name: rule.name } : {}),
        ...(rule.scope !== undefined
          ? { scope: typeof rule.scope === 'string' ? rule.scope : [...rule.scope] }
          : {}),
        settings: {
          ...(rule.settings.foreground !== undefined
            ? { foreground: rule.settings.foreground }
            : {}),
          ...(rule.settings.background !== undefined
            ? { background: rule.settings.background }
            : {}),
          ...(rule.settings.fontStyle !== undefined ? { fontStyle: rule.settings.fontStyle } : {}),
        },
      })),
    }),
    'textmate',
  );
}
