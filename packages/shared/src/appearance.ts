import { z } from 'zod';
import { sendQueueModeSchema } from './model-controls';
import {
  BUILTIN_THEME_IDS,
  COLOR_TOKEN_VARS,
  LEGACY_BUILTIN_THEME_IDS,
  type LegacyBuiltinThemeId,
} from './theme-tokens';

const EXACT_HEX_COLOR_PATTERN = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;
const IMPORTED_THEME_ID_PATTERN = /^import-[0-9a-f]{64}$/;

const hexColorSchema = z.string().regex(EXACT_HEX_COLOR_PATTERN);
const sha256HexSchema = z.string().regex(SHA256_HEX_PATTERN);
const colorTokenVarSchema = z.enum(COLOR_TOKEN_VARS);

/** Built-in theme identifiers accepted in appearance slots (derived from `BUILTIN_THEME_IDS`). */
export const builtinThemeIdSchema = z.enum(BUILTIN_THEME_IDS);

/** Stable imported theme identifier (`import-` followed by 64 lowercase hex characters). */
export const importedThemeIdSchema = z.string().regex(IMPORTED_THEME_ID_PATTERN);

/**
 * @primitive legacyBuiltinThemeIdSchema
 * @invariants Accepts exactly the pre-rename built-in theme identifiers (keys of
 * `LEGACY_BUILTIN_THEME_IDS`) on input and outputs the current id, so profile DBs or IPC payloads
 * from older builds still validate. Never accepts current, imported or near-miss ids.
 * @consumers `themeSlotValueSchema`, `packages/shared/test/legacy-theme-ids.test.ts`
 */
export const legacyBuiltinThemeIdSchema = z
  .enum(Object.keys(LEGACY_BUILTIN_THEME_IDS) as [LegacyBuiltinThemeId, ...LegacyBuiltinThemeId[]])
  .transform((id) => LEGACY_BUILTIN_THEME_IDS[id]);

/**
 * @primitive themeSlotValueSchema
 * @invariants Valid theme slot value: a current built-in theme id, an imported theme id
 * (`import-<64 hex>`), or a legacy `uraura-*` built-in id, which is normalized to its `usagii-*`
 * equivalent on output, so parsed values are always current ids or imported ids.
 * @consumers `appearanceSettingsSchema` (`lightSlot`, `darkSlot`), `SqliteAppearanceStore`,
 * `appearance-session.ts`, `packages/shared/test/legacy-theme-ids.test.ts`
 */
export const themeSlotValueSchema = z.union([
  builtinThemeIdSchema,
  importedThemeIdSchema,
  legacyBuiltinThemeIdSchema,
]);

/** Appearance mode preference (`system`, `light`, or `dark`). */
export const appearanceModeSchema = z.enum(['system', 'light', 'dark']);

/** Two-state accessibility override (`system` or `on`). */
export const accessibilityOverrideSchema = z.enum(['system', 'on']);

/** Interface UI font preset identifiers (`allo`: the bundled Allo, shown as "Custom (Allo)", the default). */
export const bundledInterfaceFontSchema = z.enum(['allo', 'inter', 'system', 'segoe']);

