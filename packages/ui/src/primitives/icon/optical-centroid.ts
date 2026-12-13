import type { IconOpticalOffset, IconSvgElement } from './Icon';

const VIEWBOX_CENTER = 12;
const REFERENCE_RENDER_PX = 16;
const VIEWBOX_SIZE = 24;
const SCALE = REFERENCE_RENDER_PX / VIEWBOX_SIZE;
const DEADZONE_PX = 0.25;
const MAX_NUDGE_PX = 1.5;

const centroidCache = new WeakMap<IconSvgElement, IconOpticalOffset | null>();
const areaCentroidCache = new WeakMap<IconSvgElement, IconOpticalOffset | null>();

/** Running shoelace sums for one subpath, closed back to its start when it ends. */
interface AreaState {
  open: boolean;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  cross: number;
  crossX: number;
  crossY: number;
  totalArea: number;
  sumAreaX: number;
  sumAreaY: number;
}

interface Accumulator {
  sumX: number;
  sumY: number;
  totalLen: number;
  /** Present only for the area-weighted centroid (`computeAreaOpticalOffset`). */
  area?: AreaState;
}

/** Shapes smaller than this (in viewBox units²), such as a single stroke, add no area. */
const MIN_SUBPATH_AREA = 0.5;

function addCross(area: AreaState, x0: number, y0: number, x1: number, y1: number): void {
  const c = x0 * y1 - x1 * y0;
  area.cross += c;
  area.crossX += (x0 + x1) * c;
  area.crossY += (y0 + y1) * c;
}

function finishSubpath(area: AreaState): void {
  if (!area.open) return;
  addCross(area, area.lastX, area.lastY, area.startX, area.startY);
  const signed = area.cross / 2;
  const size = Math.abs(signed);
  if (size > MIN_SUBPATH_AREA) {
    area.totalArea += size;
    area.sumAreaX += size * (area.crossX / (6 * signed));
    area.sumAreaY += size * (area.crossY / (6 * signed));
  }
  area.open = false;
  area.cross = 0;
  area.crossX = 0;
  area.crossY = 0;
}

function addSegment(acc: Accumulator, x0: number, y0: number, x1: number, y1: number): void {
  const area = acc.area;
  if (area) {
    if (!area.open || Math.abs(area.lastX - x0) > 1e-6 || Math.abs(area.lastY - y0) > 1e-6) {
      finishSubpath(area);
      area.open = true;
      area.startX = x0;
      area.startY = y0;
    }
    addCross(area, x0, y0, x1, y1);
    area.lastX = x1;
    area.lastY = y1;
  }
  const len = Math.hypot(x1 - x0, y1 - y0);
  if (len <= 0 || !Number.isFinite(len)) return;
  acc.sumX += (x0 + x1) * 0.5 * len;
  acc.sumY += (y0 + y1) * 0.5 * len;
  acc.totalLen += len;
}

function sampleCubic(
  acc: Accumulator,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  x3: number,
  y3: number,
): void {
  let px = x0;
  let py = y0;
  const steps = 4;
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    const mt = 1 - t;
    const mt2 = mt * mt;
    const t2 = t * t;
    const nx = mt2 * mt * x0 + 3 * mt2 * t * x1 + 3 * mt * t2 * x2 + t2 * t * x3;
    const ny = mt2 * mt * y0 + 3 * mt2 * t * y1 + 3 * mt * t2 * y2 + t2 * t * y3;
    addSegment(acc, px, py, nx, ny);
    px = nx;
    py = ny;
  }
}

function sampleQuadratic(
  acc: Accumulator,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): void {
  let px = x0;
  let py = y0;
  const steps = 4;
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    const mt = 1 - t;
    const nx = mt * mt * x0 + 2 * mt * t * x1 + t * t * x2;
    const ny = mt * mt * y0 + 2 * mt * t * y1 + t * t * y2;
    addSegment(acc, px, py, nx, ny);
    px = nx;
    py = ny;
  }
}

