import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import { createSyncedSignal } from '../src/lib/sync-signal';
import { ResizableStage, type StageSize } from '../src/primitives/split-pane/ResizableStage';

const originals = {
  width: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth'),
  height: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight'),
};
const restore = (name: string, original: PropertyDescriptor | undefined): void => {
  if (original) Object.defineProperty(HTMLElement.prototype, name, original);
  else Reflect.deleteProperty(HTMLElement.prototype, name);
};

// A 632 x 532 stage: 600 x 500 for the page after 14px handles and a 2px frame on every side.
beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get: () => 632,
  });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get: () => 532,
  });
});
afterEach(() => {
  cleanup();
  restore('clientWidth', originals.width);
  restore('clientHeight', originals.height);
});

function mount(initial: StageSize | undefined, resizable = true) {
  const [size, setSize] = createSyncedSignal<StageSize | undefined>(initial);
  let resets = 0;
  const view = render(() => (
    <ResizableStage
      size={size()}
      resizable={resizable}
      frame={2}
      min={160}
      max={4320}
      widthLabel="Width"
      heightLabel="Height"
      onResize={setSize}
      onReset={() => {
        resets += 1;
        setSize(undefined);
      }}
    >
      <p>page</p>
    </ResizableStage>
  ));
  flush();
  const content = view.container.querySelector<HTMLElement>('[data-stage-content]') as HTMLElement;
  const handle = (axis: string) =>
    view.container.querySelector(`[data-stage-handle="${axis}"]`) as HTMLElement;
  const drag = (axis: string, dx: number, dy: number) => {
    fireEvent.pointerDown(handle(axis), { button: 0, pointerId: 1, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 100 + dx, clientY: 100 + dy });
    flush();
  };
  const drop = () => fireEvent.pointerUp(window, { pointerId: 1 });
  const box = () => [
    content.style.left,
    content.style.top,
    content.style.width,
    content.style.height,
  ];
  return { view, size, setSize, content, handle, drag, drop, box, resets: () => resets };
}

describe('ResizableStage', () => {
  test('a device that fits is shown at its own size, centred, with its frame around it', () => {
    const s = mount({ width: 390, height: 480 });
    expect(s.box()).toEqual(['119px', '14px', '394px', '484px']);
  });

  test('a device that does not fit is scaled down', () => {
    const s = mount({ width: 400, height: 1000 });
    expect(s.box()).toEqual(['214px', '14px', '204px', '504px']);
  });

  test('without handles and size the content fills the stage', () => {
    const s = mount(undefined, false);
    expect(s.box().slice(2)).toEqual(['100%', '100%']);
    expect(s.view.container.querySelector('[data-stage-handle]')).toBeNull();
  });

  test('dragging the right edge keeps it under the pointer and leaves the height alone', () => {
    const s = mount({ width: 390, height: 480 });
    s.drag('x', -45, 30);
    expect(s.size()).toEqual({ width: 300, height: 480 });
    // The edge was at 119 + 394 and followed the pointer by 45.
    const [left = '', , width = ''] = s.box();
    expect(Number.parseFloat(left) + Number.parseFloat(width)).toBe(119 + 394 - 45);
    s.drop();
    s.view.container.dispatchEvent(new Event('pointermove'));
    expect(s.size()).toEqual({ width: 300, height: 480 });
  });

  test('a scaled page resizes in its own pixels and keeps its scale until the size is picked elsewhere', () => {
    const s = mount({ width: 400, height: 1000 });
    s.drag('both', -10, -100);
    s.drop();
    expect(s.size()).toEqual({ width: 360, height: 800 });
    expect(s.box().slice(2)).toEqual(['184px', '404px']);
    s.setSize({ width: 400, height: 800 });
    flush();
    expect(s.box().slice(2)).toEqual(['254px', '504px']);
  });

  test('dragging from the filled stage starts at the size on screen, and stays inside the limits', () => {
    const s = mount(undefined);
    s.drag('y', 0, -100);
    expect(s.size()).toEqual({ width: 600, height: 400 });
    s.drag('both', -2000, 2000);
    expect(s.size()).toEqual({ width: 160, height: 500 });
  });

  test('keys resize, and Enter or a double-click resets, without remounting the page', () => {
    const s = mount({ width: 390, height: 480 });
    const page = s.view.getByText('page');
    fireEvent.keyDown(s.handle('x'), { key: 'ArrowLeft' });
    fireEvent.keyDown(s.handle('y'), { key: 'ArrowUp', shiftKey: true });
    expect(s.size()).toEqual({ width: 380, height: 430 });
    expect(s.handle('x').getAttribute('aria-valuenow')).toBe('380');
    fireEvent.keyDown(s.handle('x'), { key: 'Enter' });
    fireEvent.dblClick(s.handle('both'));
    expect(s.resets()).toBe(2);
    flush();
    expect(s.box()).toEqual(['14px', '14px', '604px', '504px']);
    expect(s.view.getByText('page')).toBe(page);
  });
});
