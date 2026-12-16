import { describe, expect, test } from 'bun:test';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CN_THEME_EXTENSION, CONCENTRIC_PADDING_KEYS, cn } from '../src/lib/cn';
import { readSelectorClasses, readThemeTokens } from './support/theme-tokens';

const INDEX_CSS_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'src',
  'styles',
  'index.css',
);
const tokens = readThemeTokens(INDEX_CSS_PATH);
const { theme, classGroups } = CN_THEME_EXTENSION.extend;

type ThemeKey = keyof typeof theme;
type GroupId = keyof typeof classGroups;

const THEME_KEYS = [
  'spacing',
  'radius',
  'shadow',
  'text',
  'font',
  'font-weight',
  'blur',
  'ease',
] as const satisfies readonly ThemeKey[];

/** `index.css` tokens per theme key, as `readThemeTokens` sorts them. */
const CSS_TOKENS: Readonly<Record<ThemeKey, ReadonlySet<string>>> = {
  spacing: tokens.spacing,
  radius: tokens.radius,
  shadow: tokens.shadow,
  text: tokens.text,
  font: tokens.font,
  'font-weight': tokens.fontWeight,
  blur: tokens.blur,
  ease: tokens.ease,
};

/**
 * Theme tokens deliberately left out of `cn()`: a hand-written rule in `index.css` styles the
 * same class name with more than the token's own property, so merging must never drop it.
 */
const UNREGISTERED_TOKENS: Readonly<Partial<Record<ThemeKey, Readonly<Record<string, string>>>>> = {
  blur: {
    'glass-floating':
      '.backdrop-blur-glass-floating also sets contain and backface-visibility in index.css',
  },
};

/** `@utility` classes whose name the default config already files under the right group. */
const BUILTIN_NAMED_UTILITIES: Readonly<Record<string, GroupId>> = {
  'scrollbar-none': 'scrollbar-w',
};

/** `@utility` classes with no same-property sibling to conflict with, so `cn()` needs no group. */
const UNGROUPED_UTILITIES: Readonly<Record<string, string>> = {
  'ura-seam': 'only styles ::before, never conflicts with a class on the element itself',
  'concentric-panel': 'sets only --ura-r-* context properties; an element publishes one context',
  'concentric-floating': 'sets only --ura-r-* context properties; an element publishes one context',
  'concentric-control': 'sets only --ura-r-* context properties; an element publishes one context',
};

/** How a theme key's tokens are written as a class, and a built-in class of the same group. */
const THEME_CLASS: Readonly<
  Record<ThemeKey, { readonly name: (token: string) => string; readonly builtin: string }>
> = {
  spacing: { name: (t) => `p-${t}`, builtin: 'p-4' },
  radius: { name: (t) => `rounded-${t}`, builtin: 'rounded-md' },
  shadow: { name: (t) => `shadow-${t}`, builtin: 'shadow-md' },
  text: { name: (t) => `text-${t}`, builtin: 'text-lg' },
  font: { name: (t) => `font-${t}`, builtin: 'font-mono' },
  'font-weight': { name: (t) => `font-${t}`, builtin: 'font-bold' },
  blur: { name: (t) => `backdrop-blur-${t}`, builtin: 'backdrop-blur-md' },
  ease: { name: (t) => `ease-${t}`, builtin: 'ease-linear' },
};

/** A built-in class from each extended class group, to prove a utility landed in that group. */
const GROUP_BUILTIN: Readonly<Record<GroupId, string>> = {
  'border-w': 'border-2',
  'outline-w': 'outline-2',
  'outline-offset': 'outline-offset-2',
  'backdrop-saturate': 'backdrop-saturate-150',
  duration: 'duration-150',
  scale: 'scale-95',
  'stroke-w': 'stroke-2',
  'font-style': 'italic',
  'scrollbar-w': 'scrollbar-thin',
  'field-sizing': 'field-sizing-fixed',
  rounded: 'rounded-md',
  p: 'p-4',
};