const PATH_TOKEN_RE = /([a-zA-Z])|([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/g;

function accumulatePath(acc: Accumulator, d: string): void {
  const tokens: Array<string | number> = [];
  for (const match of d.matchAll(PATH_TOKEN_RE)) {
    if (match[1] !== undefined) tokens.push(match[1]);
    else if (match[2] !== undefined) tokens.push(Number(match[2]));
  }

  let idx = 0;
  let cmd = '';
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;

  const nextNum = (): number => {
    const v = tokens[idx];
    if (typeof v === 'number') {
      idx += 1;
      return v;
    }
    return 0;
  };
  const hasNum = (): boolean => typeof tokens[idx] === 'number';

  while (idx < tokens.length) {
    const tok = tokens[idx];
    if (typeof tok === 'string') {
      cmd = tok;
      idx += 1;
    }
    if (!cmd) break;

    const upper = cmd.toUpperCase();
    const rel = cmd !== upper;

    if (upper === 'Z') {
      addSegment(acc, cx, cy, sx, sy);
      // A closed subpath ends here, even when the next one starts at the same point.
      if (acc.area) finishSubpath(acc.area);
      cx = sx;
      cy = sy;
      continue;
    }

    if (!hasNum()) break;

    if (upper === 'M') {
      // A move starts a new subpath, even when it lands where the last one ended.
      if (acc.area?.open) finishSubpath(acc.area);
      const nx = nextNum() + (rel ? cx : 0);
      const ny = nextNum() + (rel ? cy : 0);
      cx = nx;
      cy = ny;
      sx = nx;
      sy = ny;
      cmd = rel ? 'l' : 'L';
    } else if (upper === 'L') {
      const nx = nextNum() + (rel ? cx : 0);
      const ny = nextNum() + (rel ? cy : 0);
      addSegment(acc, cx, cy, nx, ny);
      cx = nx;
      cy = ny;
    } else if (upper === 'H') {
      const nx = nextNum() + (rel ? cx : 0);
      addSegment(acc, cx, cy, nx, cy);
      cx = nx;
    } else if (upper === 'V') {
      const ny = nextNum() + (rel ? cy : 0);
      addSegment(acc, cx, cy, cx, ny);
      cy = ny;
    } else if (upper === 'C') {
      const x1 = nextNum() + (rel ? cx : 0);
      const y1 = nextNum() + (rel ? cy : 0);
      const x2 = nextNum() + (rel ? cx : 0);
      const y2 = nextNum() + (rel ? cy : 0);
      const x3 = nextNum() + (rel ? cx : 0);
      const y3 = nextNum() + (rel ? cy : 0);
      sampleCubic(acc, cx, cy, x1, y1, x2, y2, x3, y3);
      cx = x3;
      cy = y3;
    } else if (upper === 'S') {
      const x2 = nextNum() + (rel ? cx : 0);
      const y2 = nextNum() + (rel ? cy : 0);
      const x3 = nextNum() + (rel ? cx : 0);
      const y3 = nextNum() + (rel ? cy : 0);
      sampleCubic(acc, cx, cy, cx, cy, x2, y2, x3, y3);
      cx = x3;
      cy = y3;
    } else if (upper === 'Q') {
      const x1 = nextNum() + (rel ? cx : 0);
      const y1 = nextNum() + (rel ? cy : 0);
      const x2 = nextNum() + (rel ? cx : 0);
      const y2 = nextNum() + (rel ? cy : 0);
      sampleQuadratic(acc, cx, cy, x1, y1, x2, y2);
      cx = x2;
      cy = y2;
    } else if (upper === 'T') {
      const x2 = nextNum() + (rel ? cx : 0);
      const y2 = nextNum() + (rel ? cy : 0);
      addSegment(acc, cx, cy, x2, y2);
      cx = x2;
      cy = y2;
    } else if (upper === 'A') {
      nextNum();
      nextNum();
      nextNum();
      nextNum();
      nextNum();
      const nx = nextNum() + (rel ? cx : 0);
      const ny = nextNum() + (rel ? cy : 0);
      addSegment(acc, cx, cy, nx, ny);
      cx = nx;
      cy = ny;
    } else {
      idx += 1;
    }
  }
}

function quantizeNudge(px: number): number {
  if (Math.abs(px) < DEADZONE_PX) return 0;
  const clamped = Math.max(-MAX_NUDGE_PX, Math.min(MAX_NUDGE_PX, px));
  return Math.round(clamped * 4) / 4;
}

/**
 * Computes a cached, stroke-length-weighted optical centering offset for any 24×24 Hugeicons
 * SVG tuple. Pure geometry math (zero DOM reads / layout reflows), cached per icon reference.
 */
export function computeOpticalOffset(icon: IconSvgElement): IconOpticalOffset | undefined {
  if (centroidCache.has(icon)) {
    return centroidCache.get(icon) ?? undefined;
  }

  const acc: Accumulator = { sumX: 0, sumY: 0, totalLen: 0 };

  for (const [tag, attrs] of icon) {
    if (tag === 'path' && typeof attrs.d === 'string') {
      accumulatePath(acc, attrs.d);
    } else if (tag === 'circle') {
      const cx = Number(attrs.cx ?? 0);
      const cy = Number(attrs.cy ?? 0);
      const r = Number(attrs.r ?? 0);
      if (r > 0) {
        const len = 2 * Math.PI * r;
        acc.sumX += cx * len;
        acc.sumY += cy * len;
        acc.totalLen += len;
      }
    } else if (tag === 'ellipse') {
      const cx = Number(attrs.cx ?? 0);
      const cy = Number(attrs.cy ?? 0);
      const rx = Number(attrs.rx ?? 0);
      const ry = Number(attrs.ry ?? 0);
      if (rx > 0 && ry > 0) {
        const len = Math.PI * (rx + ry);
        acc.sumX += cx * len;
        acc.sumY += cy * len;
        acc.totalLen += len;
      }
    } else if (tag === 'rect') {
      const x = Number(attrs.x ?? 0);
      const y = Number(attrs.y ?? 0);
      const w = Number(attrs.width ?? 0);
      const h = Number(attrs.height ?? 0);
      if (w > 0 && h > 0) {
        const len = 2 * (w + h);
        acc.sumX += (x + w * 0.5) * len;
        acc.sumY += (y + h * 0.5) * len;
        acc.totalLen += len;
      }
    } else if (tag === 'line') {
      addSegment(
        acc,
        Number(attrs.x1 ?? 0),
        Number(attrs.y1 ?? 0),
        Number(attrs.x2 ?? 0),
        Number(attrs.y2 ?? 0),
      );
    }
  }

  if (acc.totalLen <= 0) {
    centroidCache.set(icon, null);
    return undefined;
  }

  const cx = acc.sumX / acc.totalLen;
  const cy = acc.sumY / acc.totalLen;
  const x = quantizeNudge((VIEWBOX_CENTER - cx) * SCALE);
  const y = quantizeNudge((VIEWBOX_CENTER - cy) * SCALE);

  if (x === 0 && y === 0) {
    centroidCache.set(icon, null);
    return undefined;
  }

  const offset: IconOpticalOffset = { ...(x !== 0 ? { x } : {}), ...(y !== 0 ? { y } : {}) };
  centroidCache.set(icon, offset);
  return offset;
}

/**
 * Like {@link computeOpticalOffset}, but weighs each glyph by the area its closed shapes cover
 * instead of by stroke length, so a box with a detailed lid or a screen over a wide base balances
 * by its overall mass. Use it where two different glyphs sit side by side and stroke-length
 * centring pulls them apart (the sidebar footer's archive and environment buttons). Falls back
 * to no nudge for glyphs with no closed area. Cached per icon reference.
 */
export function computeAreaOpticalOffset(icon: IconSvgElement): IconOpticalOffset | undefined {
  if (areaCentroidCache.has(icon)) {
    return areaCentroidCache.get(icon) ?? undefined;
  }
  const area: AreaState = {
    open: false,
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    cross: 0,
    crossX: 0,
    crossY: 0,
    totalArea: 0,
    sumAreaX: 0,
    sumAreaY: 0,
  };
  const acc: Accumulator = { sumX: 0, sumY: 0, totalLen: 0, area };
  for (const [tag, attrs] of icon) {
    if (tag === 'path' && typeof attrs.d === 'string') {
      accumulatePath(acc, attrs.d);
      finishSubpath(area);
    } else if (tag === 'circle') {
      const r = Number(attrs.r ?? 0);
      const size = Math.PI * r * r;
      if (size > MIN_SUBPATH_AREA) {
        area.totalArea += size;
        area.sumAreaX += Number(attrs.cx ?? 0) * size;
        area.sumAreaY += Number(attrs.cy ?? 0) * size;
      }
    } else if (tag === 'rect') {
      const w = Number(attrs.width ?? 0);
      const h = Number(attrs.height ?? 0);
      const size = w * h;
      if (size > MIN_SUBPATH_AREA) {
        area.totalArea += size;
        area.sumAreaX += (Number(attrs.x ?? 0) + w * 0.5) * size;
        area.sumAreaY += (Number(attrs.y ?? 0) + h * 0.5) * size;
      }
    }
  }
  if (area.totalArea <= 0) {
    areaCentroidCache.set(icon, null);
    return undefined;
  }
  const x = quantizeNudge((VIEWBOX_CENTER - area.sumAreaX / area.totalArea) * SCALE);
  const y = quantizeNudge((VIEWBOX_CENTER - area.sumAreaY / area.totalArea) * SCALE);
  const offset: IconOpticalOffset | null =
    x === 0 && y === 0 ? null : { ...(x !== 0 ? { x } : {}), ...(y !== 0 ? { y } : {}) };
  areaCentroidCache.set(icon, offset);
  return offset ?? undefined;
}
