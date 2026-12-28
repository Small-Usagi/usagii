import { describe, expect, test } from 'bun:test';
import {
  CAPTURE_TIMEOUT_MS,
  PRESENT_DRAWS,
  SwapStateMachine,
} from '../src/primitives/webview-surface/swap-state';

function createHarness() {
  const events: string[] = [];
  let rafSeq = 1;
  const rafQueue = new Map<number, () => void>();
  let timerSeq = 1;
  const timerQueue = new Map<number, { cb: () => void; ms: number }>();

  const machine = new SwapStateMachine({
    lendKeys: () => events.push('lendKeys'),
    requestCapture: (gen) => events.push(`capture:${gen}`),
    setNativeVisible: (visible, gen) => events.push(`native:${visible ? 'show' : 'hide'}:${gen}`),
    setCanvasVisible: (visible) => events.push(`canvas:${visible ? 'show' : 'hide'}`),
    clearCanvas: () => events.push('canvas:clear'),
    now: () => 1000,
    scheduleRaf: (cb) => {
      const id = rafSeq++;
      rafQueue.set(id, cb);
      return id;
    },
    cancelRaf: (id) => {
      rafQueue.delete(id);
    },
    setTimer: (cb, ms) => {
      const id = timerSeq++;
      timerQueue.set(id, { cb, ms });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimer: (id) => {
      timerQueue.delete(id as unknown as number);
    },
  });

  const flushOneRaf = () => {
    const first = rafQueue.entries().next().value as [number, () => void] | undefined;
    if (!first) return false;
    rafQueue.delete(first[0]);
    first[1]();
    return true;
  };

  const fireNextTimer = () => {
    const first = timerQueue.entries().next().value as
      | [number, { cb: () => void; ms: number }]
      | undefined;
    if (!first) return null;
    timerQueue.delete(first[0]);
    first[1].cb();
    return first[1].ms;
  };

  return { machine, events, flushOneRaf, fireNextTimer, rafQueue, timerQueue };
}

describe('SwapStateMachine', () => {
  test('enforces 2-rAF barrier before put_IsVisible(false) and after put_IsVisible(true)', () => {
    const { machine, events, flushOneRaf } = createHarness();
    expect(machine.state.kind).toBe('idle');

    // 0 -> 1: lends keys and requests capture while keeping WebView2 visible.
    machine.addParkReason('modal:settings');
    expect(machine.state).toEqual({ kind: 'asked', gen: 1, startedAt: 1000 });
    expect(events).toEqual(['lendKeys', 'capture:1']);

    // Capture arrives -> canvas shows -> Drawing with 2 rAFs left; native still visible!
    machine.onCaptureReady(1);
    expect(machine.state).toEqual({ kind: 'drawing', gen: 1, drawsLeft: PRESENT_DRAWS });
    expect(events).toEqual(['lendKeys', 'capture:1', 'canvas:show']);

    // First rAF -> drawsLeft = 1, still not hidden.
    expect(flushOneRaf()).toBe(true);
    expect(machine.state).toEqual({ kind: 'drawing', gen: 1, drawsLeft: 1 });
    expect(events).not.toContain('native:hide:1');

    // Second rAF -> Parked + native hidden!
    expect(flushOneRaf()).toBe(true);
    expect(machine.state).toEqual({ kind: 'parked', gen: 1 });
    expect(events).toEqual(['lendKeys', 'capture:1', 'canvas:show', 'native:hide:1']);

    // 1 -> 0: calls put_IsVisible(true) FIRST, then waits 2 rAFs before hiding & clearing canvas.
    machine.removeParkReason('modal:settings');
    expect(machine.state).toEqual({ kind: 'restoring', gen: 2, drawsLeft: PRESENT_DRAWS });
    expect(events.at(-1)).toBe('native:show:2');
    expect(events).not.toContain('canvas:hide');

    // First restore rAF -> still restoring.
    expect(flushOneRaf()).toBe(true);
    expect(machine.state).toEqual({ kind: 'restoring', gen: 2, drawsLeft: 1 });
    expect(events).not.toContain('canvas:hide');

    // Second restore rAF -> canvas hidden & cleared, state Idle.
    expect(flushOneRaf()).toBe(true);
    expect(machine.state).toEqual({ kind: 'idle' });
    expect(events.slice(-2)).toEqual(['canvas:hide', 'canvas:clear']);
  });

  test('300ms capture timeout failsafe parks WebView2 immediately so overlays never hang', () => {
    const { machine, events, fireNextTimer } = createHarness();
    machine.addParkReason('menu:more-options');
    expect(machine.state.kind).toBe('asked');

    const firedMs = fireNextTimer();
    expect(firedMs).toBe(CAPTURE_TIMEOUT_MS);
    expect(machine.state).toEqual({ kind: 'parked', gen: 1 });
    expect(events).toEqual(['lendKeys', 'capture:1', 'native:hide:1']);
  });

  test('discards stale gen completions after rapid spam-clicks', () => {
    const { machine, events, flushOneRaf } = createHarness();

    // Open (gen 1) -> immediately close before capture finishes (gen 2, idle) -> reopen (gen 3).
    machine.addParkReason('menu:more-options');
    machine.removeParkReason('menu:more-options');
    expect(machine.state.kind).toBe('idle');

    machine.addParkReason('menu:more-options');
    expect(machine.state).toEqual({ kind: 'asked', gen: 3, startedAt: 1000 });

    // Stale gen 1 capture arrives late -> must be discarded!
    machine.onCaptureReady(1);
    expect(machine.state).toEqual({ kind: 'asked', gen: 3, startedAt: 1000 });
    expect(events).not.toContain('canvas:show');

    // Current gen 3 capture arrives -> proceeds cleanly.
    machine.onCaptureReady(3);
    expect(machine.state).toEqual({ kind: 'drawing', gen: 3, drawsLeft: 2 });
    flushOneRaf();
    flushOneRaf();
    expect(machine.state).toEqual({ kind: 'parked', gen: 3 });
  });

  test('nested park reasons reuse active snapshot and skip duplicate captures', () => {
    const { machine, events, flushOneRaf } = createHarness();

    machine.addParkReason('modal:settings');
    machine.onCaptureReady(1);
    flushOneRaf();
    flushOneRaf();
    expect(machine.state).toEqual({ kind: 'parked', gen: 1 });

    // Second nested overlay opens -> NO second capture!
    machine.addParkReason('modal:confirm');
    expect(machine.reasonCount).toBe(2);
    expect(events.filter((e) => e.startsWith('capture:'))).toHaveLength(1);

    // Closing inner overlay keeps surface parked.
    machine.removeParkReason('modal:confirm');
    expect(machine.state).toEqual({ kind: 'parked', gen: 1 });
    expect(events).not.toContain('native:show:2');

    // Closing outer overlay restores.
    machine.removeParkReason('modal:settings');
    expect(machine.state.kind).toBe('restoring');
  });

  test('dispose clears all reasons and restores native visibility', () => {
    const { machine, events, flushOneRaf } = createHarness();
    machine.addParkReason('modal:settings');
    machine.onCaptureReady(1);
    flushOneRaf();
    flushOneRaf();
    expect(machine.state.kind).toBe('parked');

    machine.dispose();
    expect(machine.state.kind).toBe('idle');
    expect(machine.reasonCount).toBe(0);
    expect(events.at(-3)).toBe('native:show:2');
    expect(events.at(-2)).toBe('canvas:hide');
    expect(events.at(-1)).toBe('canvas:clear');
  });

  test('restart captures and hides the view that took the place of the parked one', () => {
    const { machine, events, flushOneRaf } = createHarness();
    machine.restart();
    expect(events).toEqual([]);

    machine.addParkReason('modal');
    machine.onCaptureReady(1);
    while (flushOneRaf()) {}
    expect(machine.state.kind).toBe('parked');
    events.length = 0;

    machine.restart();
    expect(events).toEqual(['canvas:hide', 'lendKeys', 'capture:2']);
    machine.onCaptureReady(1);
    expect(machine.state.kind).toBe('asked');
    machine.onCaptureFailed(2);
    expect(events.at(-1)).toBe('native:hide:2');
    machine.removeParkReason('modal');
    expect(events.at(-1)).toBe('native:show:3');
  });
});
