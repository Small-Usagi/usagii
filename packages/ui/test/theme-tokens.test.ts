import { describe, expect, test } from 'bun:test';
import { BUILTIN_THEMES, type BuiltinThemeId } from '@usagii/shared';
import { themePalette } from '../src/pages/appearance-palette';
import { parseSelectorClasses } from './support/theme-tokens';

const sorted = (set: ReadonlySet<string>): string[] => [...set].sort();

describe('parseSelectorClasses', () => {
  test('reads top-level selectors, compound and descendant classes', () => {
    const css = ".a { color: red; }\n[role='menu'].b .c:hover { padding: 0; }\n";
    expect(sorted(parseSelectorClasses(css))).toEqual(['a', 'b', 'c']);
  });

  test('includes the first selector inside @media and @container blocks', () => {
    // The at-rules follow other content, as they do in a real stylesheet.
    const css = [
      '.top { color: red; }',
      '@media (width > 1px) {',
      '  .italic { color: red; }',
      '  .second { color: blue; }',
      '}',
      '@container card (min-width: 20rem) {',
      '  .inside { color: red; }',
      '}',
    ].join('\n');
    expect(sorted(parseSelectorClasses(`\n${css}`))).toEqual(['inside', 'italic', 'second', 'top']);
  });

  test('includes the first nested rule of a parent rule', () => {
    const css = '.parent {\n  .child { color: red; }\n  &.state { color: blue; }\n}\n';
    expect(sorted(parseSelectorClasses(css))).toEqual(['child', 'parent', 'state']);
  });

  test('ignores at-rule preludes, declarations, numbers and comments', () => {
    const css = [
      '/* .commented { } */',
      '@supports (backdrop-filter: blur(1px)) {',
      '  .real { opacity: 0.5; transition: all 0.2s; }',
      '}',
    ].join('\n');
    expect(sorted(parseSelectorClasses(css))).toEqual(['real']);
  });

  test('unescapes escaped class names', () => {
    expect(sorted(parseSelectorClasses('.w-1\\/2 { width: 50%; }'))).toEqual(['w-1/2']);
  });
});

describe('themePalette', () => {
  for (const id of Object.keys(BUILTIN_THEMES) as BuiltinThemeId[]) {
    test(`maps every swatch colour for built-in ${id} from its real tokens`, () => {
      const tokens = BUILTIN_THEMES[id];
      const palette = themePalette(tokens);
      for (const value of Object.values(palette)) {
        expect(value).toMatch(/^#[0-9a-fA-F]{3,8}$|^rgba?\(/);
      }
      expect(palette.canvas).toBe(tokens['--ura-bg-canvas']);
      expect(palette.accent).toBe(tokens['--ura-accent-solid']);
      expect(palette.accentFg).toBe(tokens['--ura-accent-on-solid']);
      expect(palette.fg).toBe(tokens['--ura-fg-primary']);
    });
  }
});
