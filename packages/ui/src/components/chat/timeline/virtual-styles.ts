import type { JSX } from '@solidjs/web';
import { VIRTUAL_ROW_GAP } from './virtual-viewport';

/**
 * The rows stack in normal flow, between two empty spaces as tall as the rows that are not drawn. So a height
 * that is still a guess can only misplace the block as a whole: rows never cover each other or the tail.
 * The track has no height of its own: rows are not measured while something folds, and what comes after the
 * last row has to move along with the fold, not jump once it is over.
 */
export function buildVirtualTrackStyle(rows: {
  readonly getTotalSize: () => number;
  readonly getVirtualItems: () => readonly { readonly start: number; readonly end: number }[];
}): JSX.CSSProperties {
  const drawn = rows.getVirtualItems();
  return {
    display: 'flex',
    'flex-direction': 'column',
    gap: `${VIRTUAL_ROW_GAP}px`,
    width: '100%',
    'padding-top': `${drawn[0]?.start ?? 0}px`,
    'padding-bottom': `${Math.max(0, rows.getTotalSize() - (drawn.at(-1)?.end ?? 0))}px`,
    'box-sizing': 'border-box',
    // The virtualizer corrects the scroll position itself.
    'overflow-anchor': 'none',
  };
}

export const VIRTUAL_ROW_STYLE: JSX.CSSProperties = {
  flex: 'none',
  position: 'relative',
  width: '100%',
};
