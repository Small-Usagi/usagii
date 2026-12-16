/**
 * @primitive GenUI Scoped CSS Color Sanitizer
 * @invariants
 * - Strict allowlist for user/model-provided color props (`#hex`, `rgb()`, `rgba()`, `hsl()`, `hsla()`).
 * - Rejects `;`, `{`, `}`, `\`, comments, `url(`, `expression(`, `var(`, `calc(`, `@import`, and control chars.
 * - Pure helper with zero DOM/SolidJS imports; shared by Layer 2 `.genui-block-content` styling
 *   and Layer 3 `<MockCanvas />` `--mock-*` custom properties.
 * @consumers `timeline-style.tsx`, `MockCanvas.tsx`, `packages/ui/test/`
 */

const DANGEROUS_CSS_RE =
  /[;{}\\\r\n]|\/\*|\*\/|\b(?:url|expression|var|calc|import|javascript)\s*\(/i;

const SAFE_HEX_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

const SAFE_RGB_RE =
  /^rgba?\(\s*(?:\d{1,3}%?(?:\s*,\s*|\s+)){2}\d{1,3}%?(?:\s*(?:,|\/)\s*(?:0|1|0?\.\d+|\d{1,3}%))?\s*\)$/i;

const SAFE_HSL_RE =
  /^hsla?\(\s*\d{1,3}(?:deg)?(?:\s*,\s*|\s+)\d{1,3}%(?:\s*,\s*|\s+)\d{1,3}%(?:\s*(?:,|\/)\s*(?:0|1|0?\.\d+|\d{1,3}%))?\s*\)$/i;

const MAX_COLOR_LEN = 64;

/**
 * Validates a CSS color string against a strict `#hex`, `rgb()`, `hsl()` allowlist.
 * Returns the trimmed safe string, or `undefined` when invalid or potentially unsafe.
 */
export function sanitizeCssColor(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_COLOR_LEN) return undefined;
  if (DANGEROUS_CSS_RE.test(trimmed)) return undefined;
  if (SAFE_HEX_RE.test(trimmed) || SAFE_RGB_RE.test(trimmed) || SAFE_HSL_RE.test(trimmed)) {
    return trimmed;
  }
  return undefined;
}

/**
 * Applies a set of managed CSS custom properties directly onto `el.style`, removing any
 * managed key whose value is `undefined`. Never writes non-custom CSS properties.
 */
export function applyScopedCssVars(
  el: HTMLElement,
  vars: Readonly<Record<string, string | undefined>>,
  managedKeys: readonly string[],
): void {
  for (const key of managedKeys) {
    if (!key.startsWith('--')) continue;
    const value = vars[key];
    if (value !== undefined) {
      el.style.setProperty(key, value);
    } else {
      el.style.removeProperty(key);
    }
  }
}

/**
 * Filters out literal `null` and `undefined` entries from streamed OpenUI array props
 * (`@openuidev/lang-core` preserves literal `null` array elements during partial parses).
 */
export function filterNonNull<T>(items: readonly (T | null | undefined)[] | undefined | null): T[] {
  if (!Array.isArray(items)) return [];
  const out: T[] = [];
  for (const item of items) {
    if (item !== null && item !== undefined) {
      out.push(item);
    }
  }
  return out;
}
