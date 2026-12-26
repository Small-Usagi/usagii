import { describe, expect, test } from 'bun:test';
import { dropdownFromTrigger } from '../src/primitives/motion/bloom';

describe('dropdownFromTrigger', () => {
  const surface = { left: 100, top: 140, width: 380, height: 300 };

  test('below a right-aligned trigger it springs open from its top right corner', () => {
    const trigger = { left: 360, top: 100, width: 120, height: 28 };
    const { from, to } = dropdownFromTrigger(trigger, surface);
    expect(from.width).toBe('190px');
    expect(from.height).toBe('45px');
    // Held at the right edge, and the content held still against the moving box.
    expect(from.transform).toBe('translate(190px, 0px)');
    expect(from.content).toBe('translate(-190px, 0px)');
    expect(to).toEqual({
      width: '380px',
      height: '300px',
      transform: 'translate(0px, 0px)',
      content: 'translate(0px, 0px)',
    });
  });

  test('above a left-aligned trigger it springs open from its bottom left corner', () => {
    const trigger = { left: 100, top: 460, width: 80, height: 24 };
    const { from } = dropdownFromTrigger(trigger, surface);
    expect(from.transform).toBe('translate(0px, 255px)');
    expect(from.content).toBe('translate(0px, -255px)');
  });
});
