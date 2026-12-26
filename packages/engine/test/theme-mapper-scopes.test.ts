import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  BUILTIN_THEMES,
  type BuiltinThemeId,
  builtinThemeForSlot,
  type ColorTokenVar,
  LOCKED_SAFETY_TOKENS,
  parseCssColor,
  type ThemeSlotKind,
  wcagContrastRatio,
} from '@usagii/shared';
import {
  mapVsCodeColorsToTokens,
  uiThemeToSlotKind,
  VSCODE_COLOR_MAPPING,
} from '../src/theme/color-mapper';
import type { RawTokenColorRule, VsCodeUiTheme } from '../src/theme/parser';
import { createScopeResolver } from '../src/theme/scope-resolver';

const SPECIFICITY_FIXTURE_PATH = resolve(import.meta.dir, 'fixtures', 'themes', 'specificity.json');

interface SpecificityFixture {
  readonly name: string;
  readonly type: string;
  readonly colors: Readonly<Record<string, string>>;
  readonly tokenColors: readonly RawTokenColorRule[];
}

function loadSpecificityFixture(): SpecificityFixture {
  const raw = readFileSync(SPECIFICITY_FIXTURE_PATH, 'utf8');
  return JSON.parse(raw) as SpecificityFixture;
}

describe('VS Code colors mapper (R6, R12, R16)', () => {
  test('uiThemeToSlotKind maps all four VS Code uiTheme values', () => {
    const cases: readonly (readonly [VsCodeUiTheme, ThemeSlotKind, BuiltinThemeId])[] = [
      ['vs', 'light', 'usagii-warm-light'],
      ['vs-dark', 'dark', 'usagii-dark'],
      ['hc-black', 'hc-dark', 'high-contrast'],
      ['hc-light', 'hc-light', 'high-contrast'],
    ];

    for (const [uiTheme, expectedSlot, expectedBuiltin] of cases) {
      expect(uiThemeToSlotKind(uiTheme)).toBe(expectedSlot);
      expect(builtinThemeForSlot(uiThemeToSlotKind(uiTheme))).toBe(expectedBuiltin);
    }
  });

  test('VSCODE_COLOR_MAPPING never targets any token in LOCKED_SAFETY_TOKENS (R6)', () => {
    expect(VSCODE_COLOR_MAPPING.length).toBeGreaterThan(0);
    for (const entry of VSCODE_COLOR_MAPPING) {
      expect(LOCKED_SAFETY_TOKENS.has(entry.targetVar)).toBe(false);
    }
  });

  test('maps VS Code keys in priority order and normalizes hex values', () => {
    const result = mapVsCodeColorsToTokens('vs-dark', {
      'editor.background': '#1e1e1e',
      'sideBar.background': '#252526',
      'panel.background': '#303030',
      'editorWidget.background': '#2d2d30',
      'notifications.background': '#222222',
      'editor.foreground': '#d4d4d4',
      'button.background': '#0e639c',
      'button.foreground': '#fff',
    });

    expect(result.slotKind).toBe('dark');
    expect(result.fallbackBuiltinId).toBe('usagii-dark');
    expect(result.rejectedColorKeys).toEqual([]);
    expect(result.tokens['--ura-bg-canvas']).toBe('#1E1E1E');
    // sideBar.background has higher priority than panel.background
    expect(result.tokens['--ura-bg-surface']).toBe('#252526');
    expect(result.tokens['--ura-bg-elevated']).toBe('#2D2D30');
    // Non-HC frosted surface adds CC alpha when opaque
    expect(result.tokens['--ura-surface-frosted-bg']).toBe('#222222CC');
    expect(result.tokens['--ura-fg-primary']).toBe('#D4D4D4');
    expect(result.tokens['--ura-accent-solid']).toBe('#0E639C');
    expect(result.tokens['--ura-accent-on-solid']).toBe('#FFFFFF');
  });

  test('keeps --ura-surface-frosted-bg opaque in high-contrast slots', () => {
    const hcDark = mapVsCodeColorsToTokens('hc-black', {
      'notifications.background': '#0a0a0a',
    });
    const hcLight = mapVsCodeColorsToTokens('hc-light', {
      'notifications.background': '#fefefe',
    });

    expect(hcDark.tokens['--ura-surface-frosted-bg']).toBe('#0A0A0A');
    expect(hcLight.tokens['--ura-surface-frosted-bg']).toBe('#FEFEFE');
  });

  test('a clear subtle colour adds no tint to the glass background', () => {
    const light = mapVsCodeColorsToTokens('vs', { 'list.hoverBackground': '#FF000000' });
    const glass = light.tokens['--ura-glass-floating-bg'];
    // Flattened onto the built-in canvas, so the RGB is the canvas, not red.
    expect(glass.slice(0, 7)).toBe(
      BUILTIN_THEMES['usagii-warm-light']['--ura-bg-canvas'].toUpperCase(),
    );
  });

  test('flattens a translucent hover colour into a solid block surface', () => {
    const dark = mapVsCodeColorsToTokens('vs-dark', {
      'editor.background': '#1E1E1E',
      'list.hoverBackground': '#FFFFFF1A',
    });
    // 10% white over #1E1E1E: chat blocks and cards stay solid.
    expect(dark.tokens['--ura-bg-subtle']).toBe('#353535');
  });

  test('blends block and popover surfaces from a theme that only sets its canvas and ink', () => {
    const dark = mapVsCodeColorsToTokens('vs-dark', {
      'editor.background': '#202020',
      'editor.foreground': '#E0E0E0',
    });
    expect(dark.tokens['--ura-bg-subtle']).toBe('#252525');
    expect(dark.tokens['--ura-bg-elevated']).toBe('#282828');
    const light = mapVsCodeColorsToTokens('vs', {
      'editor.background': '#F0F0F0',
      'editor.foreground': '#202020',
    });
    expect(light.tokens['--ura-bg-subtle']).toBe('#EBEBEB');
    expect(light.tokens['--ura-bg-elevated']).toBe('#FBFBFB');
    // A theme that sets its own popover colour keeps it.
    const own = mapVsCodeColorsToTokens('vs-dark', {
      'editor.background': '#202020',
      'editorWidget.background': '#303040',
    });
    expect(own.tokens['--ura-bg-elevated']).toBe('#303040');
  });

  test('keeps the built-in diff colours when imported ones would be unreadable', () => {
    const builtin = BUILTIN_THEMES['usagii-warm-light'];
    const light = mapVsCodeColorsToTokens('vs', {
      // The canvas colour as the added count, and the error colour as the deleted-row background.
      'gitDecoration.addedResourceForeground': builtin['--ura-bg-canvas'],
      'diffEditor.removedLineBackground': builtin['--ura-safety-error-fg'],
    });
    expect(light.tokens['--ura-diff-add-fg']).toBe(builtin['--ura-diff-add-fg']);
    expect(light.tokens['--ura-diff-remove-bg']).toBe(builtin['--ura-diff-remove-bg']);

    const readable = mapVsCodeColorsToTokens('vs', {
      'gitDecoration.addedResourceForeground': '#0B5A2E',
      'diffEditor.removedLineBackground': '#FDE8E8',
    });
    expect(readable.tokens['--ura-diff-add-fg']).toBe('#0B5A2E');
    expect(readable.tokens['--ura-diff-remove-bg']).toBe('#FDE8E8');
  });

  test('checks a deleted-row background against the final, imported error colour', () => {
    // A light slot painted dark: the built-in dark-red error colour fails on #222222, the white import passes.
    const mapped = mapVsCodeColorsToTokens('vs', {
      'editor.background': '#000000',
      'sideBar.background': '#000000',
      'editorWidget.background': '#000000',
      'panel.background': '#000000',
      'editor.foreground': '#FFFFFF',
      errorForeground: '#FFFFFF',
      'diffEditor.removedLineBackground': '#222222',
    });
    expect(mapped.tokens['--ura-diff-remove-bg']).toBe('#222222');
  });

  test('falls back to the same-mode built-in theme across all 4 uiTheme values when keys are missing', () => {
    const cases: readonly (readonly [VsCodeUiTheme, ThemeSlotKind, BuiltinThemeId])[] = [
      ['vs', 'light', 'usagii-warm-light'],
      ['vs-dark', 'dark', 'usagii-dark'],
      ['hc-black', 'hc-dark', 'high-contrast'],
      ['hc-light', 'hc-light', 'high-contrast'],
    ];

    for (const [uiTheme, expectedSlot, expectedBuiltinId] of cases) {
      const result = mapVsCodeColorsToTokens(uiTheme, {});
      expect(result.slotKind).toBe(expectedSlot);
      expect(result.fallbackBuiltinId).toBe(expectedBuiltinId);
      expect(result.rejectedColorKeys).toEqual([]);
      expect(result.failingAaPairs).toEqual([]);
      expect(result.tokens).toEqual(BUILTIN_THEMES[expectedBuiltinId]);
    }
  });

  test('rejects invalid per-key colour strings without aborting the theme and falls through to next candidate or built-in (R12)', () => {
    const result = mapVsCodeColorsToTokens('vs-dark', {
      'editor.background': 'not-a-color',
      'sideBar.background': 'rgb(30, 30, 30)',
      'panel.background': '#202225',
      'editor.foreground': '#12345',
      foreground: '#E8E6E3',
      'button.background': '#007ACC',
    });

    // Invalid keys are recorded (sorted, deduplicated)
    expect(result.rejectedColorKeys).toEqual([
      'editor.background',
      'editor.foreground',
      'sideBar.background',
    ]);
    // editor.background had no other candidate -> falls back to built-in dark
    expect(result.tokens['--ura-bg-canvas']).toBe(BUILTIN_THEMES['usagii-dark']['--ura-bg-canvas']);
    // sideBar.background was invalid -> falls through to panel.background
    expect(result.tokens['--ura-bg-surface']).toBe('#202225');
    // editor.foreground was invalid -> falls through to foreground
    expect(result.tokens['--ura-fg-primary']).toBe('#E8E6E3');
    // Valid unrelated keys still map
    expect(result.tokens['--ura-accent-solid']).toBe('#007ACC');
  });

  test('maps VS Code safety keys and contrast-clamps all safety tokens to WCAG 2.1 AA (R6)', () => {
    const safetySourceColors: Record<string, string> = {
      'editorWarning.foreground': '#111111',
      'editorError.foreground': '#222222',
      'inputValidation.errorBackground': '#333333',
      focusBorder: '#444444',
    };
    const uiThemes: readonly VsCodeUiTheme[] = ['vs', 'vs-dark', 'hc-black', 'hc-light'];

    for (const uiTheme of uiThemes) {
      const result = mapVsCodeColorsToTokens(uiTheme, safetySourceColors);
      const safetyFailures = result.failingAaPairs.filter(
        (pair) => LOCKED_SAFETY_TOKENS.has(pair.fgVar) || LOCKED_SAFETY_TOKENS.has(pair.bgVar),
      );
      expect(safetyFailures).toEqual([]);
      expect(result.ignoredSafetySourceKeys).toEqual(['inputValidation.errorBackground']);
    }
  });

  test('a transparent canvas is resolved over white before chat block colours are flattened', () => {
    const result = mapVsCodeColorsToTokens('vs', {
      'editor.background': '#00000000',
      'editor.foreground': '#202020',
      'list.hoverBackground': '#FF000000',
    });
    // The fully transparent hover sits on the white the canvas resolves to, not on black.
    expect(result.tokens['--ura-bg-subtle']).toBe('#FFFFFF');
  });

  test('a translucent dark canvas is resolved over black, so light ink stays readable on blocks', () => {
    const result = mapVsCodeColorsToTokens('vs-dark', {
      'editor.background': '#00000040',
      'sideBar.background': '#000000',
      'editor.foreground': '#FFFFFF',
      'list.hoverBackground': '#00000000',
    });
    const ink = { r: 255, g: 255, b: 255, a: 1 };
    for (const name of ['--ura-bg-subtle', '--ura-bg-elevated'] as const) {
      const surface = parseCssColor(result.tokens[name]);
      expect(surface).not.toBeNull();
      if (surface) expect(wcagContrastRatio(ink, surface)).toBeGreaterThanOrEqual(4.5);
    }
  });

  test('reports failingAaPairs when mapped colors fail WCAG 2.1 AA contrast (R16)', () => {
    const result = mapVsCodeColorsToTokens('vs-dark', {
      'editor.background': '#1E1E1E',
      'editor.foreground': '#282828',
    });

    const primaryOnCanvas = result.failingAaPairs.find(
      (pair) => pair.fgVar === '--ura-fg-primary' && pair.bgVar === '--ura-bg-canvas',
    );
    expect(primaryOnCanvas).toBeDefined();
    expect(primaryOnCanvas?.requiredRatio).toBe(4.5);
    expect(primaryOnCanvas?.ratio).toBeLessThan(4.5);

    const failingFgVars: ColorTokenVar[] = result.failingAaPairs.map((pair) => pair.fgVar);
    expect(failingFgVars).toContain('--ura-fg-primary');
  });
});

