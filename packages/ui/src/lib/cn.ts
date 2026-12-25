import {
  type ConfigExtension,
  createCn,
  type DefaultClassGroupIds,
  type DefaultThemeGroupIds,
  validators,
} from 'cn/config';

/**
 * Teaches `cn()` the design system's `@theme inline` scales and custom `@utility` classes from
 * `packages/ui/src/styles/theme.css`.
 *
 * tailwind-merge semantics sort an unknown suffix into its prefix's catch-all group, so without
 * this `border-glass-hairline` (a width) reads as a border colour and is dropped by
 * `border-border-subtle`, `text-caption` (a size) is dropped by `text-fg-primary`, and `font-ui`
 * (a family) is dropped by `font-label` (a weight).
 *
 * The `satisfies` clause types every theme key and class-group id against the built-in ids, so a
 * misspelled id is a compile error instead of a silently dead group. `test/cn.test.ts` fails when
 * `theme.css` gains a token or `@utility` that is not listed here, unless the test lists it as
 * deliberately unregistered (e.g. a token that a hand-written CSS rule also styles).
 */
/**
 * Every `--spacing-*` key in `theme.css`, as `concentric-p-<key>` takes it. `test/cn.test.ts` keeps
 * this list equal to the spacing scale, so a new spacing token cannot leave its concentric twin
 * unmerged.
 */
export const CONCENTRIC_PADDING_KEYS = [
  '0',
  '1',
  '1.5',
  '2',
  '2.5',
  '3',
  '3.5',
  '4',
  '5',
  '6',
  '7',
  '8',
  '9',
  '10',
  'rail',
  'sidebar',
  'inspector',
  'composer-min',
  'composer-max',
  'chip-thumb',
  'message-max',
  'control-height',
  'control-padding-block',
  'control-padding-inline',
  'scrollbar-size',
  'hairline',
] as const;

export const CN_THEME_EXTENSION = {
  extend: {
    theme: {
      spacing: [
        'rail',
        'sidebar',
        'inspector',
        'composer-min',
        'composer-max',
        'chip-thumb',
        'message-max',
        'control-height',
        'control-padding-block',
        'control-padding-inline',
        'scrollbar-size',
        'hairline',
      ],
      radius: ['row', 'control', 'floating', 'panel', 'pill', 'scrollbar'],
      shadow: ['floating'],
      text: ['display', 'heading-size', 'heading', 'body', 'code', 'caption', 'cjk'],
      font: ['ui', 'code', 'zh-hans', 'zh-hant', 'ja'],
      'font-weight': ['label', 'display', 'heading'],
      // Not 'glass-floating': `.backdrop-blur-glass-floating` is hand-written in glass-overlays.css and also
      // sets `contain` and `backface-visibility`, so cn() must never drop it for another blur.
      blur: ['surface', 'safety'],
      ease: ['motion', 'spring', 'press'],
    },
    classGroups: {
      'border-w': [{ border: ['glass-hairline'] }],
      'outline-w': [{ outline: ['focus-width'] }],
      'outline-offset': [{ outline: ['focus-offset'] }],
      'backdrop-saturate': [{ 'backdrop-saturate': ['glass-floating'] }],
      duration: [{ duration: ['fast', 'base', 'spring', 'press'] }],
      scale: [{ scale: ['press'] }],
      'stroke-w': [{ stroke: ['icon'] }],
      'font-style': ['font-heading-accent'],
      // `scrollbar-none` is built in; only the custom width needs registering.
      'scrollbar-w': [{ scrollbar: ['ura'] }],
      'field-sizing': ['ura-autogrow'],
      // `rounded-concentric` is a radius: a later `rounded-*` replaces it and vice versa.
      rounded: [{ rounded: ['concentric'] }],
      // `concentric-p-*` (named step or `[<length>]`) sets padding and the inset on all sides, like `p-*`.
      p: [{ 'concentric-p': [...CONCENTRIC_PADDING_KEYS, validators.isArbitraryLength] }],
    },
  },
} as const satisfies ConfigExtension<DefaultClassGroupIds, DefaultThemeGroupIds>;

/**
 * Canonical Tailwind CSS class-name merger for `@usagii/ui`, powered by `shadcn-ui/cn`.
 *
 * Primitives use `cn()` so caller layout overrides (e.g. `mt-2`, `w-full`) merge cleanly
 * without breaking closed semantic variants or design-system tokens.
 */
export const cn = createCn(CN_THEME_EXTENSION);

export type { ClassValue } from 'cn';
