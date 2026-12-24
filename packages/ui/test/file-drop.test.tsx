import './setup-dom';
import { afterEach, expect, test } from 'bun:test';
import { cleanup, render } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import { createTauriFileDrags } from '../src/lib/file-picker';
import {
  createFileDropTarget,
  type FileDragEvent,
  FileDropHint,
} from '../src/primitives/controls/file-drop';

const realElementFromPoint = document.elementFromPoint;
afterEach(() => {
  cleanup();
  document.elementFromPoint = realElementFromPoint;
});

test('takes only drops whose topmost element is inside its zone, and shows the hint while over it', () => {
  let send: ((event: FileDragEvent) => void) | undefined;
  const dropped: (readonly string[])[] = [];
  const view = render(() => {
    let zone: HTMLElement | undefined;
    const over = createFileDropTarget({
      source: () => (listener) => {
        send = listener;
        return () => {
          send = undefined;
        };
      },
      zone: () => zone,
      onDrop: (paths) => dropped.push(paths),
    });
    return (
      <>
        <div ref={(el) => (zone = el)}>
          <span data-testid="in">chat</span>
          <FileDropHint show={over()} label="Drop to attach" />
        </div>
        <div data-testid="out">modal</div>
      </>
    );
  });
  flush();
  const under = (id: string): void => {
    document.elementFromPoint = () => view.getByTestId(id);
  };
  under('in');
  send?.({ kind: 'over', x: 1, y: 1 });
  flush();
  expect(view.queryByText('Drop to attach')).not.toBeNull();
  send?.({ kind: 'drop', x: 1, y: 1, paths: ['C:/a.txt', 'C:/b.png'] });
  flush();
  expect(view.queryByText('Drop to attach')).toBeNull();
  under('out');
  send?.({ kind: 'over', x: 1, y: 1 });
  send?.({ kind: 'drop', x: 1, y: 1, paths: ['C:/c.txt'] });
  flush();
  expect(dropped).toEqual([['C:/a.txt', 'C:/b.png']]);
  view.unmount();
  expect(send).toBeUndefined();
});

test('reads the shell events: device pixels become CSS pixels and paths come through', async () => {
  const handlers = new Map<string, (payload: unknown) => void>();
  const seen: FileDragEvent[] = [];
  const stop = createTauriFileDrags(async (event, handler) => {
    handlers.set(event, handler);
    return () => handlers.delete(event);
  })((event) => seen.push(event));
  const scale = window.devicePixelRatio || 1;
  const position = { x: 100 * scale, y: 40 * scale };
  handlers.get('tauri://drag-over')?.({ position });
  handlers.get('tauri://drag-drop')?.({ position, paths: ['C:/a.txt', 7] });
  handlers.get('tauri://drag-leave')?.(null);
  expect(seen).toEqual([
    { kind: 'over', x: 100, y: 40 },
    { kind: 'drop', x: 100, y: 40, paths: ['C:/a.txt'] },
    { kind: 'leave' },
  ]);
  stop();
  await Promise.resolve();
  await Promise.resolve();
  expect(handlers.size).toBe(0);
});
