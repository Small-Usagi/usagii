import { describe, expect, test } from 'bun:test';
import { dropdownFromTrigger } from '../src/primitives/motion/bloom';

describe('dropdownFromTrigger', () => {
  const surface = { left: 100, top: 140, width: 380, height: 300 };

  test('a surface below its trigger grows down from its top edge, at full width', () => {
    const trigger = { left: 360, top: 100, width: 120, height: 28 };
    const { from, to } = dropdownFromTrigger(trigger, surface);
    expect(from.height).toBe('28px');
    expect(from.transform).toBe('translateY(0px)');
    // Its content starts a little above where it rests, drifting down with the box.
    expect(from.content).toBe('translateY(-6px)');
    expect(to).toEqual({
      height: '300px',
      transform: 'translateY(0px)',
      content: 'translateY(0px)',
    });
    expect('width' in from).toBe(false);
  });

  test('a surface above its trigger grows up from its bottom edge', () => {
    const trigger = { left: 100, top: 460, width: 80, height: 24 };
    const { from } = dropdownFromTrigger(trigger, surface);
    // The box sits on its bottom edge; its content stays put under the moving box.
    expect(from.transform).toBe('translateY(276px)');
    expect(from.content).toBe('translateY(-270px)');
  });
});
