/**
 * @primitive createVirtualizer
 * @invariants
 * - Domain-free Solid 2.0 virtual list hook built directly on `@tanstack/virtual-core` (zero Solid 1.x adapter dependency).
 * - Reconciles virtual item slices through a Solid 2.0 `createStore` + `reconcile` so unchanged rows keep DOM identity.
 * - Freezes `measure()` and `measureElement()` calls during active split-pane/drawer layout animations (`layoutMotionCount() > 0`) and flushes deferred measurements in a single rAF once `ura:layoutmotionend` fires. The dependency's own resize observer keeps to this too. A row that was never measured is measured at once, or it would overlap its neighbours until then.
 * - Calls `_willUpdate()` after every new total size is drawn, so a scroll correction that was cut off at the old end is finished.
 * - `listKey`: when it changes to a new name while `startAtEnd` is on, the first rows built are the last ones, so a list that opens at its end never builds its top. The caller still scrolls the element. Turning `startAtEnd` on later moves nothing.
 * - Cleans up scroll/resize observers and motion listeners on owner disposal via `createEffect` cleanup.
 * - Zero `features/*`, `adapters/*`, or domain-schema imports.
 * @consumers `Timeline.tsx`, `VirtualList.tsx`, `FileExplorerPane`, `features/git-history`
 */
import {
  elementScroll,
  measureElement as measureElementSize,
  observeElementOffset,
  observeElementRect,
  type PartialKeys,
  Virtualizer,
  type VirtualizerOptions,
} from '@tanstack/virtual-core';
import { createEffect, createSignal, createStore, merge, reconcile, untrack } from 'solid-js';
import { LAYOUT_MOTION_END_EVENT, layoutMotionCount } from '../motion/animate';

export type SolidVirtualizerOptions<
  TScrollElement extends Element,
  TItemElement extends Element,
> = PartialKeys<
  VirtualizerOptions<TScrollElement, TItemElement>,
  'observeElementRect' | 'observeElementOffset' | 'scrollToFn'
> & {
  /** Names the list on show; `null` while it has none. */
  readonly listKey?: string | null;
  /** Whether a list with a new name builds the rows at its end first. */
  readonly startAtEnd?: boolean;
};

export function createVirtualizer<
  TScrollElement extends Element,
  TItemElement extends Element = Element,
