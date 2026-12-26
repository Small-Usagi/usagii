import { describe, expect, test } from 'bun:test';
import { dropdownFadeFrames, dropdownFromTrigger } from '../src/primitives/motion/bloom';

describe('dropdownFromTrigger', () => {
  const surface = { left: 100, top: 140, width: 380, height: 300 };

  test('below a right-aligned trigger it unrolls from the trigger width and top right corner', () => {
    const trigger = { left: 360, top: 100, width: 120, height: 28 };
    const { fromRight, fromBottom, from, to } = dropdownFromTrigger(trigger, surface);
    expect([fromRight, fromBottom]).toEqual([true, false]);
    // Width starts at the trigger's own width and height at a thin 8% sliver.
    expect(from).toEqual({ width: '120px', height: '24px' });
    expect(to).toEqual({ width: '380px', height: '300px' });
  });

  test('clamps starting width to the surface width when the trigger is wider', () => {
    const trigger = { left: 80, top: 100, width: 420, height: 28 };
    const { from } = dropdownFromTrigger(trigger, surface);
    expect(from.width).toBe('380px');
  });

  test('above a left-aligned trigger it unrolls from its bottom left corner', () => {
    const trigger = { left: 100, top: 460, width: 80, height: 24 };
    const { fromRight, fromBottom } = dropdownFromTrigger(trigger, surface);
    expect([fromRight, fromBottom]).toEqual([false, true]);
  });
});

describe('dropdownFadeFrames', () => {
  test('open fades in quickly during the first half and holds at 1', () => {
    const frames = dropdownFadeFrames(17, true);
    expect(frames[0]).toBe(0);
    expect(frames[Math.floor(frames.length / 2)]).toBe(1);
    expect(frames.at(-1)).toBe(1);
  });

  test('close stays visible while folding starts and reaches 0 only on the last frame', () => {
    const frames = dropdownFadeFrames(13, false);
    expect(frames[0]).toBe(1);
    expect(frames[3]).toBe(1);
    expect(frames.at(-2)).toBeGreaterThan(0);
    expect(frames.at(-1)).toBe(0);
  });
});

describe('sampleSpringPixels', () => {
  test('steps toward rest in whole pixels and stops exactly there, without overshoot', async () => {
    const { sampleSpringPixels } = await import('../src/primitives/motion/springs');
    const frames = sampleSpringPixels('popover', 190, 380.47, { bounce: 0 });
    expect(frames[0]).toBe(190);
    expect(frames.at(-1)).toBe(380.47);
    for (let i = 1; i < frames.length; i += 1) {
      const step = frames[i] ?? 0;
      expect(step).toBeGreaterThanOrEqual(frames[i - 1] ?? 0);
      expect(step).toBeLessThanOrEqual(380.47);
      expect(Number.isInteger(Math.round((step - 380.47) * 1000) / 1000)).toBe(true);
    }
    // No frames are spent resting at the end.
    expect(frames.at(-2)).not.toBe(380.47);
  });

  test('honors a shorter visualDuration override', async () => {
    const { sampleSpringPixels } = await import('../src/primitives/motion/springs');
    const slow = sampleSpringPixels('popover', 120, 380, { bounce: 0 });
    const fast = sampleSpringPixels('popover', 120, 380, { bounce: 0, visualDuration: 0.13 });
    expect(fast.length).toBeLessThan(slow.length);
    expect(fast.at(-1)).toBe(380);
  });
});
