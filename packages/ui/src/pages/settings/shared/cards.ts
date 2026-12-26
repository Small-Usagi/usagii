import type { ActionCardItem } from '../../../primitives/controls';

/** One lasting card per item, so the grid can tell a moved card from a new one. */
export function createCards<T>(idOf: (item: T) => string, make: (item: T) => ActionCardItem) {
  const cards = new Map<string, ActionCardItem>();
  return (item: T): ActionCardItem => {
    const id = idOf(item);
    const known = cards.get(id);
    if (known) return known;
    const card = make(item);
    cards.set(id, card);
    return card;
  };
}
