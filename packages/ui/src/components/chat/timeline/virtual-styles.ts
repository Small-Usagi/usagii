import type { JSX } from '@solidjs/web';
import { VIRTUAL_ROW_GAP } from './virtual-viewport';

/**
 * The rows stack in normal flow, under an empty space as tall as the rows that are not drawn. So a height
 * that is still a guess can only misplace the block as a whole: rows never cover each other or the tail.
 */
export function buildVirtualTrackStyle(rows: {
  readonly getTotalSize: () => number;
  readonly getVirtualItems: () => readonly { readonly start: number }[];
}): JSX.CSSProperties {
  return {
    display: 'flex',
    'flex-direction': 'column',
    gap: `${VIRTUAL_ROW_GAP}px`,
    width: '100%',
    'min-height': `${rows.getTotalSize()}px`,
    'padding-top': `${rows.getVirtualItems()[0]?.start ?? 0}px`,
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
