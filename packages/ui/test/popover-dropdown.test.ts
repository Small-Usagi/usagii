import { describe, expect, test } from 'bun:test';
import { dropdownFromTrigger } from '../src/primitives/motion/bloom';

describe('dropdownFromTrigger', () => {
  const surface = { left: 100, top: 140, width: 380, height: 300 };

  test('a surface right-aligned under its trigger unrolls from its top right corner', () => {
    const trigger = { left: 360, top: 100, width: 120, height: 28 };
    const { from, to } = dropdownFromTrigger(trigger, surface);
    expect(from.width).toBe('120px');
    expect(from.height).toBe('28px');
    // Held at the right edge: as the box widens, the offset shrinks by the same amount.
    expect(from.transform).toBe('translate(260px, 0px)');
    expect(to).toEqual({ width: '380px', height: '300px', transform: 'translate(0px, 0px)' });
  });

  test('a surface left-aligned above its trigger unrolls from its bottom left corner', () => {
    const trigger = { left: 100, top: 460, width: 80, height: 24 };
    const { from } = dropdownFromTrigger(trigger, surface);
    expect(from.transform).toBe('translate(0px, 276px)');
  });
});
