import './setup-dom';
import { afterEach, expect, test } from 'bun:test';
import { cleanup, render } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import { ThinkingBlock } from '../src/components/chat/thinking/ThinkingBlock';
import type { HydratedActivity } from '../src/lib/chat-session';
import { MarkdownStream } from '../src/primitives/markdown';

afterEach(cleanup);

const BLOCKS = 60;
const FIRST_SCREEN = 8;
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

function installRects(markdownBottom: () => number): () => void {
  const original = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function measured() {
    if (this.classList.contains('ura-markdown')) return rect(0, markdownBottom());
    if (this === document.documentElement) return rect(0, 600, 800);
    return rect(0, 0, 0);
  };
  return () => {
    HTMLElement.prototype.getBoundingClientRect = original;
  };
}

test('a windowed document mounts one screen of blocks and grows when scrolled to its end', () => {
  let bottom = 2000;
  const restore = installRects(() => bottom);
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
  try {
    const view = render(() => <MarkdownStream content={content} isStreaming={false} windowed />);
    flush();
    drain();
    expect(view.container.querySelectorAll('.ura-markdown-block')).toHaveLength(FIRST_SCREEN);
    expect(view.container.textContent).not.toContain('Paragraph 59');

    bottom = 700;
    document.documentElement.dispatchEvent(new Event('scroll'));
    flush();
    drain();
    expect(view.container.querySelectorAll('.ura-markdown-block')).toHaveLength(BLOCKS);
    expect(view.container.textContent).toContain('Paragraph 59');
  } finally {
    globalThis.requestAnimationFrame = original;
    restore();
  }
});

test('a live large thought uses the block window', () => {
  const restore = installRects(() => 2000);
  try {
    const activity: HydratedActivity[] = [{ kind: 'thought', id: 'th', text: content }];
    const view = render(() => <ThinkingBlock live activity={activity} plan={[]} thoughtText="" />);
    flush();
    const blocks = view.container.querySelectorAll('.ura-work-thought .ura-markdown-block');
    expect(blocks).toHaveLength(FIRST_SCREEN);
    expect(view.container.textContent).not.toContain('Paragraph 59');
  } finally {
    restore();
  }
});

test('without windowed, every block is mounted at once', () => {
  const restore = installRects(() => 2000);
  try {
    const view = render(() => <MarkdownStream content={content} isStreaming={false} />);
    flush();
    expect(view.container.querySelectorAll('.ura-markdown-block')).toHaveLength(BLOCKS);
  } finally {
    restore();
  }
});
