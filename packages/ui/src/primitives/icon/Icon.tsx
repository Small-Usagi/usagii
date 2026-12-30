import { Dynamic, type JSX } from '@solidjs/web';
import { createEffect, createSignal, For, omit } from 'solid-js';
import { cn } from '../../lib/cn';
import { computeAreaOpticalOffset, computeOpticalOffset } from './optical-centroid';
import {
  computeDampedStrokeWidth,
  type IconOpticalMode,
  type OpticalVector,
  resolveOpticalVector,
} from './opticalOffsets';

/** Tuple structure exported by `@hugeicons/core-free-icons`. */
export type IconSvgElement = readonly (readonly [
  tag: string,
  attrs: Readonly<Record<string, string | number>>,
])[];

/** Optical sub-pixel nudge (`px`) applied to asymmetric or directional SVG glyphs. */
export interface IconOpticalOffset {
  readonly x?: number;
  readonly y?: number;
}

/** Props for {@link Icon}. */
export interface IconProps extends Omit<JSX.SvgSVGAttributes<SVGSVGElement>, 'children'> {
  readonly icon: IconSvgElement;
  /** Optional explicit square pixel size (`12`, `14`, `16`, `18`, `20`, `24`). Drives `.ura-icon-frame` dimensions and damped stroke scaling. */
  readonly size?: number;
  readonly strokeWidth?: number;
  readonly color?: string;
  /** Optical container mode (`auto` | `circle` | `box` | `none`). Forced to `none` when `rotating` is active. */
  readonly optical?: IconOpticalMode;
  /** Optional per-call percentage optical vector override (e.g. for calibration harnesses or custom glyphs). */
  readonly opticalVector?: OpticalVector;
  /** Optional explicit pixel optical balance nudge (`px`) for legacy or one-off callers. */
  readonly opticalOffset?: IconOpticalOffset;
  /**
   * Explicit opt-in centroid weighting (`stroke` or `area`). Never applied automatically to
   * unmapped icons; only runs when explicitly passed by a caller (e.g. `SidebarFooter`).
   */
  readonly opticalWeight?: 'stroke' | 'area';
  /** Marks a dynamically rotating glyph (spinners, disclosure chevrons); forces `optical="none"` so rotation stays centered at `(12, 12)`. */
  readonly rotating?: boolean;
  /** Explicit RTL mirroring override (`true` mirrors under `[dir="rtl"]`; `false` keeps media/non-directional glyphs unflipped). */
  readonly rtlMirror?: boolean;
}

const CAMEL_CASE_SVG_ATTRS = new Set([
  'viewBox',
  'preserveAspectRatio',
  'gradientUnits',
  'gradientTransform',
  'patternUnits',
  'patternTransform',
  'clipPathUnits',
  'maskUnits',
  'maskContentUnits',
  'filterUnits',
  'primitiveUnits',
  'stdDeviation',
  'baseFrequency',
  'numOctaves',
  'pathLength',
  'markerWidth',
  'markerHeight',
  'markerUnits',
  'refX',
  'refY',
]);

const HUGEICONS_PRIMARY_STROKE = 1.5;
const ROTATING_CLASS_RE = /(?:^|\s)(?:ura-chevron|animate-spin|(?:\S+:)?rotate-)/;

function normalizeSvgAttrName(name: string): string {
  if (CAMEL_CASE_SVG_ATTRS.has(name) || name.includes('-') || name.includes(':')) {
    return name;
  }
  return name.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);
}

function mapSvgElementAttrs(
  raw: Readonly<Record<string, string | number>>,
  color: string,
): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key === 'key') continue;
    const attrName = normalizeSvgAttrName(key);
    // Strip primary Hugeicons stroke-width (1.5) so <svg stroke-width> and CSS .stroke-icon
    // are never shadowed by child attributes; preserve non-primary custom stroke widths.
    if (attrName === 'stroke-width') {
      if (Number(value) !== HUGEICONS_PRIMARY_STROKE) {
        out[attrName] = value;
      }
      continue;
    }
    if (attrName === 'stroke' && value === 'currentColor') {
      out[attrName] = color;
    } else if (attrName === 'fill' && value === 'currentColor') {
      out[attrName] = color;
    } else {
      out[attrName] = value;
    }
  }
  return out;
}

interface ResolvedFrameOffset {
  readonly xCss?: string;
  readonly yCss?: string;
  readonly xData?: string;
  readonly yData?: string;
  readonly hasOffset: boolean;
  readonly rtlMirror: boolean;
}