describe('TextMate tokenColors specificity resolver (R13)', () => {
  const fixture = loadSpecificityFixture();
  const resolver = createScopeResolver(fixture.tokenColors, fixture.colors['editor.foreground']);

  test('resolves deeper dotted prefix over shallower prefix and rejects non-dotted partial prefix', () => {
    expect(resolver.resolve(['source.ts', 'entity.other'])).toEqual({
      foreground: '#111111',
      bold: false,
      italic: true,
      underline: false,
      strikethrough: false,
    });

    expect(resolver.resolve(['source.ts', 'entity.name.tag'])).toEqual({
      foreground: '#222222',
      bold: true,
      italic: false,
      underline: false,
      strikethrough: false,
    });

    // entity.name.function sets foreground only; inherits bold from entity.name
    expect(resolver.resolve(['source.ts', 'entity.name.function.ts'])).toEqual({
      foreground: '#333333',
      bold: true,
      italic: false,
      underline: false,
      strikethrough: false,
    });

    // entity.name.func must NOT match entity.name.function; falls back to entity.name
    expect(resolver.resolve(['source.ts', 'entity.name.func'])).toEqual({
      foreground: '#222222',
      bold: true,
      italic: false,
      underline: false,
      strikethrough: false,
    });
  });

  test('breaks ties using ancestor stack specificity from innermost parent outward', () => {
    // meta.function entity.name.function beats bare entity.name.function
    expect(
      resolver.resolve(['source.ts', 'meta.function.ts', 'entity.name.function.ts']),
    ).toMatchObject({
      foreground: '#444444',
      bold: true,
    });

    // source.ts meta.class entity.name.class beats source.ts entity.name.class
    expect(resolver.resolve(['source.ts', 'meta.class.ts', 'entity.name.class.ts'])).toMatchObject({
      foreground: '#666666',
    });

    // Closer parent depth (meta.interface = 2) beats deeper outer ancestor (source.ts.tsx = 3 with meta = 1)
    expect(
      resolver.resolve(['source.ts.tsx', 'meta.interface.ts', 'entity.name.type.ts']),
    ).toMatchObject({
      foreground: '#888888',
    });
  });

  test('supports comma-separated and array scope selectors', () => {
    expect(resolver.resolve(['source.ts', 'comment.line.double-slash.ts'])).toEqual({
      foreground: '#6A9955',
      bold: false,
      italic: true,
      underline: false,
      strikethrough: false,
    });

    expect(resolver.resolve(['source.ts', 'comment.block.ts'])).toEqual({
      foreground: '#6A9955',
      bold: false,
      italic: true,
      underline: false,
      strikethrough: false,
    });

    expect(resolver.resolve(['source.ts', 'keyword.control.flow.ts'])).toEqual({
      foreground: '#569CD6',
      bold: true,
      italic: false,
      underline: true,
      strikethrough: false,
    });

    expect(resolver.resolve(['source.ts', 'storage.modifier.async.ts'])).toEqual({
      foreground: '#569CD6',
      bold: true,
      italic: false,
      underline: true,
      strikethrough: false,
    });
  });

  test('honours ` - ` exclusion clauses', () => {
    // Matches string.quoted - string.regexp
    expect(resolver.resolve(['source.ts', 'string.quoted.double.ts'])).toMatchObject({
      foreground: '#CE9178',
    });

    // Excluded because string.regexp is on the stack -> falls back to `string`
    expect(
      resolver.resolve(['source.ts', 'string.regexp.ts', 'string.quoted.double.ts']),
    ).toMatchObject({
      foreground: '#B5CEA8',
    });
  });

  test('breaks equal-specificity ties by document order (later rule wins)', () => {
    expect(resolver.resolve(['source.ts', 'variable.other.constant.ts'])).toEqual({
      foreground: '#00AA00',
      bold: false,
      italic: false,
      underline: false,
      strikethrough: true,
    });
  });

  test('merges foreground and fontStyle independently and resets fontStyle on empty string ""', () => {
    expect(resolver.resolve(['text.html.markdown', 'markup.heading.1'])).toEqual({
      foreground: '#C586C0',
      bold: true,
      italic: false,
      underline: true,
      strikethrough: false,
    });

    // markup.heading.plain sets fontStyle: "" only -> clears bold/underline, keeps foreground from markup.heading
    expect(resolver.resolve(['text.html.markdown', 'markup.heading.plain'])).toEqual({
      foreground: '#C586C0',
      bold: false,
      italic: false,
      underline: false,
      strikethrough: false,
    });
  });

  test('falls back to global rule and defaultForeground when no specific scope matches', () => {
    expect(resolver.resolve(['source.ts', 'unmatched.scope'])).toEqual({
      foreground: '#D4D4D4',
      bold: false,
      italic: false,
      underline: false,
      strikethrough: false,
    });

    const minimalResolver = createScopeResolver([], '#AABBCC');
    expect(minimalResolver.resolve(['source.ts'])).toEqual({
      foreground: '#AABBCC',
      bold: false,
      italic: false,
      underline: false,
      strikethrough: false,
    });
  });
});