>(
  options: SolidVirtualizerOptions<TScrollElement, TItemElement>,
): Virtualizer<TScrollElement, TItemElement> {
  const resolvedOptions = merge(
    {
      observeElementRect,
      observeElementOffset,
      scrollToFn: elementScroll,
    },
    options,
  ) as VirtualizerOptions<TScrollElement, TItemElement>;

  // With an offset of its own the virtualizer does not take over that of an element it is attached to. A new
  // element is still at its top, which would build the top rows of a list that opens at its end.
  const KEEP_OFFSET = { initialOffset: 0 };
  const opensAtEnd = untrack(
    () => options.startAtEnd === true && (options.listKey ?? null) !== null,
  );
  const instance = new Virtualizer<TScrollElement, TItemElement>(
    opensAtEnd ? untrack(() => ({ ...resolvedOptions, ...KEEP_OFFSET })) : resolvedOptions,
  );
  let shownKey: string | null = null;
  const showList = (key: string | null, atEnd: boolean): void => {
    if (key !== null && key !== shownKey && atEnd) {
      instance.scrollOffset = Math.max(
        0,
        instance.getTotalSize() - (instance.scrollRect?.height ?? 0),
      );
    }
    shownKey = key;
  };
  untrack(() => showList(options.listKey ?? null, options.startAtEnd === true));
  const [virtualItems, setVirtualItems] = createStore(instance.getVirtualItems());
  const [totalSize, setTotalSize] = createSignal(instance.getTotalSize());

  let pendingFullMeasure = false;
  const pendingMeasureElements = new Set<TItemElement>();
  const measuredElements = new WeakSet<TItemElement>();
  let motionFlushRaf: number | undefined;
  let catchingUp = false;

  const syncFromInstance = (): void => {
    setVirtualItems(reconcile(instance.getVirtualItems(), 'key'));
    setTotalSize(instance.getTotalSize());
  };

  const flushDeferredMeasurements = (): void => {
    motionFlushRaf = undefined;
    if (layoutMotionCount() > 0) return;
    if (pendingFullMeasure) {
      pendingFullMeasure = false;
      pendingMeasureElements.clear();
      instance.measure();
      return;
    }
    if (pendingMeasureElements.size > 0) {
      const elements = [...pendingMeasureElements];
      pendingMeasureElements.clear();
      catchingUp = true;
      try {
        for (const el of elements) {
          if (el.isConnected) {
            instance.measureElement(el);
          }
        }
      } finally {
        catchingUp = false;
      }
    }
  };

  const guardedMeasure = (): void => {
    if (layoutMotionCount() > 0) {
      pendingFullMeasure = true;
      return;
    }
    instance.measure();
  };

  const guardedMeasureElement = (node: TItemElement | null | undefined): void => {
    if (!node) return;
    if (layoutMotionCount() > 0) {
      pendingMeasureElements.add(node);
      if (measuredElements.has(node)) return;
    }
    measuredElements.add(node);
    instance.measureElement(node);
  };

  const handler: ProxyHandler<Virtualizer<TScrollElement, TItemElement>> = {
    get(target, prop, receiver) {
      if (prop === 'getVirtualItems') {
        return () => virtualItems;
      }
      if (prop === 'getTotalSize') {
        return () => totalSize();
      }
      if (prop === 'measure') {
        return guardedMeasure;
      }
      if (prop === 'measureElement') {
        return guardedMeasureElement;
      }
      return Reflect.get(target, prop, receiver);
    },
  };

  const virtualizer = new Proxy(instance, handler);

  const applyOptions = (
    snapshot: VirtualizerOptions<TScrollElement, TItemElement>,
    listKey: string | null,
    startAtEnd: boolean,
  ): void => {
    instance.setOptions({
      ...snapshot,
      ...(instance.scrollElement === null && shownKey !== null && startAtEnd ? KEEP_OFFSET : {}),
      measureElement: (element, entry, inst) => {
        // Only a resize brings an entry. While the layout moves, it waits like every other measurement.
        if (entry && layoutMotionCount() > 0) {
          const key = inst.options.getItemKey(inst.indexFromElement(element));
          const known = inst.itemSizeCache.get(key);
          if (known !== undefined) {
            pendingMeasureElements.add(element);
            return known;
          }
        }
        if (snapshot.measureElement) return snapshot.measureElement(element, entry, inst);
        // Without an entry the dependency trusts the size it knows, which a held-back resize made wrong.
        if (catchingUp && element instanceof HTMLElement) {
          return inst.options.horizontal ? element.offsetWidth : element.offsetHeight;
        }
        return measureElementSize(element, entry, inst);
      },
      onChange: (inst, sync) => {
        syncFromInstance();
        options.onChange?.(inst, sync);
      },
    });
    instance._willUpdate();
    showList(listKey, startAtEnd);
    syncFromInstance();
  };

  createEffect(
    () => undefined,
    () => {
      const cleanup = instance._didMount();
      instance._willUpdate();
      syncFromInstance();

      const onMotionEnd = (): void => {
        if (!pendingFullMeasure && pendingMeasureElements.size === 0) return;
        if (typeof requestAnimationFrame === 'function') {
          if (motionFlushRaf !== undefined && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(motionFlushRaf);
          }
          motionFlushRaf = requestAnimationFrame(flushDeferredMeasurements);
        } else {
          flushDeferredMeasurements();
        }
      };

      if (typeof document !== 'undefined') {
        document.addEventListener(LAYOUT_MOTION_END_EVENT, onMotionEnd);
      }

      return () => {
        cleanup();
        pendingFullMeasure = false;
        pendingMeasureElements.clear();
        if (motionFlushRaf !== undefined && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(motionFlushRaf);
          motionFlushRaf = undefined;
        }
        if (typeof document !== 'undefined') {
          document.removeEventListener(LAYOUT_MOTION_END_EVENT, onMotionEnd);
        }
      };
    },
  );

  // Compute reads every option (getters included: `count`, `overscan`, ...) so a change to any of them
  // re-applies; apply only hands the snapshot to the virtualizer.
  createEffect(
    () => ({
      snapshot: { ...resolvedOptions },
      listKey: options.listKey ?? null,
      startAtEnd: options.startAtEnd === true,
    }),
    ({ snapshot, listKey, startAtEnd }) => {
      applyOptions(snapshot, listKey, startAtEnd);
    },
  );

  // The element can only scroll as far as the drawn list is tall. A correction for a row that grew above
  // the reader waits for the taller list, so tell the virtualizer once it is on the page.
  createEffect(
    () => totalSize(),
    () => {
      instance._willUpdate();
    },
  );

  return virtualizer;
}
