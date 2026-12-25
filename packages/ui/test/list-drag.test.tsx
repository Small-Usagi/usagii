import { describe, expect, test } from 'bun:test';
import { render } from '@solidjs/testing-library';
import { createSignal, For, flush } from 'solid-js';
import { createListDrag } from '../src/pages/settings/shared/list-drag';
import { flushMacrotasks } from './helpers/timing';

const ROW = 50;

/** Three 50 px rows; the test DOM has no layout, so each row's place comes from its position in the list. */
async function setup() {
  const [order, setOrder] = createSignal<readonly string[]>(['a', 'b', 'c']);
  let drag!: ReturnType<typeof createListDrag>;
  const view = render(() => {
    drag = createListDrag(order, (id, target) => {
      const rest = order().filter((other) => other !== id);
      rest.splice(order().indexOf(target), 0, id);
      setOrder(rest);
    });
    return (
      <ol ref={drag.ref}>
        <For each={order()}>{(id) => <li data-flip-item="" data-id={id} />}</For>
      </ol>
    );
  });
  const list = view.container.querySelector('ol') as HTMLElement;
  const indexOf = (row: Element) => [...list.children].indexOf(row);
  Object.defineProperty(list, 'offsetHeight', { value: 3 * ROW });
  list.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
  for (const row of list.querySelectorAll('li')) {
    Object.defineProperty(row, 'offsetHeight', { value: ROW });
    Object.defineProperty(row, 'offsetTop', { get: () => indexOf(row) * ROW });
    row.getBoundingClientRect = () => ({ top: indexOf(row) * ROW }) as DOMRect;
  }
  await flushMacrotasks(2);
  const pointer = async (type: string, clientY: number) => {
    window.dispatchEvent(new PointerEvent(type, { clientY }));
    flush();
    await flushMacrotasks(2);
  };
  const row = (id: string) => list.querySelector(`[data-id=${id}]`) as HTMLElement;
  return { order, drag, pointer, row };
}

describe('createListDrag', () => {
  test('the card stays where the pointer took it, before and after it changes places', async () => {
    const { order, drag, pointer, row } = await setup();
    drag.start('a', 10);
    await pointer('pointermove', 30);
    expect(order()).toEqual(['a', 'b', 'c']);
    expect(row('a').style.transform).toBe('translateY(20px)');
    await pointer('pointermove', 50);
    expect(order()).toEqual(['b', 'a', 'c']);
    // 40 px from the top of the list, which is 10 px above its new place.
    expect(row('a').style.transform).toBe('translateY(-10px)');
    await pointer('pointerup', 50);
    expect(row('a').style.transform).toBe('');
    expect(drag.dragging()).toBeNull();
    await pointer('pointermove', 140);
    expect(order()).toEqual(['b', 'a', 'c']);
  });

  test('a card can hardly leave its list', async () => {
    const { order, drag, pointer, row } = await setup();
    drag.start('c', 110);
    await pointer('pointermove', -900);
    expect(order()).toEqual(['c', 'a', 'b']);
    expect(row('c').style.transform).toBe('translateY(-12px)');
    await pointer('pointercancel', -900);
    expect(document.documentElement.hasAttribute('data-list-dragging')).toBe(false);
  });
});
