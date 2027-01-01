import './setup-dom';
import { afterEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { cleanup, render } from '@solidjs/testing-library';
import { ComposerOverlayDock } from '../src/primitives/overlay/ComposerOverlayDock';

afterEach(cleanup);

test('a floating dock reports its height and lets clicks through beside the composer', () => {
  const heights: number[] = [];
  const view = render(() => (
    <ComposerOverlayDock overlay onHeight={(px) => heights.push(px)}>
      <section class="ura-chat-composer">
        <div class="ura-chat-column ura-chat-composer-shell">write</div>
      </section>
    </ComposerOverlayDock>
  ));
  const dock = view.container.querySelector('.ura-composer-overlay');
  expect(dock?.getAttribute('data-overlay')).toBe('true');
  expect(dock?.getAttribute('data-chat-composer-slot')).toBe('true');
  expect(heights.length).toBeGreaterThan(0);
  const style = document.createElement('style');
  style.textContent = readFileSync(
    new URL('../src/styles/composer-dock.css', import.meta.url),
    'utf8',
  );
  document.head.append(style);
  const shell = dock?.querySelector('.ura-chat-composer-shell');
  expect(getComputedStyle(dock as Element).pointerEvents).toBe('none');
  expect(getComputedStyle(shell as Element).pointerEvents).toBe('auto');
  style.remove();
});

test('a blank session keeps the dock in the normal flow', () => {
  const view = render(() => (
    <ComposerOverlayDock overlay={false} onHeight={() => undefined}>
      <section class="ura-chat-composer">hi</section>
    </ComposerOverlayDock>
  ));
  expect(view.container.querySelector('.ura-composer-overlay')?.getAttribute('data-overlay')).toBe(
    'false',
  );
});

test('thinking pill matches composer glass tokens and jump button accepts pointer events', () => {
  const dockCss = readFileSync(new URL('../src/styles/composer-dock.css', import.meta.url), 'utf8');
  const pillCss = readFileSync(
    new URL('../src/styles/activity-indicators.css', import.meta.url),
    'utf8',
  );
  const view = render(() => (
    <ComposerOverlayDock overlay onHeight={() => undefined}>
      <div class="ura-composer-status">
        <div class="ura-chat-column">
          <div class="ura-live-status-pill" data-live-status-pill="true">
            Thinking
          </div>
        </div>
        <div class="ura-chat-column relative">
          <button type="button" class="ura-chat-jump-btn">
            Jump
          </button>
        </div>
      </div>
      <section class="ura-chat-composer">
        <div class="ura-chat-column ura-chat-composer-shell">write</div>
      </section>
    </ComposerOverlayDock>
  ));

  const style = document.createElement('style');
  style.textContent = `${dockCss}\n${pillCss}`;
  document.head.append(style);
  try {
    const dock = view.container.querySelector('.ura-composer-overlay') as Element;
    const pill = view.container.querySelector('.ura-live-status-pill') as Element;
    const jumpBtn = view.container.querySelector('.ura-chat-jump-btn') as Element;

    expect(getComputedStyle(dock).pointerEvents).toBe('none');
    expect(getComputedStyle(jumpBtn).pointerEvents).toBe('auto');
    expect(pill).toBeTruthy();

    expect(pillCss).toContain(
      '.ura-composer-overlay[data-overlay="true"] .ura-chat-composer-shell,',
    );
    expect(pillCss).toContain('.ura-composer-overlay[data-overlay="true"] .ura-live-status-pill');
    expect(pillCss).toContain('-webkit-backdrop-filter: blur(var(--ura-glass-floating-blur))');
    expect(pillCss).toContain('backdrop-filter: blur(var(--ura-glass-floating-blur))');
    expect(pillCss).toContain('border-color: var(--ura-border-subtle);');
  } finally {
    style.remove();
  }
});
