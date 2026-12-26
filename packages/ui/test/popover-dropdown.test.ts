import { describe, expect, test } from 'bun:test';
import { dropdownFromTrigger } from '../src/primitives/motion/bloom';

describe('dropdownFromTrigger', () => {
  const surface = { left: 100, top: 140, width: 380, height: 300 };

  test('below a right-aligned trigger it springs open from its top right corner', () => {
    const trigger = { left: 360, top: 100, width: 120, height: 28 };
    const { fromRight, fromBottom, from, to } = dropdownFromTrigger(trigger, surface);
    expect([fromRight, fromBottom]).toEqual([true, false]);
    // Only the size moves; the corner's edges stay where they rest.
    expect(from).toEqual({ width: '190px', height: '45px' });
    expect(to).toEqual({ width: '380px', height: '300px' });
  });

  test('above a left-aligned trigger it springs open from its bottom left corner', () => {
    const trigger = { left: 100, top: 460, width: 80, height: 24 };
    const { fromRight, fromBottom } = dropdownFromTrigger(trigger, surface);
    expect([fromRight, fromBottom]).toEqual([false, true]);
  });
});