/** Flattens a class-group definition into the full class names it matches. */
function groupClassNames(groupId: string, defs: ReadonlyArray<unknown>): string[] {
  return defs.flatMap((def) => {
    if (typeof def === 'string') return [def];
    if (def === null || typeof def !== 'object') {
      throw new Error(`class group ${groupId}: unsupported definition ${String(def)}`);
    }
    return Object.entries(def).flatMap(([prefix, values]) => {
      // A validator marker (`validators.isArbitraryLength`, for `prefix-[…]`) names no literal class.
      const isValidator = (v: unknown) => typeof v === 'object' && v !== null && '$v' in v;
      if (!Array.isArray(values) || !values.every((v) => typeof v === 'string' || isValidator(v))) {
        throw new Error(
          `class group ${groupId}: only literal class names are supported, got ${JSON.stringify(values)} under "${prefix}"`,
        );
      }
      return values
        .filter((value): value is string => typeof value === 'string')
        .map((value) => `${prefix}-${value}`);
    });
  });
}

/** Every `@utility` that `cn()` files under a group, registered in `cn.ts` or built in, in order. */
const groupedUtilityEntries: ReadonlyArray<readonly [string, GroupId]> = [
  ...(Object.keys(classGroups) as GroupId[]).flatMap((groupId) =>
    groupClassNames(groupId, classGroups[groupId]).map((name) => [name, groupId] as const),
  ),
  ...(Object.entries(BUILTIN_NAMED_UTILITIES) as Array<[string, GroupId]>),
];
const groupedUtilities = new Map<string, GroupId>(groupedUtilityEntries);

/**
 * Classes that `cn()` can merge (and so drop) yet that a hand-written `index.css` rule also
 * targets with extra declarations. Merging a conflicting class onto such an element silently
 * loses those declarations, so each entry says what it carries and how callers must treat it.
 */
const DROPPABLE_STYLE_HOOKS: Readonly<Record<string, string>> = {
  'rounded-floating':
    'on menu/listbox/popover surfaces: border, padding, max-height, curtain animation, shadow suppression and the data-webview-pending WebView2 handoff guard (opacity 0, pointer-events none, best-effort: 80 ms safety timeout); composer popover overrides. Never pass another radius to those surfaces',
  'rounded-row':
    'on [role="tooltip"] / [data-global-tooltip="true"] surfaces: uraTooltipPop entrance animation. Never pass another radius to tooltips',
  'bg-glass-floating-bg':
    'translucent background plus floating shadow; with .ura-glass-tooltip the tooltip background, shadow and backdrop-filter. Never pass another background to a floating surface',
  'scrollbar-ura':
    'on menu/listbox/popover surfaces it hides the scrollbar entirely. Never pass another scrollbar width to those surfaces',
  'rounded-panel':
    'on right-pane and chat-pane shells only: padding-box clip, superellipse corners and a top specular hairline. Never pass another radius to those panes',
  'flow-root':
    'animation hook for thinking-block steps; only ever written as a static class, never merged through cn()',
};

/** True when `cn()` recognises the class: an unknown class is never deduplicated. */
const isMergeable = (className: string): boolean => cn(className, className) === className;

/** A colour from the theme, to pair with a same-prefix non-colour token. */
const COLOR = 'fg-primary';

