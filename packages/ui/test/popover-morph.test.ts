import { describe, expect, test } from 'bun:test';
import { morphFromTrigger } from '../src/primitives/motion/bloom';

describe('morphFromTrigger', () => {
  const surface = { left: 100, top: 140, width: 380, height: 300 };

  test('a surface below its trigger starts as a pill over the trigger', () => {
    const trigger = { left: 360, top: 100, width: 120, height: 28 };
    const { from, to } = morphFromTrigger(trigger, surface, '14px');
    // A 28px band at the surface's top, spanning the trigger, slid up onto it.
    expect(from.clipPath).toBe('inset(0px 0px 272px 260px round 14px)');
    expect(from.transform).toBe('translateY(-40px)');
    expect(to.clipPath).toBe('inset(0px 0px 0px 0px round 14px)');
    expect(to.transform).toBe('translateY(0px)');
  });

  test('a surface above its trigger starts from its bottom edge', () => {
    const trigger = { left: 100, top: 460, width: 80, height: 24 };
    const { from } = morphFromTrigger(trigger, surface, '14px');
    expect(from.clipPath).toBe('inset(276px 300px 0px 0px round 12px)');
    expect(from.transform).toBe('translateY(44px)');
  });
});
