import {
  ArrowDown01Icon,
  ArrowDown02Icon,
  ArrowLeft01Icon,
  ArrowLeft02Icon,
  ArrowMoveDownLeftIcon,
  ArrowRight01Icon,
  ArrowRight02Icon,
  ArrowUp02Icon,
  Download01Icon,
  Shield01Icon,
} from '@hugeicons/core-free-icons';
import type { IconSvgElement } from './Icon';

/** Optical alignment context for {@link Icon}. */
export type IconOpticalMode = 'auto' | 'circle' | 'box' | 'none';

/** Percentage-based optical vector entry for an asymmetric Hugeicons 24×24 glyph. */
export interface OpticalVector {
  /** Horizontal offset as a percentage of the icon box (`+` shifts right in LTR). */
  readonly x: number;
  /** Vertical offset as a percentage of the icon box (`+` shifts down). */
  readonly y: number;
  /** Optional alternate vector when `optical="box"` (square/rounded-rect containers). */
  readonly box?: {
    readonly x: number;
    readonly y: number;
  };
  /** Whether the glyph should horizontally mirror under `[dir="rtl"]`. */
  readonly rtlMirror?: boolean;
}

/** Resolved percentage offset and RTL mirror flag for a glyph. */
export interface ResolvedOpticalVector {
  readonly x: number;
  readonly y: number;
  readonly rtlMirror: boolean;
}

/**
 * @primitive icon/opticalOffsets
 * @invariants
 * - Keyed by imported `@hugeicons/core-free-icons` AST tuple reference in a `WeakMap` so unused Hugeicons exports stay tree-shaken.
 * - Only registers calibrated asymmetric icons actually used in the app; unmapped icons default to `(0, 0)` (`transform: none`) with zero auto-centroid fallback.
 * - `Bookmark01Icon`, `LinkSquare01Icon`, and `Attachment01Icon` remain intentionally unmapped (`0%`).
 * - Damped stroke scaling (`computeDampedStrokeWidth`) keeps 16px at `1.75`, 24px at native `1.5`, and `<= 2.25` at 12px.
 * - Zero imports from `features/*`, `adapters/*`, or domain schemas.
 * @consumers `<Icon />`, `IconOpticalAudit`, `packages/ui/test/icon-optical.test.tsx`
 */
export const OPTICAL_OFFSETS = new WeakMap<IconSvgElement, OpticalVector>([
  // Bottom-heavy tray + downward arrow: damped upward nudge (keeps y_top well inside 24x24 viewBox)
  [Download01Icon, { x: 0, y: -3.5, rtlMirror: false }],
  // Directional shafted arrows: damped 3% nudge along shaft axis
  [ArrowRight02Icon, { x: -3, y: 0, rtlMirror: true }],
  [ArrowLeft02Icon, { x: 3, y: 0, rtlMirror: true }],
  [ArrowUp02Icon, { x: 0, y: 3, rtlMirror: false }],
  [ArrowDown02Icon, { x: 0, y: -3, rtlMirror: false }],
  // Diagonal return arrow: circle vs box override
  [ArrowMoveDownLeftIcon, { x: -1.5, y: -3.5, box: { x: -1, y: -2.5 }, rtlMirror: true }],
  // Bottom-tapered shield: slight downward nudge improves radial balance in circles
  [Shield01Icon, { x: 0, y: 2.5, rtlMirror: false }],
  // Chevrons: subtle apex-ward nudge (forced to `optical="none"` automatically when rotating)
  [ArrowRight01Icon, { x: 2, y: 0, rtlMirror: true }],
  [ArrowLeft01Icon, { x: -2, y: 0, rtlMirror: true }],
  [ArrowDown01Icon, { x: 0, y: 1.5, rtlMirror: false }],
]);

/**
 * Registers or overrides an optical vector for a Hugeicons tuple reference (primarily used by dev
 * calibration harnesses and tests without bundling unused icons in production).
 */
export function registerOpticalOffset(icon: IconSvgElement, vector: OpticalVector): void {
  OPTICAL_OFFSETS.set(icon, vector);
}

/**
 * Resolves the calibrated optical vector for a Hugeicons tuple in the given container mode.
 * Returns `null` for `optical="none"` or unmapped glyphs (never falls back to uncalibrated centroids).
 */
export function resolveOpticalVector(
  icon: IconSvgElement,
  mode: IconOpticalMode = 'auto',
  override?: OpticalVector,
): ResolvedOpticalVector | null {
  if (mode === 'none') return null;
  const entry = override ?? OPTICAL_OFFSETS.get(icon);
  if (!entry) return null;
  const coords = mode === 'box' && entry.box ? entry.box : entry;
  return {
    x: coords.x,
    y: coords.y,
    rtlMirror: Boolean(entry.rtlMirror),
  };
}

const MIN_DAMPED_STROKE = 1.25;
const MAX_DAMPED_STROKE = 2.25;
const DEFAULT_ICON_SIZE = 16;
const NATIVE_VIEWBOX = 24;
const NATIVE_STROKE = 1.5;
const DAMPING_EXPONENT = 0.38;

/**
 * Computes a damped stroke width for Hugeicons `24×24` stroke-rounded glyphs so small sizes stay
 * crisp without collapsing internal stroke gaps (`12px -> 1.95`, `14px -> 1.84`, `16px -> 1.75`,
 * `18px -> 1.67`, `20px -> 1.61`, `24px -> 1.5`). Always clamped to `[1.25, 2.25]`.
 */
export function computeDampedStrokeWidth(sizePx?: number): number {
  const effectiveSize =
    sizePx !== undefined && Number.isFinite(sizePx) && sizePx > 0 ? sizePx : DEFAULT_ICON_SIZE;
  const raw = NATIVE_STROKE * (NATIVE_VIEWBOX / effectiveSize) ** DAMPING_EXPONENT;
  const clamped = Math.max(MIN_DAMPED_STROKE, Math.min(MAX_DAMPED_STROKE, raw));
  return Math.round(clamped * 100) / 100;
}