describe('cn() theme config stays in sync with index.css', () => {
  test('every @theme inline token belongs to a namespace the reader knows', () => {
    expect([...tokens.unclassified]).toEqual([]);
  });

  test('every @theme inline token in a known namespace is a --ura-* alias', () => {
    // A literal such as `--radius-x: 12px` would bypass the sync checks below; alias it to a
    // `--ura-*` design token instead, or teach readThemeTokens and this test about it.
    expect([...tokens.literals]).toEqual([]);
  });

  test('every extended theme key is exercised by THEME_KEYS', () => {
    const exercised: string[] = [...THEME_KEYS];
    expect(exercised.sort()).toEqual(Object.keys(theme).sort());
  });

  test('no class is registered in two groups', () => {
    const names = groupedUtilityEntries.map(([name]) => name);
    expect(names.filter((name, i) => names.indexOf(name) !== i)).toEqual([]);
  });

  test('every hand-written rule on a class cn() can drop is a documented style hook', () => {
    // Sanity check on the detector: an unknown class is kept twice.
    expect(isMergeable('zz-not-a-tailwind-class')).toBe(false);
    expect(isMergeable('p-4')).toBe(true);
    const hooks = [...readSelectorClasses(INDEX_CSS_PATH)].filter(isMergeable);
    expect(hooks.sort()).toEqual(Object.keys(DROPPABLE_STYLE_HOOKS).sort());
  });

  test('unregistered tokens are invisible to cn()', () => {
    for (const [key, names] of Object.entries(UNREGISTERED_TOKENS) as Array<
      [ThemeKey, Readonly<Record<string, string>>]
    >) {
      for (const token of Object.keys(names)) {
        expect(isMergeable(THEME_CLASS[key].name(token))).toBe(false);
      }
    }
  });

  for (const key of THEME_KEYS) {
    test(`theme.${key} lists exactly the named --${key}-* tokens`, () => {
      expect(CSS_TOKENS[key].size).toBeGreaterThan(0);
      const unregistered = Object.keys(UNREGISTERED_TOKENS[key] ?? {});
      for (const name of unregistered) expect(CSS_TOKENS[key].has(name)).toBe(true);
      // Numeric keys (`--spacing-4`) already match the default scale's number validator.
      const expected = [...CSS_TOKENS[key]].filter(
        (name) => !/^\d+(\.\d+)?$/.test(name) && !unregistered.includes(name),
      );
      const configured: readonly string[] = theme[key];
      expect([...configured].sort()).toEqual(expected.sort());
    });
  }

  test('every duration token and duration-* @utility is in the duration group', () => {
    const configured = groupClassNames('duration', classGroups.duration);
    const missing = [...tokens.duration].filter((name) => !configured.includes(`duration-${name}`));
    expect(missing).toEqual([]);
  });

  test('every @utility is in a class group or explicitly ungrouped', () => {
    expect(tokens.customUtilities.size).toBeGreaterThan(0);
    const unaccounted = [...tokens.customUtilities].filter(
      (name) => !groupedUtilities.has(name) && !(name in UNGROUPED_UTILITIES),
    );
    expect(unaccounted).toEqual([]);
  });

  test('every grouped class is a real @utility', () => {
    // A functional `@utility prefix-*` makes `prefix-<spacing token>` real.
    const isFunctional = (name: string): boolean =>
      [...tokens.functionalUtilities].some(
        (prefix) =>
          name.startsWith(`${prefix}-`) && tokens.spacing.has(name.slice(prefix.length + 1)),
      );
    const stale = [...groupedUtilities.keys()].filter(
      (name) => !tokens.customUtilities.has(name) && !isFunctional(name),
    );
    expect(stale).toEqual([]);
  });

  test('every functional @utility is grouped, and concentric-p-* covers the spacing scale', () => {
    expect([...tokens.functionalUtilities]).toEqual(['concentric-p']);
    expect([...CONCENTRIC_PADDING_KEYS].sort() as string[]).toEqual([...tokens.spacing].sort());
  });

  test('every extended class group has a built-in sample', () => {
    expect(Object.keys(GROUP_BUILTIN).sort()).toEqual(Object.keys(classGroups).sort());
  });
});

