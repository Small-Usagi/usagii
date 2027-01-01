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

test('opening a long work list paints a screen of rows first, then the rest', async () => {
  const frames: FrameRequestCallback[] = [];
  const original = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    frames.push(cb);
    return frames.length;
  }) as typeof requestAnimationFrame;
  try {
    const rows: WorkRow[] = Array.from({ length: 120 }, (_, i) => ({
      kind: 'step',
      step: step(`f${i}`),
    }));
    const view = render(() => <WorkRows rows={rows} now={0} />);
    flush();
    const first = view.container.querySelectorAll('.ura-tool-row').length;
    expect(first).toBeLessThanOrEqual(32);
    expect(first).toBeGreaterThan(0);
    while (frames.length > 0) {
      const batch = frames.splice(0, frames.length);
      for (const frame of batch) frame(0);
      flush();
    }
    expect(view.container.querySelectorAll('.ura-tool-row')).toHaveLength(120);
    expect(view.container.textContent).toContain('f119.ts');
  } finally {
    globalThis.requestAnimationFrame = original;
  }
});
