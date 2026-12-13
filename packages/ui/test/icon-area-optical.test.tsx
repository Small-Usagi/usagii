import { describe, expect, test } from 'bun:test';
import { ArchiveIcon, ComputerTerminal01Icon, LaptopIcon } from '@hugeicons/core-free-icons';
import {
  computeAreaOpticalOffset,
  computeOpticalOffset,
} from '../src/primitives/icon/optical-centroid';

describe('area-weighted optical centring', () => {
  test('stroke-length centring pulls the archive and laptop glyphs apart', () => {
    expect(computeOpticalOffset(ArchiveIcon)?.y).toBe(1.25);
    expect(computeOpticalOffset(LaptopIcon)?.y).toBe(-1);
  });

  test('area weighting keeps them within a quarter pixel of each other', () => {
    const archive = computeAreaOpticalOffset(ArchiveIcon)?.y ?? 0;
    const laptop = computeAreaOpticalOffset(LaptopIcon)?.y ?? 0;
    const terminal = computeAreaOpticalOffset(ComputerTerminal01Icon)?.y ?? 0;
    expect(archive).toBe(0.25);
    expect(laptop).toBe(0);
    expect(terminal).toBe(0);
  });

  test('a glyph with no closed shape gets no area nudge', () => {
    const line = [['path', { d: 'M4 12H20' }]] as const;
    expect(computeAreaOpticalOffset(line)).toBeUndefined();
  });

  test('two closed subpaths in one path weigh the same as two paths', () => {
    const joined = [['path', { d: 'M12 12L22 12L12 16ZM12 12L12 2L8 12Z' }]] as const;
    const split = [
      ['path', { d: 'M12 12L22 12L12 16Z' }],
      ['path', { d: 'M12 12L12 2L8 12Z' }],
    ] as const;
    expect(computeAreaOpticalOffset(split)).toEqual({ x: -0.75, y: 0.75 });
    expect(computeAreaOpticalOffset(joined)).toEqual(computeAreaOpticalOffset(split));
  });
});