describe('cn() merges design tokens by what they set', () => {
  const pairs: ReadonlyArray<readonly [string, string]> = [
    ...[...tokens.text].map((name) => [`text-${name}`, `text-${COLOR}`] as const),
    ...[...tokens.shadow].map((name) => [`shadow-${name}`, `shadow-${COLOR}`] as const),
    ...[...tokens.font].flatMap((family) =>
      [...tokens.fontWeight].map((weight) => [`font-${family}`, `font-${weight}`] as const),
    ),
    ['border-glass-hairline', `border-${COLOR}`],
    ['outline-focus-width', `outline-${COLOR}`],
    ['outline-focus-offset', `outline-${COLOR}`],
    ['outline-focus-width', 'outline-focus-offset'],
    ['stroke-icon', `stroke-${COLOR}`],
    ['font-heading-accent', 'font-ui'],
  ];

  for (const [a, b] of pairs) {
    test(`${a} and ${b} both survive`, () => {
      expect(cn(a, b).split(' ')).toEqual([a, b]);
    });
  }

  for (const [name, groupId] of groupedUtilities) {
    test(`${name} is in the ${groupId} group`, () => {
      expect(cn(name, GROUP_BUILTIN[groupId])).toBe(GROUP_BUILTIN[groupId]);
    });
  }

  for (const key of THEME_KEYS) {
    const { name, builtin } = THEME_CLASS[key];
    test(`theme.${key} tokens conflict with each other and with ${builtin}`, () => {
      const values: readonly string[] = theme[key];
      expect(values.length).toBeGreaterThan(0);
      for (const value of values) {
        expect(cn(name(value), builtin)).toBe(builtin);
        expect(cn(builtin, name(value))).toBe(name(value));
      }
      // Each token against the next: the later one wins.
      values.reduce((previous, next) => {
        expect(cn(name(previous), name(next))).toBe(name(next));
        return next;
      });
    });
  }

  test('an unregistered token is never dropped', () => {
    expect(cn('backdrop-blur-glass-floating', 'backdrop-blur-surface')).toBe(
      'backdrop-blur-glass-floating backdrop-blur-surface',
    );
  });

  test('the extension does not clobber the default config', () => {
    expect(cn('p-2', 'p-4')).toBe('p-4');
    expect(cn('font-bold', 'font-medium')).toBe('font-medium');
    expect(cn('rounded-md', 'rounded-full')).toBe('rounded-full');
    expect(cn('bg-red-500', 'bg-blue-500')).toBe('bg-blue-500');
    expect(cn('scrollbar-thin', 'scrollbar-none')).toBe('scrollbar-none');
  });
});

describe('cn() merges the concentric corner utilities', () => {
  test('rounded-concentric and rounded-* replace each other, last one wins', () => {
    expect(cn('rounded-concentric', 'rounded-pill')).toBe('rounded-pill');
    expect(cn('rounded-pill', 'rounded-concentric')).toBe('rounded-concentric');
    expect(cn('rounded-row', 'rounded-concentric')).toBe('rounded-concentric');
  });

  test('rounded-concentric keeps a directional radius set after it', () => {
    expect(cn('rounded-concentric', 'rounded-t-none')).toBe('rounded-concentric rounded-t-none');
  });

  test('concentric-p-* and p-* replace each other, last one wins', () => {
    expect(cn('concentric-p-5', 'p-4')).toBe('p-4');
    expect(cn('p-4', 'concentric-p-1.5')).toBe('concentric-p-1.5');
    expect(cn('concentric-p-2', 'concentric-p-5')).toBe('concentric-p-5');
  });

  test('arbitrary concentric-p-[<length>] joins the same padding group, in either order', () => {
    expect(cn('concentric-p-[6px]', 'concentric-p-4')).toBe('concentric-p-4');
    expect(cn('concentric-p-4', 'concentric-p-[6px]')).toBe('concentric-p-[6px]');
    expect(cn('concentric-p-[6px]', 'p-4')).toBe('p-4');
    expect(cn('p-4', 'concentric-p-[6px]')).toBe('concentric-p-[6px]');
  });

  test('context utilities survive alongside radius and padding classes', () => {
    expect(cn('concentric-floating', 'rounded-floating', 'concentric-p-1.5')).toBe(
      'concentric-floating rounded-floating concentric-p-1.5',
    );
  });
});
