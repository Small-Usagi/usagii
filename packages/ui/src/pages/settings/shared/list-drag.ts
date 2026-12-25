/** Drag to reorder for the card lists (Harnesses, Agents, Usage): the card follows the pointer, arrow keys step. */
import { createSignal, onCleanup } from 'solid-js';
import { createFlipList, motionAnimate } from '../../../primitives/motion';

/** On `<html>` while a card is dragged, for the cursor. */
const DRAGGING_ATTR = 'data-list-dragging';
/** How far a card can be pulled past the ends of its list. */
const MAX_PULL = 12;

const withinList = (top: number, max: number): number => {
  if (top < 0) return Math.max(top * 0.2, -MAX_PULL);
  if (top > max) return max + Math.min((top - max) * 0.2, MAX_PULL);
  return top;
};

export function createListDrag(
  order: () => readonly string[],
  move: (id: string, target: string) => void,
) {
  const [dragging, setDragging] = createSignal<string | null>(null);
  let list: HTMLElement | undefined;
  let held: HTMLElement | undefined;
  let detachDrag: (() => void) | undefined;
  // The held card is placed by the pointer; only the others slide.
  const flip = createFlipList({ spring: 'soft', exitGhosts: false, held: (item) => item === held });
  onCleanup(() => detachDrag?.());

  const rows = (): HTMLElement[] => [...(list?.querySelectorAll<HTMLElement>(':scope > li') ?? [])];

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
    /** From the handle's `pointerdown`. */
    start: (id: string, pointerY: number) => {
      detachDrag?.();
      const item = rows()[order().indexOf(id)];
      if (!list || !item) return;
      const box = list;
      // Where the card was taken, also when it is still sliding from the last drop.
      const grab = pointerY - item.getBoundingClientRect().top;
      for (const animation of item.getAnimations?.() ?? []) animation.cancel();
      let pointer = pointerY;
      let shift = 0;
      held = item;
      setDragging(id);
      document.documentElement.setAttribute(DRAGGING_ATTR, '');

      /** Top edge of the card in the list. */
      const top = (): number =>
        withinList(
          pointer - box.getBoundingClientRect().top - grab,
          box.offsetHeight - item.offsetHeight,
        );
      const place = (): void => {
        shift = top() - item.offsetTop;
        item.style.transform = `translateY(${shift}px)`;
      };
      const follow = (): void => {
        place();
        // Layout positions, so rows that are still sliding do not count as moved.
        const all = rows();
        const from = all.indexOf(item);
        const upper = top();
        const lower = upper + item.offsetHeight;
        const middle = (row: HTMLElement): number => row.offsetTop + row.offsetHeight / 2;
        let to = all.findIndex((row, index) => index < from && upper < middle(row));
        if (to < 0) to = all.findLastIndex((row, index) => index > from && lower > middle(row));
        const target = order()[to];
        if (target && target !== id) move(id, target);
      };
      const onMove = (event: PointerEvent): void => {
        pointer = event.clientY;
        follow();
      };
      // A swap gives the card another place in the list; it must stay under the pointer.
      const swaps =
        typeof MutationObserver === 'undefined' ? undefined : new MutationObserver(place);
      swaps?.observe(box, { childList: true });

      const detach = (): void => {
        detachDrag = undefined;
        held = undefined;
        swaps?.disconnect();
        document.documentElement.removeAttribute(DRAGGING_ATTR);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('scroll', follow, true);
        window.removeEventListener('pointerup', end);
        window.removeEventListener('pointercancel', end);
        window.removeEventListener('blur', end);
      };
      const end = (): void => {
        detach();
        setDragging(null);
        item.style.removeProperty('transform');
        if (Math.abs(shift) < 0.5) return;
        // Above the others until it has landed.
        item.style.zIndex = '1';
        void motionAnimate(
          item,
          { transform: [`translateY(${shift}px)`, 'none'] },
          { spring: 'soft' },
        ).finished.then(() => {
          if (held !== item) item.style.removeProperty('z-index');
        });
      };
      detachDrag = detach;
      window.addEventListener('pointermove', onMove);
      window.addEventListener('scroll', follow, true);
      window.addEventListener('pointerup', end);
      window.addEventListener('pointercancel', end);
      window.addEventListener('blur', end);
    },
  };
}
