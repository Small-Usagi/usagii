import type { JSX } from '@solidjs/web';

export function buildVirtualTrackStyle(totalSize: number): JSX.CSSProperties {
  return {
    position: 'relative',
    width: '100%',
    height: `${totalSize}px`,
  };
}

export function buildVirtualRowStyle(start: number): JSX.CSSProperties {
  return {
    position: 'absolute',
    top: '0',
    left: '0',
    width: '100%',
    transform: `translateY(${start}px)`,
  };
}