/**
 * @primitive Icon
 * @invariants
 * - Domain-free Solid 2.0 SVG renderer for `@hugeicons/core-free-icons` (`24×24` `stroke-rounded`) with constant 2-node DOM depth: outer `.ura-icon-frame` (`data-ura-icon="true"`) + inner `.ura-icon-glyph` (`<svg>`).
 * - React `key` attributes are stripped; camelCase Hugeicons AST keys (`strokeLinecap`, `strokeLinejoin`, `fillRule`, `clipRule`, `strokeMiterlimit`, `strokeDasharray`, `strokeOpacity`, `fillOpacity`) map to kebab-case SVG attributes.
 * - Explicit child `fill` (solid accent dots), `opacity`, `stroke-dasharray`, and `transform` are preserved; child `strokeWidth` matching `1.5` is stripped so the damped `<svg stroke-width>` presentation attribute (and `.stroke-icon` CSS rules) are never shadowed.
 * - Optical offsets come from the tree-shaken `OPTICAL_OFFSETS` WeakMap (or explicit `opticalOffset` / `opticalVector` / opt-in `opticalWeight`). Unmapped icons default to `transform: none` with zero auto-centroid fallback.
 * - Damped stroke sizing resolves explicit `size`, live measured frame dimensions, or Tailwind `w-*` / `size-*` / `[12px]` class widths before defaulting to 16px.
 * - Rotating icons (`rotating` prop or `ura-chevron` / `rotate-*` / `animate-spin` classes) force `optical="none"` so rotation stays centered around `(12, 12)`.
 * - Under `[dir="rtl"]` with `data-rtl-mirror="true"`, `.ura-icon-frame` emits a single atomic `scaleX(-1) translate(...)` transform.
 * - All reads of `props.icon`, `props.size`, `props.optical`, `props.strokeWidth`, and `props.rotating` are reactive, updating in place without remounting `<svg>`.
 * - Zero `features/*`, `adapters/*`, or domain-schema imports.
 * @consumers All `primitives/*`, `components/*`, `features/*`, `pages/*`, and `AppShell.tsx`
 */
