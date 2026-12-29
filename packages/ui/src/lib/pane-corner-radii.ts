/**
 * Bottom corner radii (CSS px) a native view needs to stay inside the rounded pane it sits in.
 * A corner that is not at the pane's own corner stays square.
 */
export function resolvePaneCornerRadii(slot: Element, rect: DOMRect): { bl: number; br: number } {
  const paneEl = slot.closest('[data-right-pane-id]');
  const groupEl = slot.closest('[data-right-pane-group="true"]');
  const candidates = [paneEl, groupEl].filter((el): el is HTMLElement => el instanceof HTMLElement);
  if (candidates.length === 0 || typeof getComputedStyle !== 'function') {
    return { bl: 0, br: 0 };
  }
  let bl = 0;
  let br = 0;
  for (const el of candidates) {
    const box = el.getBoundingClientRect();
    if (Math.abs(box.bottom - rect.bottom) > 6) {
      continue;
    }
    const cs = getComputedStyle(el);
    if (Math.abs(rect.left - box.left) <= 6) {
      bl = Math.max(
        bl,
        Math.max(0, Math.round((Number.parseFloat(cs.borderBottomLeftRadius) || 0) - 1)),
      );
    }
    if (Math.abs(box.right - rect.right) <= 6) {
      br = Math.max(
        br,
        Math.max(0, Math.round((Number.parseFloat(cs.borderBottomRightRadius) || 0) - 1)),
      );
    }
  }
  return { bl, br };
}
