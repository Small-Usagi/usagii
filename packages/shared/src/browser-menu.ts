import { z } from 'zod';

/** Maximum number of items (including sections/separators) in a Tier 1 isolated-world browser menu. */
export const BROWSER_MENU_MAX_ITEMS = 48;

/** Largest base64 single-frame refresh payload carried by `browser.overlay.frame`. */
export const BROWSER_OVERLAY_FRAME_MAX_BASE64 = 8_000_000;

/** Safe CSS value token: rejects rule-breaking punctuation (`;`, `{`, `}`, `\`, `\r`, `\n`). */
const safeCssValue = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[^;{}\\\r\n]+$/);

/** Computed `--ura-*` theme snapshot passed to the Tier 1 Closed Shadow DOM menu at open time. */
export const browserMenuThemeSchema = z.strictObject({
  bg: safeCssValue,
  border: safeCssValue,
  fgPrimary: safeCssValue,
  fgMuted: safeCssValue,
  elementFillHover: safeCssValue,
  elementFillSelected: safeCssValue,
  accentSolid: safeCssValue,
  accentSubtle: safeCssValue,
  focusRing: safeCssValue,
  fontFamily: safeCssValue,
  codeFontFamily: safeCssValue,
  colorScheme: z.enum(['light', 'dark']),
  reducedMotion: z.boolean(),
});
export type BrowserMenuTheme = z.infer<typeof browserMenuThemeSchema>;

/** One entry rendered inside a Tier 1 isolated-world browser menu. */
export const browserMenuEntrySchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('item'),
    id: z.string().min(1).max(64),
    label: z.string().min(1).max(120),
    shortcut: z.string().min(1).max(32).optional(),
    detail: z.string().min(1).max(40).optional(),
    disabled: z.boolean().optional(),
    danger: z.boolean().optional(),
  }),
  z.strictObject({
    kind: z.literal('radio'),
    id: z.string().min(1).max(64),
    label: z.string().min(1).max(120),
    checked: z.boolean(),
    disabled: z.boolean().optional(),
  }),
  z.strictObject({
    kind: z.literal('section'),
    label: z.string().min(1).max(80),
  }),
  z.strictObject({
    kind: z.literal('separator'),
  }),
]);
export type BrowserMenuEntry = z.infer<typeof browserMenuEntrySchema>;

/** Top-right anchor box (in CSS px relative to the preview viewport) for a Tier 1 menu. */
export const browserMenuAnchorSchema = z.strictObject({
  right: z.number().min(0).max(4096),
  top: z.number().min(0).max(4096),
  maxWidth: z.number().positive().max(1024),
  maxHeight: z.number().positive().max(4096),
});
export type BrowserMenuAnchor = z.infer<typeof browserMenuAnchorSchema>;

/** Live page eligibility state reported by `browser.page.state`. */
export const browserPageStateSchema = z.strictObject({
  tabId: z.string().regex(/^preview-\d{1,9}$/),
  cdpReady: z.boolean(),
  isHtmlDocument: z.boolean(),
  isDeviceEmulated: z.boolean(),
  pageZoom: z.number().positive().max(16),
});
export type BrowserPageState = z.infer<typeof browserPageStateSchema>;

/**
 * @primitive BrowserMenuProtocol
 * @invariants
 * - Strict Zod schemas for Tier 1 isolated-world browser menus (`browser.menu.*`), live page
 *   eligibility probes (`browser.page.*`), and parked-tab single-frame refresh (`browser.overlay.*`).
 * - CSS theme tokens reject `;`, `{`, `}`, `\`, and newlines so untrusted strings cannot break
 *   out of `CSSStyleSheet` declarations.
 * - `menuToken` is a positive monotonic integer used to fence stale events and validate item IDs.
 * - Zero engine/UI imports; carries no credentials or secrets.
 * @consumers `BrowserMenuOverlayController`, `BrowserAgentService`, `EnginePipeServer`, `engine-ipc.ts`, `<BrowserOverflowMenu />`
 */
export const browserMenuEventSchema = z.strictObject({
  tabId: z.string().regex(/^preview-\d{1,9}$/),
  menuToken: z.int().positive(),
  kind: z.enum(['select', 'dismiss']),
  itemId: z.string().min(1).max(64).optional(),
  reason: z.string().min(1).max(64).optional(),
  restoreFocus: z.boolean().optional(),
});
export type BrowserMenuEvent = z.infer<typeof browserMenuEventSchema>;
