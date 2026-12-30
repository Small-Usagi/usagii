import type { JSX } from '@solidjs/web';

/**
 * The rows stack in normal flow, under an empty space as tall as the rows that are not drawn. So a height
 * that is still a guess can only misplace the block as a whole: rows never cover each other or the tail.
 */
export function buildVirtualTrackStyle(
  totalSize: number,
  start: number,
  gap: number,
): JSX.CSSProperties {
  return {
    display: 'flex',
    'flex-direction': 'column',
    gap: `${gap}px`,
    width: '100%',
    'min-height': `${totalSize}px`,
    'padding-top': `${start}px`,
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