export function Icon(props: IconProps): JSX.Element {
  const rest = omit(
    props,
    'icon',
    'size',
    'strokeWidth',
    'color',
    'optical',
    'opticalVector',
    'opticalOffset',
    'opticalWeight',
    'rotating',
    'rtlMirror',
    'class',
    'style',
  );

  const isRotating = (): boolean =>
    Boolean(
      props.rotating || (typeof props.class === 'string' && ROTATING_CLASS_RE.test(props.class)),
    );

  const [measuredSize, setMeasuredSize] = createSignal<number | undefined>(undefined);
  let frameEl: HTMLSpanElement | undefined;

  const inferSizeFromClass = (): number | undefined => {
    if (typeof props.class !== 'string') return undefined;
    const widthMatch =
      props.class.match(/(?:^|\s)(?:w|size)-\[(\d+(?:\.\d+)?)px\](?:\s|$)/) ??
      props.class.match(/(?:^|\s)(?:w|size)-(\d+(?:\.\d+)?)?(?:\s|$)/);
    if (!widthMatch) return undefined;
    const arbitrary = props.class.match(/(?:^|\s)(?:w|size)-\[(\d+(?:\.\d+)?)px\](?:\s|$)/);
    if (arbitrary) return Number(arbitrary[1]);
    const name = widthMatch[1];
    const units: Record<string, number> = {
      '0.5': 2,
      '1': 4,
      '1.5': 6,
      '2': 8,
      '2.5': 10,
      '3': 12,
      '3.5': 14,
      '4': 16,
      '5': 20,
      '6': 24,
      '8': 32,
    };
    return name !== undefined ? units[name] : undefined;
  };

  const effectiveSize = (): number | undefined => {
    if (props.size !== undefined && Number.isFinite(props.size) && props.size > 0)
      return props.size;
    if (measuredSize() !== undefined) return measuredSize();
    return inferSizeFromClass();
  };

  createEffect(
    () => ({ size: props.size, frame: frameEl }),
    ({ size, frame }) => {
      if (size !== undefined && Number.isFinite(size) && size > 0) {
        setMeasuredSize(undefined);
        return;
      }
      if (typeof ResizeObserver === 'undefined' || !frame) return;
      const measure = (): void => {
        const rect = frame.getBoundingClientRect();
        if (!rect || rect.width <= 0 || rect.height <= 0) return;
        const size = Math.round(Math.min(rect.width, rect.height) * 100) / 100;
        if (size > 0) setMeasuredSize(size);
      };
      // It reports the first size before the next paint, so measuring here would only force a layout.
      const observer = new ResizeObserver(measure);
      observer.observe(frame);
      return () => observer.disconnect();
    },
  );

  const effectiveOpticalMode = (): IconOpticalMode => {
    if (isRotating()) return 'none';
    return props.optical ?? 'auto';
  };

  const resolvedFrame = (): ResolvedFrameOffset => {
    const mode = effectiveOpticalMode();
    if (mode === 'none') {
      const mirror =
        props.rtlMirror !== undefined
          ? props.rtlMirror
          : Boolean(resolveOpticalVector(props.icon, 'auto', props.opticalVector)?.rtlMirror);
      return { hasOffset: false, rtlMirror: mirror };
    }

    // 1. Explicit px override (legacy / one-off caller)
    if (props.opticalOffset !== undefined) {
      const x = props.opticalOffset.x ?? 0;
      const y = props.opticalOffset.y ?? 0;
      const mirror =
        props.rtlMirror !== undefined
          ? props.rtlMirror
          : Boolean(resolveOpticalVector(props.icon, mode, props.opticalVector)?.rtlMirror);
      return {
        xCss: x !== 0 ? `${x}px` : undefined,
        yCss: y !== 0 ? `${y}px` : undefined,
        xData: x !== 0 ? String(x) : undefined,
        yData: y !== 0 ? String(y) : undefined,
        hasOffset: x !== 0 || y !== 0,
        rtlMirror: mirror,
      };
    }

    // 2. Explicit opt-in centroid weighting (e.g. SidebarFooter opticalWeight="area")
    if (props.opticalWeight !== undefined) {
      const computed =
        props.opticalWeight === 'area'
          ? computeAreaOpticalOffset(props.icon)
          : computeOpticalOffset(props.icon);
      const x = computed?.x ?? 0;
      const y = computed?.y ?? 0;
      return {
        xCss: x !== 0 ? `${x}px` : undefined,
        yCss: y !== 0 ? `${y}px` : undefined,
        xData: x !== 0 ? String(x) : undefined,
        yData: y !== 0 ? String(y) : undefined,
        hasOffset: x !== 0 || y !== 0,
        rtlMirror: Boolean(props.rtlMirror),
      };
    }

    // 3. Calibrated WeakMap registry / explicit opticalVector (unmapped => 0%, transform: none)
    const vector = resolveOpticalVector(props.icon, mode, props.opticalVector);
    const x = vector?.x ?? 0;
    const y = vector?.y ?? 0;
    const mirror = props.rtlMirror !== undefined ? props.rtlMirror : Boolean(vector?.rtlMirror);
    return {
      xCss: x !== 0 ? `${x}%` : undefined,
      yCss: y !== 0 ? `${y}%` : undefined,
      xData: x !== 0 ? `${x}%` : undefined,
      yData: y !== 0 ? `${y}%` : undefined,
      hasOffset: x !== 0 || y !== 0,
      rtlMirror: mirror,
    };
  };

  const frameStyle = (): JSX.CSSProperties | undefined => {
    const frame = resolvedFrame();
    const vars: Record<string, string> = {};
    const size = effectiveSize();
    if (size !== undefined) {
      vars['--ura-icon-size'] = `${size}px`;
    }
    if (frame.xCss !== undefined) vars['--ura-opt-x'] = frame.xCss;
    if (frame.yCss !== undefined) vars['--ura-opt-y'] = frame.yCss;
    return Object.keys(vars).length > 0 ? (vars as JSX.CSSProperties) : undefined;
  };

  const color = (): string => props.color ?? 'currentColor';
  const resolvedStrokeWidth = (): number =>
    props.strokeWidth ?? computeDampedStrokeWidth(effectiveSize());
  const isSized = (): boolean => effectiveSize() !== undefined;

  return (
    <span
      ref={(el) => {
        frameEl = el;
      }}
      data-ura-icon="true"
      data-sized={isSized() ? 'true' : undefined}
      data-optical-mode={effectiveOpticalMode()}
      data-has-optical={resolvedFrame().hasOffset ? 'true' : undefined}
      data-optical-x={resolvedFrame().xData}
      data-optical-y={resolvedFrame().yData}
      data-rtl-mirror={resolvedFrame().rtlMirror ? 'true' : 'false'}
      data-rotating={isRotating() ? 'true' : undefined}
      class="ura-icon-frame"
      style={frameStyle()}
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 24 24"
        fill="none"
        stroke={color()}
        stroke-width={resolvedStrokeWidth()}
        stroke-linecap="round"
        stroke-linejoin="round"
        color={color()}
        aria-hidden="true"
        {...({ focusable: 'false' } as Record<string, string>)}
        class={cn('ura-icon-glyph ura-icon-svg block', props.class)}
        style={props.style}
        {...rest}
      >
        <For each={props.icon}>
          {(entry) => <Dynamic component={entry[0]} {...mapSvgElementAttrs(entry[1], color())} />}
        </For>
      </svg>
    </span>
  );
}
