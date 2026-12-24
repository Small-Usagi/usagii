import type { BrowserAnnotationAttachment } from '@usagii/shared';

/** Space kept around the mark, and the narrowest slice shown, in page pixels. */
const MARGIN = 24;
const MIN_WIDTH = 320;

/**
 * The part of a screenshot that shows the mark in a frame of the given aspect (width / height), as a
 * CSS `inset()` for `object-view-box`. A mark taller than that part is shown from its top.
 */
export function annotationCloseUp(
  { region, viewport }: Pick<BrowserAnnotationAttachment, 'region' | 'viewport'>,
  aspect: number,
): string {
  const clamp = (value: number, max: number): number => Math.max(0, Math.min(value, max));
  const width = Math.min(
    viewport.width,
    Math.max(MIN_WIDTH, region.width + MARGIN * 2, (region.height + MARGIN * 2) * aspect),
  );
  const height = Math.min(viewport.height, width / aspect);
  const x = clamp(region.x + region.width / 2 - width / 2, viewport.width - width);
  const top =
    region.height + MARGIN * 2 > height
      ? region.y - MARGIN
      : region.y + region.height / 2 - height / 2;
  const y = clamp(top, viewport.height - height);
  const percent = (part: number, whole: number): string => `${((part / whole) * 100).toFixed(2)}%`;
  return `inset(${[
    percent(y, viewport.height),
    percent(viewport.width - x - width, viewport.width),
    percent(viewport.height - y - height, viewport.height),
    percent(x, viewport.width),
  ].join(' ')})`;
}
