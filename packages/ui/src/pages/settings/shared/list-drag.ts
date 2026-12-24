/** Drag to reorder for the card lists (Harnesses, Agents): rows slide out of the way, arrow keys step. */
import { createSignal, onCleanup } from 'solid-js';
import { createFlipList } from '../../../primitives/motion';

export function createListDrag(
  order: () => readonly string[],
  move: (id: string, target: string) => void,
) {
  const [dragging, setDragging] = createSignal<string | null>(null);
  const flip = createFlipList({ spring: 'soft', exitGhosts: false });
  let list: HTMLElement | undefined;
  let detachDrag: (() => void) | undefined;
  onCleanup(() => detachDrag?.());

  return {
    dragging,
    /** `ref` of the list element; its rows are its `li` children, marked `data-flip-item`. */
    ref: (element: HTMLElement) => {
      list = element;
      flip(element);
    },
    step: (id: string, by: -1 | 1) => {
      const target = order()[order().indexOf(id) + by];
      if (target) move(id, target);
    },
    start: (id: string) => {
      detachDrag?.();
      setDragging(id);
      const onMove = (event: PointerEvent) => {
        const items = [...(list?.querySelectorAll<HTMLElement>(':scope > li') ?? [])];
        // Layout positions, so rows that are still sliding do not count as moved.
        const y = event.clientY - (list?.getBoundingClientRect().top ?? 0);
        const from = order().indexOf(id);
        const to = items.findIndex((item) => y < item.offsetTop + item.offsetHeight);
        const target = order()[to < 0 ? items.length - 1 : to];
        const item = items[to < 0 ? items.length - 1 : to];
        if (!target || !item || target === id) return;
        const middle = item.offsetTop + item.offsetHeight / 2;
        const index = order().indexOf(target);
        if (index > from ? y > middle : y < middle) move(id, target);
      };
      const detach = () => {
        detachDrag = undefined;
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', end);
        window.removeEventListener('pointercancel', end);
        window.removeEventListener('blur', end);
      };
      const end = () => {
        detach();
        setDragging(null);
      };
      detachDrag = detach;
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', end);
      window.addEventListener('pointercancel', end);
      window.addEventListener('blur', end);
    },
  };
}
