/**
 * Pure proportional column-weight math for unified docked workspace columns (`[MainColumn, ...RightColumns]`).
 *
 * Invariants:
 * - Docked columns sum to `1.0` (`length` in `1..3`: 1 Main + up to 2 horizontal Right columns).
 * - Main column clamps to `MAIN_COLUMN_MIN_WIDTH_PX = 380`; each Right column clamps to `RIGHT_COLUMN_MIN_WIDTH_PX = 260`.
 * - Adding a 2nd or 3rd column scales Main AND existing Right columns proportionally down; removing a column
 *   re-normalizes remaining columns proportionally back to `1.0`.
 */

export const MAIN_COLUMN_MIN_WIDTH_PX = 380 as const;
export const RIGHT_COLUMN_MIN_WIDTH_PX = 260 as const;
export const MAX_DOCKED_COLUMNS = 3 as const;

const MIN_WEIGHT_FLOOR = 0.05;

function roundWeight(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/** Normalizes any positive finite weight array so all entries sum to `1.0`. */
export function normalizeColumnWeights(weights: readonly number[]): number[] {
  if (weights.length === 0) return [1];
  const clamped = weights
    .slice(0, MAX_DOCKED_COLUMNS)
    .map((w) => (Number.isFinite(w) && w > 0 ? Math.max(MIN_WEIGHT_FLOOR, w) : 1));
  const total = clamped.reduce((sum, w) => sum + w, 0);
  if (total <= 0) {
    const equal = 1 / clamped.length;
    return clamped.map(() => equal);
  }
  const normalized = clamped.map((w) => roundWeight(w / total));
  // Absorb any rounding drift into the last column so the sum is exact.
  const sumExceptLast = normalized.slice(0, -1).reduce((acc, w) => acc + w, 0);
  const lastIdx = normalized.length - 1;
  normalized[lastIdx] = roundWeight(Math.max(MIN_WEIGHT_FLOOR, 1 - sumExceptLast));
  return normalized;
}

/**
 * Computes minimum normalized weight fractions for each column given a stage width in CSS pixels.
 * When the stage is narrower than the sum of min-widths, scales the minimums proportionally so they sum to 1.0.
 */
export function resolveColumnMinShares(count: number, stageWidthPx?: number): number[] {
  const n = Math.max(1, Math.min(MAX_DOCKED_COLUMNS, count));
  if (n === 1) return [1];
  if (!stageWidthPx || !Number.isFinite(stageWidthPx) || stageWidthPx <= 0) {
    return Array.from({ length: n }, (_, idx) => (idx === 0 ? 0.25 : 0.18));
  }
  const rawPx = Array.from({ length: n }, (_, idx) =>
    idx === 0 ? MAIN_COLUMN_MIN_WIDTH_PX : RIGHT_COLUMN_MIN_WIDTH_PX,
  );
  const sumPx = rawPx.reduce((a, b) => a + b, 0);
  if (sumPx >= stageWidthPx) {
    return rawPx.map((px) => px / sumPx);
  }
  return rawPx.map((px) => px / stageWidthPx);
}

/** Clamps a weight vector to respect Main (380px) and Right (260px) minimum widths while summing to `1.0`. */
export function clampColumnWeightsToMinWidths(
  weights: readonly number[],
  stageWidthPx?: number,
): number[] {
  const normalized = normalizeColumnWeights(weights);
  if (normalized.length <= 1) return [1];
  const mins = resolveColumnMinShares(normalized.length, stageWidthPx);
  const minSum = mins.reduce((a, b) => a + b, 0);
  if (minSum >= 1) {
    return normalizeColumnWeights(mins);
  }

  // Water-filling clamp: lock columns below their minimum, redistribute deficit across columns above minimum.
  const result = [...normalized];
  for (let pass = 0; pass < result.length; pass += 1) {
    let deficit = 0;
    let slack = 0;
    for (let i = 0; i < result.length; i += 1) {
      const min = mins[i] ?? MIN_WEIGHT_FLOOR;
      const cur = result[i] ?? min;
      if (cur < min) {
        deficit += min - cur;
        result[i] = min;
      } else {
        slack += cur - min;
      }
    }
    if (deficit <= 1e-6 || slack <= 1e-6) break;
    const ratio = Math.min(1, deficit / slack);
    for (let i = 0; i < result.length; i += 1) {
      const min = mins[i] ?? MIN_WEIGHT_FLOOR;
      const cur = result[i] ?? min;
      if (cur > min) {
        result[i] = cur - (cur - min) * ratio;
      }
    }
  }
  return normalizeColumnWeights(result);
}

/**
 * Spawns a new docked column (up to `MAX_DOCKED_COLUMNS = 3`), scaling Main AND all existing right columns
 * down proportionally so all columns sum to `1.0`, then clamping to minimum widths if `stageWidthPx` is given.
 */
export function addColumnWeight(
  weights: readonly number[],
  options?: { readonly newShare?: number; readonly stageWidthPx?: number },
): number[] {
  const current = normalizeColumnWeights(weights);
  if (current.length >= MAX_DOCKED_COLUMNS) {
    return clampColumnWeightsToMinWidths(current, options?.stageWidthPx);
  }
  const nextCount = current.length + 1;
  const requestedShare =
    options?.newShare !== undefined && Number.isFinite(options.newShare)
      ? Math.min(0.6, Math.max(0.15, options.newShare))
      : 1 / nextCount;
  const scale = 1 - requestedShare;
  const scaled = current.map((w) => w * scale);
  return clampColumnWeightsToMinWidths([...scaled, requestedShare], options?.stageWidthPx);
}

/**
 * Removes the docked column at `removeIndex` (index 0 / Main is never removed when it is the last column)
 * and re-normalizes the remaining columns proportionally back to `1.0`.
 */
export function removeColumnWeight(
  weights: readonly number[],
  removeIndex: number,
  stageWidthPx?: number,
): number[] {
  const current = normalizeColumnWeights(weights);
  if (current.length <= 1) return [1];
  if (removeIndex < 0 || removeIndex >= current.length) return current;
  const remaining = current.filter((_, idx) => idx !== removeIndex);
  if (remaining.length === 0) return [1];
  return clampColumnWeightsToMinWidths(remaining, stageWidthPx);
}

/**
 * Resizes the boundary between column `dividerIndex` and `dividerIndex + 1`, keeping all other columns
 * untouched and clamping both adjacent columns to their minimum width constraints.
 */
export function resizeAdjacentColumns(
  weights: readonly number[],
  dividerIndex: number,
  nextLeftWeight: number,
  stageWidthPx?: number,
): number[] {
  const current = normalizeColumnWeights(weights);
  if (dividerIndex < 0 || dividerIndex >= current.length - 1) return current;
  const mins = resolveColumnMinShares(current.length, stageWidthPx);
  const leftMin = mins[dividerIndex] ?? MIN_WEIGHT_FLOOR;
  const rightMin = mins[dividerIndex + 1] ?? MIN_WEIGHT_FLOOR;
  const pairSum = (current[dividerIndex] ?? 0) + (current[dividerIndex + 1] ?? 0);
  if (pairSum <= leftMin + rightMin) return current;

  const clampedLeft = Math.min(pairSum - rightMin, Math.max(leftMin, nextLeftWeight));
  const clampedRight = pairSum - clampedLeft;
  const next = [...current];
  next[dividerIndex] = clampedLeft;
  next[dividerIndex + 1] = clampedRight;
  return normalizeColumnWeights(next);
}

/**
 * Resizes the Main column (index 0) against the whole right group: Main clamps between its own minimum and
 * `1 - sum(right minimums)`, and the right columns share the rest in their current proportions, so the primary
 * divider can travel as far as every right column allows (not just the first one).
 */
export function resizeMainColumn(
  weights: readonly number[],
  nextMainWeight: number,
  stageWidthPx?: number,
): number[] {
  const current = normalizeColumnWeights(weights);
  if (current.length <= 1) return current;
  const mins = resolveColumnMinShares(current.length, stageWidthPx);
  const mainMin = mins[0] ?? MIN_WEIGHT_FLOOR;
  const rightMinSum = mins.slice(1).reduce((sum, w) => sum + w, 0);
  if (mainMin + rightMinSum >= 1) return current;
  const target = Number.isFinite(nextMainWeight) ? nextMainWeight : (current[0] ?? mainMin);
  const main = Math.min(1 - rightMinSum, Math.max(mainMin, target));
  const rightTotal = current.slice(1).reduce((sum, w) => sum + w, 0);
  const rightShare = 1 - main;
  const right = current
    .slice(1)
    .map((w) =>
      rightTotal > 0 ? (w / rightTotal) * rightShare : rightShare / (current.length - 1),
    );
  return clampColumnWeightsToMinWidths([main, ...right], stageWidthPx);
}
