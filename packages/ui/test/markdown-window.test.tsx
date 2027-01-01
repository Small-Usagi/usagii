import './setup-dom';
import { afterEach, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import { ThinkingBlock } from '../src/components/chat/thinking/ThinkingBlock';
import type { WorkRow } from '../src/components/chat/thinking/turn-blocks';
import { WorkRows } from '../src/components/chat/thinking/WorkRows';
import type { HydratedActivity } from '../src/lib/chat-session';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';
import { MarkdownStream } from '../src/primitives/markdown';

afterEach(cleanup);

const BLOCKS = 60;
const FIRST_SCREEN = 8;
const VIEW_HEIGHT = 320;
const ROW_HEIGHT = 400;
const content = Array.from({ length: BLOCKS }, (_, i) => `Paragraph ${i}`).join('\n\n');

function rect(top: number, bottom: number, width = 300): DOMRect {
  return {
    top,
    bottom,
    left: 0,
    right: width,
    width,
    height: bottom - top,
    x: 0,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

/** Installs the production thought scroller as the root and a tall document so picking the wrong root fails. */
function installThoughtScroller(): () => void {
  const style = document.createElement('style');
  style.textContent = '.ura-work-thought { overflow-y: auto; max-block-size: 320px; }';
  document.head.appendChild(style);
  const original = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function measured() {
    if (this.classList.contains('ura-work-thought')) return rect(0, VIEW_HEIGHT);
    if (this.classList.contains('ura-markdown')) {
      const scroller = this.closest('.ura-work-thought') as HTMLElement | null;
      const top = scroller?.scrollTop ?? 0;
      const height = this.querySelectorAll('.ura-markdown-block').length * ROW_HEIGHT;
      return rect(-top, height - top);
    }
    if (this === document.documentElement) return rect(0, 5000, 800);
    return rect(0, 0, 0);
  };
  return () => {
    HTMLElement.prototype.getBoundingClientRect = original;
    style.remove();
  };
}

function installFrames(): { drain: () => void; restore: () => void } {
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
  return {
    drain,
    restore: () => {
      globalThis.requestAnimationFrame = original;
    },
  };
}

test('a finished thought at the top of its scroller stays windowed and grows as it scrolls', () => {
  const restore = installThoughtScroller();
  const frames = installFrames();
  try {
    const rows: WorkRow[] = [{ kind: 'thought', text: content, live: false }];
    const view = render(() => <WorkRows rows={rows} now={0} />);
    fireEvent.click(view.container.querySelector('.ura-tool-row-btn') as HTMLElement);
    flush();
    frames.drain();
    const scroller = view.container.querySelector('.ura-work-thought') as HTMLElement;
    const blocks = () => view.container.querySelectorAll('.ura-work-thought .ura-markdown-block');
    expect(scroller).not.toBeNull();
    expect(blocks()).toHaveLength(FIRST_SCREEN);
    expect(view.container.textContent).not.toContain('Paragraph 59');

    let shown = FIRST_SCREEN;
    for (const expected of [16, 24, 32, 40, 48, 56, BLOCKS]) {
      scroller.scrollTop = shown * ROW_HEIGHT - 600;
      scroller.dispatchEvent(new Event('scroll'));
      flush();
      frames.drain();
      shown = expected;
      expect(blocks()).toHaveLength(expected);
    }
    expect(view.container.textContent).toContain('Paragraph 59');
  } finally {
    frames.restore();
    restore();
  }
});

test('a live thought mounts every block so follow-end reaches the latest text', () => {
  const restore = installThoughtScroller();
  try {
    const activity: HydratedActivity[] = [{ kind: 'thought', id: 'th', text: content }];
    const view = render(() => <ThinkingBlock live activity={activity} plan={[]} thoughtText="" />);
    flush();
    const scroller = view.container.querySelector('.ura-work-thought') as HTMLElement;
    expect(scroller).not.toBeNull();
    expect(view.container.querySelectorAll('.ura-work-thought .ura-markdown-block')).toHaveLength(
      BLOCKS,
    );
    expect(view.container.textContent).toContain('Paragraph 59');
    // follow-end pins the live scroller to its end; every block stays mounted.
    scroller.scrollTop = BLOCKS * ROW_HEIGHT - VIEW_HEIGHT;
    scroller.dispatchEvent(new Event('scroll'));
    flush();
    expect(view.container.querySelectorAll('.ura-work-thought .ura-markdown-block')).toHaveLength(
      BLOCKS,
    );
  } finally {
    restore();
  }
});

test('turning windowing on later keeps blocks that were already built mounted', () => {
  const [windowed, setWindowed] = createSignal(false);
  const view = render(() => (
    <MarkdownStream content={content} isStreaming={false} windowed={windowed()} />
  ));
  flush();
  expect(view.container.querySelectorAll('.ura-markdown-block')).toHaveLength(BLOCKS);
  setWindowed(true);
  flush();
  expect(view.container.querySelectorAll('.ura-markdown-block')).toHaveLength(BLOCKS);
});

test('without windowed, every block is mounted at once', () => {
  const view = render(() => <MarkdownStream content={content} isStreaming={false} />);
  flush();
  expect(view.container.querySelectorAll('.ura-markdown-block')).toHaveLength(BLOCKS);
});
