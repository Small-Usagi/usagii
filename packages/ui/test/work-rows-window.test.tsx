import './setup-dom';
import { afterEach, expect, test } from 'bun:test';
import { cleanup, render } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import type { ThinkingStep } from '../src/components/chat/thinking/thinking-steps';
import type { WorkRow } from '../src/components/chat/thinking/turn-blocks';
import { WorkRows } from '../src/components/chat/thinking/WorkRows';

afterEach(cleanup);

const step = (id: string): ThinkingStep => ({
  id,
  kind: 'read',
  state: 'past',
  failed: false,
  action: 'read',
  target: `${id}.ts`,
  filePath: `src/${id}.ts`,
  chips: [{ label: `${id}.ts`, detail: `src/${id}.ts` }],
});

const rows = (count: number): WorkRow[] =>
  Array.from({ length: count }, (_, i) => ({ kind: 'step', step: step(`f${i}`) }));

/** One screen, matching `OPEN_BATCH` in WorkRows. */
const SCREEN = 16;

function box(top: number, height: number, width = 8): DOMRect {
  return {
    top,
    left: 0,
    right: width,
    bottom: top + height,
    width,
    height,
    x: 0,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

function installRects(tailTop: () => number): () => void {
  const original = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function rect() {
    if (this.classList.contains('ura-tool-group-tail')) return box(tailTop(), 1);
    if (this === document.documentElement) return box(0, 600, 800);
    return box(0, 0, 0);
  };
  return () => {
    HTMLElement.prototype.getBoundingClientRect = original;
  };
}

test('opening a long work list builds one screen, and leaves the rest until it is near', () => {
  let top = 4000;
  const restore = installRects(() => top);
  const frames: FrameRequestCallback[] = [];
  const original = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    frames.push(cb);
    return frames.length;
  }) as typeof requestAnimationFrame;
  try {
    const view = render(() => <WorkRows rows={rows(120)} now={0} />);
    flush();
    while (frames.length > 0) {
      const batch = frames.splice(0, frames.length);
      for (const frame of batch) frame(0);
      flush();
    }
    expect(view.container.querySelectorAll('.ura-tool-row')).toHaveLength(SCREEN);
    expect(view.container.textContent).toContain('f0.ts');
    expect(view.container.textContent).not.toContain('f119.ts');

    document.documentElement.dispatchEvent(new Event('scroll'));
    flush();
    expect(view.container.querySelectorAll('.ura-tool-row')).toHaveLength(SCREEN);

    top = 40;
    document.documentElement.dispatchEvent(new Event('scroll'));
    flush();
    while (frames.length > 0) {
      const batch = frames.splice(0, frames.length);
      for (const frame of batch) frame(0);
      flush();
    }
    expect(view.container.querySelectorAll('.ura-tool-row')).toHaveLength(120);
    expect(view.container.textContent).toContain('f119.ts');
  } finally {
    globalThis.requestAnimationFrame = original;
    restore();
  }
});

test('one screen of a long list is built, not every row', () => {
  const frames: FrameRequestCallback[] = [];
  const original = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    frames.push(cb);
    return frames.length;
  }) as typeof requestAnimationFrame;
  const drain = (): void => {
    while (frames.length > 0) {
      const batch = frames.splice(0, frames.length);
      for (const frame of batch) frame(0);
      flush();
    }
  };
  const open = (top: number): number => {
    const restore = installRects(() => top);
    const view = render(() => <WorkRows rows={rows(400)} now={0} />);
    flush();
    drain();
    const nodes = view.container.querySelectorAll('.ura-tool-row').length;
    cleanup();
    restore();
    return nodes;
  };
  try {
    expect(open(4000)).toBe(SCREEN);
    expect(open(40)).toBe(400);
  } finally {
    globalThis.requestAnimationFrame = original;
  }
});

test('a short work list still shows every row', () => {
  const view = render(() => <WorkRows rows={rows(3)} now={0} />);
  flush();
  expect(view.container.querySelectorAll('.ura-tool-row')).toHaveLength(3);
  expect(view.container.querySelector('.ura-tool-group-tail')).toBeNull();
});
