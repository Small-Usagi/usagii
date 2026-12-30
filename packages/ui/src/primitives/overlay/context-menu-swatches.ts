/** The line of swatches an element belongs to, if any. */
export const swatchesOf = (el: Element | null): Element | null =>
  el?.closest('.ura-context-menu-swatches') ?? null;
