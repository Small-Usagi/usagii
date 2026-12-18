/**
 * @primitive createVirtualizer
 * @invariants
 * - Domain-free Solid 2.0 virtual list hook built directly on `@tanstack/virtual-core` (zero Solid 1.x adapter dependency).
 * - Reconciles virtual item slices through a Solid 2.0 `createStore` + `reconcile` so unchanged rows keep DOM identity.
 * - Freezes `measure()` and `measureElement()` calls during active split-pane/drawer layout animations (`layoutMotionCount() > 0`) and flushes deferred measurements in a single rAF once `ura:layoutmotionend` fires.
 * - Cleans up scroll/resize observers and motion listeners on owner disposal via `createEffect` cleanup.
 * - Zero `features/*`, `adapters/*`, or domain-schema imports.
 * @consumers `Timeline.tsx`, `VirtualList.tsx`, future virtualized File Explorer and Git History lists
 */
import {
  elementScroll,
  observeElementOffset,
  observeElementRect,
  type PartialKeys,
  Virtualizer,
  type VirtualizerOptions,
} from '@tanstack/virtual-core';
import { createEffect, createSignal, createStore, merge, reconcile } from 'solid-js';
import { LAYOUT_MOTION_END_EVENT, layoutMotionCount } from '../motion/animate';

export type SolidVirtualizerOptions<
  TScrollElement extends Element,
  TItemElement extends Element,
> = PartialKeys<
  VirtualizerOptions<TScrollElement, TItemElement>,
  'observeElementRect' | 'observeElementOffset' | 'scrollToFn'
>;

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

  const instance = new Virtualizer<TScrollElement, TItemElement>(resolvedOptions);
  const [virtualItems, setVirtualItems] = createStore(instance.getVirtualItems());
  const [totalSize, setTotalSize] = createSignal(instance.getTotalSize());

  let pendingFullMeasure = false;
  const pendingMeasureElements = new Set<TItemElement>();
  let motionFlushRaf: number | undefined;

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
      for (const el of elements) {
        if (el.isConnected) {
          instance.measureElement(el);
        }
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
      return;
    }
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

  const applyOptions = (snapshot: VirtualizerOptions<TScrollElement, TItemElement>): void => {
    instance.setOptions({
      ...snapshot,
      onChange: (inst, sync) => {
        syncFromInstance();
        options.onChange?.(inst, sync);
      },
    });
    instance._willUpdate();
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
    () => ({ ...resolvedOptions }),
    (snapshot) => {
      applyOptions(snapshot);
    },
  );

  return virtualizer;
}