/** Characters a font name may never hold: they could end the CSS string it is put in. */
const DEVICE_FONT_PATTERN = /^device:[^"'\\;{}<>\p{Cc}]{1,64}$/u;

/** A bundled interface font, or `device:<family>` for one installed on this computer. */
export const interfaceFontSchema = z.union([
  bundledInterfaceFontSchema,
  z.custom<`device:${string}`>(
    (value) => typeof value === 'string' && DEVICE_FONT_PATTERN.test(value),
  ),
]);

/**
 * Allo character options (OpenType stylistic sets), applied only while the interface font is Allo:
 * `ss01` single-story a, `ss02` disambiguation (serifed I, tailed l, footed 1, slashed zero),
 * `ss03` open figures, `ss05` round dots.
 */
export const alloStylisticSetSchema = z.enum(['ss01', 'ss02', 'ss03', 'ss05']);

/** Code and terminal monospace font preset identifiers. */
export const codeFontSchema = z.enum(['jetbrains-mono', 'cascadia-code', 'consolas']);

/** Interface UI font weight preset identifiers. `light` thins plain text and chat as well as labels. */
export const interfaceFontWeightSchema = z.enum(['light', 'regular', 'balanced', 'strong']);

/** Supported UI locale codes persisted in appearance settings. */
export const appearanceLocaleSchema = z.enum(['en', 'zh-Hans', 'zh-Hant', 'ja']);

/** Clock display format preference. */
export const timeFormatSchema = z.enum(['24h', '12h']);

/** First day of the week preference. */
export const weekStartsOnSchema = z.enum(['monday', 'sunday']);

/** Chat timeline width preset. */
export const chatWidthSchema = z.enum(['default', 'wider', 'full']);

/** Supported VS Code-family editor source tags for scanned themes. */
export const editorSourceAppSchema = z.enum(['vscode', 'vscode-insiders', 'cursor', 'vscode-oss']);

/** Source application tag for an imported theme snapshot, including direct file imports. */
export const themeSourceAppSchema = z.enum([
  'vscode',
  'vscode-insiders',
  'cursor',
  'vscode-oss',
  'file',
]);

/** Normalized VS Code UI theme kind reported by extension manifests. */
export const vsCodeUiThemeSchema = z.enum(['vs', 'vs-dark', 'hc-black', 'hc-light']);

/** Appearance slot kind for an imported theme snapshot. */
export const themeSlotKindSchema = z.enum(['light', 'dark', 'hc-light', 'hc-dark']);

/** Exhaustive mapping from every registered `--ura-*` color token variable to an exact hex color. */
export const themeColorMapSchema = z.record(colorTokenVarSchema, hexColorSchema);

/** Sanitized TextMate token color rule carried in a theme snapshot. */
export const tokenColorRuleSchema = z.strictObject({
  name: z.string().max(256).optional(),
  scope: z
    .union([z.string().min(1).max(512), z.array(z.string().min(1).max(512)).max(256)])
    .optional(),
  settings: z.strictObject({
    foreground: hexColorSchema.optional(),
    fontStyle: z.string().max(128).optional(),
  }),
});

/** WCAG 2.1 AA failing contrast pair reported alongside a theme snapshot. */
export const failingContrastPairSchema = z.strictObject({
  pairId: z.string().min(1).max(128),
  fgVar: colorTokenVarSchema,
  bgVar: colorTokenVarSchema,
  ratio: z.number().min(1).max(21),
  requiredRatio: z.union([z.literal(3), z.literal(4.5)]),
});

/** How much of a reply's thoughts and tool calls the chat opens by itself. */
export const chatDetailSchema = z.enum(['compact', 'normal', 'verbose']);

/** Profile appearance settings persisted and synchronized over the wire. */
export const appearanceSettingsSchema = z.strictObject({
  mode: appearanceModeSchema,
  lightSlot: themeSlotValueSchema,
  darkSlot: themeSlotValueSchema,
  reduceMotion: accessibilityOverrideSchema,
  highContrast: accessibilityOverrideSchema,
  reduceTransparency: z.boolean(),
  /** Firmer borders and stronger secondary text on the chosen theme; no effect under high contrast. */
  increasedContrast: z.boolean().default(false),
  /** Themes for code blocks, files, diffs and the terminal; `null` follows the app theme until one is picked. */
  codeLightSlot: themeSlotValueSchema.nullable().default(null),
  codeDarkSlot: themeSlotValueSchema.nullable().default(null),
  interfaceFont: interfaceFontSchema.default('allo'),
  /** Allo's roundness axis (`ROND`): 0 sharp, 50 friendly (the font's own default), 100 round; the app defaults to 85. */
  alloRoundness: z.number().int().min(0).max(100).default(85),
  /** Allo character options that are on; unique, in any order (default: round dots). */
  alloStylisticSets: z
    .array(alloStylisticSetSchema)
    .max(4)
    .refine((sets) => new Set(sets).size === sets.length, 'duplicate stylistic set')
    .default(['ss05']),
  codeFont: codeFontSchema.default('jetbrains-mono'),
  interfaceFontSize: z.number().int().min(80).max(150).default(100),
  chatFontSize: z.number().int().min(80).max(150).default(100),
  interfaceFontWeight: interfaceFontWeightSchema.default('regular'),
  terminalFontSize: z.number().int().min(10).max(24).default(14),
  editorFontSize: z.number().int().min(10).max(24).default(12),
  spacingDensity: z.number().int().min(80).max(120).default(100),
  locale: appearanceLocaleSchema.default('en'),
  timeFormat: timeFormatSchema.default('24h'),
  weekStartsOn: weekStartsOnSchema.default('monday'),
  chatWidth: chatWidthSchema.default('default'),
  followStreaming: z.boolean().default(true),
  collapseLongUserMessages: z.boolean().default(true),
  stickyUserHeader: z.boolean().default(false),
  promptNavigator: z.boolean().default(true),
  inlineAssistantActions: z.boolean().default(true),
  visualResponses: z.boolean().default(true),
  chatDetail: chatDetailSchema.default('normal'),
  showReplyModel: z.boolean().default(true),
  showReplyTime: z.boolean().default(true),
  /** Tokens per second under a running reply. */
  showReplySpeed: z.boolean().default(false),
  activeTurnSendMode: sendQueueModeSchema.default('queue'),
  buttonRipple: z.boolean().default(false),
});

/** Validated imported theme snapshot stored per profile and returned over the wire. */
export const themeSnapshotSchema = z.strictObject({
  themeId: importedThemeIdSchema,
  label: z.string().min(1).max(256),
  sourcePath: z.string().min(1).max(4096),
  sourceApp: themeSourceAppSchema,
  digest: sha256HexSchema,
  slotKind: themeSlotKindSchema,
  tokens: themeColorMapSchema,
  tokenColors: z.array(tokenColorRuleSchema).max(4096),
  failingAaPairs: z.array(failingContrastPairSchema).max(256),
});

/** Complete appearance state returned by `appearance.state`. */
export const appearanceStateSchema = z.strictObject({
  settings: appearanceSettingsSchema,
  themes: z.array(themeSnapshotSchema).max(512),
});

/** Single discovered editor theme entry returned by `theme.scan.result`. */
export const themeScanEntrySchema = z.strictObject({
  id: z.string().min(1).max(512),
  label: z.string().min(1).max(256),
  sourceApp: editorSourceAppSchema,
  uiTheme: vsCodeUiThemeSchema,
  themePath: z.string().min(1).max(4096),
});

/** Payload schema for `theme.import.file`, discriminating file-path imports from editor discoveries. */
export const themeImportFilePayloadSchema = z.union([
  z.strictObject({
    sourceApp: z.literal('file'),
    sourcePath: z.string().min(1).max(4096),
  }),
  z.strictObject({
    sourceApp: editorSourceAppSchema,
    discoveryId: z.string().min(1).max(512),
  }),
]);

/** Validated profile appearance settings. */
export type AppearanceSettings = z.infer<typeof appearanceSettingsSchema>;

/** Input shape accepted when constructing partial-default {@link AppearanceSettings}. */
export type AppearanceSettingsInput = z.input<typeof appearanceSettingsSchema>;

/** Interface UI font preset. */
export type InterfaceFont = z.infer<typeof interfaceFontSchema>;
export type AlloStylisticSet = z.infer<typeof alloStylisticSetSchema>;

/** Code/terminal monospace font preset. */
export type CodeFont = z.infer<typeof codeFontSchema>;

/** Interface font weight preset. */
export type InterfaceFontWeight = z.infer<typeof interfaceFontWeightSchema>;

/** Time display format preset. */
export type TimeFormat = z.infer<typeof timeFormatSchema>;

/** First day of week preset. */
export type WeekStartsOn = z.infer<typeof weekStartsOnSchema>;

/** Chat column width preset. */
export type ChatWidth = z.infer<typeof chatWidthSchema>;

/** How much of a reply's thoughts and tool calls the chat opens by itself. */
export type ChatDetail = z.infer<typeof chatDetailSchema>;

/** Validated imported theme snapshot. */
export type ThemeSnapshot = z.infer<typeof themeSnapshotSchema>;

/** Validated profile appearance state containing settings and imported theme snapshots. */
export type AppearanceState = z.infer<typeof appearanceStateSchema>;

/** Default appearance settings applied to new profiles and before initial engine sync. */
export const DEFAULT_APPEARANCE_SETTINGS: Readonly<AppearanceSettings> = Object.freeze({
  mode: 'system',
  lightSlot: 'usagii-warm-light',
  darkSlot: 'usagii-dark',
  reduceMotion: 'system',
  highContrast: 'system',
  reduceTransparency: false,
  increasedContrast: false,
  codeLightSlot: null,
  codeDarkSlot: null,
  interfaceFont: 'allo',
  alloRoundness: 85,
  alloStylisticSets: ['ss05'] satisfies AlloStylisticSet[],
  codeFont: 'jetbrains-mono',
  interfaceFontSize: 100,
  chatFontSize: 100,
  interfaceFontWeight: 'regular',
  terminalFontSize: 14,
  editorFontSize: 12,
  spacingDensity: 100,
  locale: 'en',
  timeFormat: '24h',
  weekStartsOn: 'monday',
  chatWidth: 'default',
  followStreaming: true,
  collapseLongUserMessages: true,
  stickyUserHeader: false,
  promptNavigator: true,
  inlineAssistantActions: true,
  visualResponses: true,
  chatDetail: 'normal',
  showReplyModel: true,
  showReplyTime: true,
  showReplySpeed: false,
  activeTurnSendMode: 'queue',
  buttonRipple: false,
});
