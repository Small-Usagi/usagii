import type { JSX } from '@solidjs/web';
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  flush,
  onCleanup,
  Show,
} from 'solid-js';
import { ownerDocumentOf, ownerWindowOf } from '../../../lib/own-window';
import { FloatingScrollbar } from '../../../primitives';
import { Check, Filter, Plus, Search, Settings, Settings05, X } from '../../../primitives/icon';
import { createPopoverBloom, type PopoverBloom } from '../../../primitives/overlay/PopoverPortal';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { ComposerPopover } from './ComposerPopover';
import { type EffortLevelId, effortMeta } from './effort-levels';
import { ModelHarnessStrip, type PickerHarness } from './ModelHarnessStrip';
import {
  fallbackRowHeight,
  type LevelsTrigger,
  ModelPickerGroup,
  type PickerModel,
} from './ModelPickerGroup';
import { ModelPickerNoHarness } from './ModelPickerNoHarness';
import { markIdOf, ProviderMark } from './ProviderMark';

export { getHarnessOverflow, type PickerHarness } from './ModelHarnessStrip';
export type { PickerModel } from './ModelPickerGroup';

export interface ModelPickerDataProps {
  harnesses: readonly PickerHarness[];
  activeHarnessId: string;
  onSelectTab: (harnessId: string) => void;
  models: readonly PickerModel[];
  selectedModelId?: string;
  selectedProviderId?: string;
  onSelectModel: (harnessId: string, modelId: string, providerId?: string) => void;
  onToggleFavorite: (harnessId: string, modelId: string, providerId?: string) => void;
  onAddProvider: () => void;
  /** Opens provider settings; without it, the footer leaves its button out. */
  onOpenProviders?: () => void;
  /** Opens harness settings; without it, the footer leaves its button out. */
  onOpenHarnesses?: () => void;
  /** The reasoning level in use, checked in the selected model's levels panel. */
  selectedEffort?: EffortLevelId;
  /**
   * Picks a model at one of its reasoning levels. With it, rows whose model lists `efforts` show an
   * arrow that opens those levels beside the picker.
   */
  onSelectEffort?: (
    harnessId: string,
    modelId: string,
    effort: EffortLevelId,
    providerId?: string,
  ) => void;
}

/** How long rows take to slide when a star moves one in or out of Favorites. */
const FLIP_MS = 280;
const RESIZE_MS = 300;
const PROVIDER_MENU_EXIT_MS = 140;
/** How long a star's position snapshot waits for the list to redraw before it is dropped. */
const FLIP_WAIT_MS = 1000;
/** Long enough for the opening row cascade to finish. */
const SETTLE_MS = 900;

/** How long the levels panel waits before closing, so the pointer can cross from arrow to panel. */
const LEVELS_GRACE_MS = 220;
/** How long the pointer rests on a row's arrow before its levels open, so passing over doesn't. */
const LEVELS_HOVER_DELAY_MS = 180;
/** Gap between the picker's edge and the levels panel. */
const LEVELS_GAP_PX = 6;

/** Gap below the arrow when the panel drops under it for lack of room on the right. */
const LEVELS_DROP_GAP_PX = 4;
/** Room the levels panel needs to the picker's right, besides its own width, before it drops below. */
const LEVELS_EDGE_PX = 8;

interface OpenLevels {
  model: PickerModel;
  arrow: HTMLButtonElement;
  how: LevelsTrigger;
  /** `right`: beside the picker. `down`: under the arrow, when the right side is too narrow. */
  side: 'right' | 'down';
  offset: number;
}

/** The levels panel's width from its token, so the side can be chosen before it renders. */
function levelsWidth(element: Element): number {
  const raw = getComputedStyle(element).getPropertyValue('--ura-cmp-levels-w');
  const width = Number.parseFloat(raw);
  return Number.isFinite(width) && width > 0 ? width + 8 : 176;
}

export interface ModelPickerProps extends ModelPickerDataProps {
  open: boolean;
  onClose: () => void;
  anchor?: () => HTMLElement | undefined;
  id?: string;
  align?: 'start' | 'end';
  placement?: 'up' | 'down';
}

const FAVORITES = Symbol('Favorites');

export function ModelPicker(props: ModelPickerProps): JSX.Element {
  // Keep the picker mounted until its close bloom ends, so it animates out instead of vanishing.
  const bloom = createPopoverBloom(() => props.open);
  return (
    <Show when={bloom.present()}>
      <OpenModelPicker {...props} bloom={bloom} />
    </Show>
  );
}

function OpenModelPicker(props: ModelPickerProps & { bloom: PopoverBloom }): JSX.Element {
  const t = usePrimitiveTranslate();
  const panelId = createUniqueId();
  const [query, setQuery] = createSignal('');
  const [collapsed, setCollapsed] = createSignal<ReadonlySet<string | symbol>>(new Set());
  /** The provider the list is narrowed to, by group key; unset shows every provider. */
  const [providerFilter, setProviderFilter] = createSignal<string | undefined>(undefined);
  const [providersOpen, setProvidersOpen] = createSignal(false);
  let providerButton!: HTMLButtonElement;
  let providerMenu: HTMLDivElement | undefined;
  // Absent while no harness is on: the empty state's Settings button takes focus instead.
  let filter: HTMLInputElement | undefined;
  let list!: HTMLDivElement;
  const [listNode, setListNode] = createSignal<HTMLDivElement | undefined>(undefined);
  createEffect(listNode, (element) => {
    if (!element) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.target === element) moveRow(event);
    };
    element.addEventListener('keydown', onKey);
    return () => element.removeEventListener('keydown', onKey);
  });

  let pin!: HTMLDivElement;

  /** The model whose reasoning levels show beside the picker. */
  const [levels, setLevels] = createSignal<OpenLevels>();
  /** Last opened levels, kept so the panel's content stays while it animates out. */
  const [shownLevels, setShownLevels] = createSignal<OpenLevels>();
  let levelsTimer: ReturnType<typeof setTimeout> | undefined;
  let levelsMenu: HTMLDivElement | undefined;

  function keepLevels() {
    if (levelsTimer !== undefined) clearTimeout(levelsTimer);
    levelsTimer = undefined;
  }

  function openLevels(model: PickerModel, arrow: HTMLButtonElement, how: LevelsTrigger) {
    keepLevels();
    const current = levels();
    if (current && current.arrow === arrow && how === 'hover') return;
    if (how !== 'hover') {
      showLevels(model, arrow, how);
      return;
    }
    // Leaving the arrow first (leaveLevels) clears this, so passing over it opens nothing.
    levelsTimer = setTimeout(() => {
      levelsTimer = undefined;
      if (arrow.isConnected) showLevels(model, arrow, how);
    }, LEVELS_HOVER_DELAY_MS);
  }

  function showLevels(model: PickerModel, arrow: HTMLButtonElement, how: LevelsTrigger) {
    const row = arrow.parentElement ?? arrow;
    const surface = arrow.closest('.ura-cmp-picker') ?? row;
    const surfaceRight = surface.getBoundingClientRect().right;
    // Beside the picker when there is room; else under the arrow, reachable without crossing other rows.
    const room = ownerWindowOf(surface).innerWidth - surfaceRight - LEVELS_GAP_PX - LEVELS_EDGE_PX;
    const side = room >= levelsWidth(arrow) ? 'right' : 'down';
    const offset =
      side === 'right'
        ? Math.max(0, surfaceRight - row.getBoundingClientRect().right) + LEVELS_GAP_PX
        : LEVELS_DROP_GAP_PX;
    const next = { model, arrow, how, side, offset } as const;
    setShownLevels(next);
    setLevels(next);
    if (how === 'keyboard') queueMicrotask(() => focusLevel());
  }

  function closeLevels(refocus = false) {
    keepLevels();
    const current = levels();
    setLevels(undefined);
    if (refocus) current?.arrow.focus();
  }

  function leaveLevels() {
    keepLevels();
    // A panel opened by click or keyboard stays while the pointer wanders; only a hover-opened
    // one closes after the grace period.
    if (levels() && levels()?.how !== 'hover') return;
    levelsTimer = setTimeout(() => closeLevels(), LEVELS_GRACE_MS);
  }

  /** Focus the checked level, or the first one. */
  function focusLevel() {
    const items = [
      ...(levelsMenu?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ?? []),
    ];
    (items.find((item) => item.getAttribute('aria-checked') === 'true') ?? items[0])?.focus();
  }

  function moveLevel(event: KeyboardEvent) {
    const items = [
      ...(levelsMenu?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ?? []),
    ];
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      closeLevels(true);
      return;
    }
    const current = items.indexOf(event.target as HTMLButtonElement);
    const next = {
      ArrowDown: (current + 1) % items.length,
      ArrowUp: current <= 0 ? items.length - 1 : current - 1,
      Home: 0,
      End: items.length - 1,
    }[event.key];
    if (typeof next !== 'number') return;
    event.preventDefault();
    items[next]?.focus();
  }

  function levelChecked(model: PickerModel, effort: EffortLevelId) {
    return (
      model.modelId === props.selectedModelId &&
      model.providerId === props.selectedProviderId &&
      props.selectedEffort === effort
    );
  }

  function pickLevel(model: PickerModel, effort: EffortLevelId) {
    closeLevels();
    if (model.providerId)
      props.onSelectEffort?.(props.activeHarnessId, model.modelId, effort, model.providerId);
    else props.onSelectEffort?.(props.activeHarnessId, model.modelId, effort);
    props.onClose();
    props.anchor?.()?.focus();
  }

  createEffect(
    () => Boolean(levels()),
    (open) => {
      if (!open) return;
      const doc = ownerDocumentOf(list);
      // Escape closes only the levels panel while it is open, ahead of the picker's own handler.
      const onKey = (event: KeyboardEvent) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        closeLevels(levelsMenu?.contains(doc.activeElement) ?? false);
      };
      doc.addEventListener('keydown', onKey, true);
      return () => doc.removeEventListener('keydown', onKey, true);
    },
  );
  createEffect(
    () => props.open,
    (open) => {
      if (!open) closeLevels();
    },
  );
  onCleanup(keepLevels);

  const copies = new Map<HTMLElement, HTMLElement>();

  /** A visual copy of a provider name; a click on it goes to the real one. */
  function copyOf(head: HTMLElement) {
    let copy = copies.get(head);
    if (!copy) {
      copy = head.cloneNode(true) as HTMLElement;
      copy.removeAttribute('id');
      copy.removeAttribute('data-flip-key');
      copy.removeAttribute('aria-controls');
      copy.tabIndex = -1;
      copy.addEventListener('click', () => head.click());
      copies.set(head, copy);
    }
    return copy;
  }

  /**
   * Keep the provider name you have scrolled past at the top of the list. Rows fade out under it
   * through a mask, so the picker's own glass shows instead of a painted band. A name scrolling
   * into that fade is drawn above the mask, so it stays solid while it pushes the pinned one out.
   */
  function syncPin() {
    const heads = [...list.querySelectorAll<HTMLElement>('.ura-cmp-group-head')];
    for (const head of heads) head.removeAttribute('data-pin-hidden');
    for (const head of copies.keys()) if (!heads.includes(head)) copies.delete(head);
    if (list.scrollTop <= 0 || heads.length === 0) {
      pin.replaceChildren();
      list.removeAttribute('data-pinned');
      return;
    }
    // The fade stops short of the scrollbar's gutter, so the scrollbar stays whole while scrolled.
    list.style.setProperty(
      '--ura-cmp-gutter-w',
      `${Math.max(0, list.offsetWidth - list.clientWidth)}px`,
    );
    const box = list.getBoundingClientRect();
    const padTop = parseFloat(getComputedStyle(list).paddingTop) || 0;
    // Each name's position from the top edge where the pinned name sits.
    const at = (head: HTMLElement) => head.getBoundingClientRect().top - box.top - padTop;
    // The pinned name is the last one to reach the top; the one after it pushes it out.
    let index = -1;
    heads.forEach((head, i) => {
      if (at(head) <= 0) index = i;
    });
    const height = (heads[0] as HTMLElement).offsetHeight;
    const fadeEnd = height * 1.6;
    const shown: HTMLElement[] = [];
    const next = heads[index + 1];
    const nextAt = next ? at(next) : Number.POSITIVE_INFINITY;
    const current = heads[index];
    if (current) {
      const copy = copyOf(current);
      const push = Math.min(0, nextAt - height);
      copy.style.transform = push ? `translateY(${push}px)` : '';
      // Fade out as it is pushed, so it never slides up into the filter box.
      copy.style.opacity = push ? String(Math.max(0, 1 + push / Math.max(height, 1))) : '';
      current.setAttribute('data-pin-hidden', 'true');
      shown.push(copy);
    }
    if (next && nextAt < fadeEnd) {
      const copy = copyOf(next);
      copy.style.transform = `translateY(${nextAt}px)`;
      copy.style.opacity = '';
      next.setAttribute('data-pin-hidden', 'true');
      shown.push(copy);
    }
    // Line the copies up with the real names, which stop short of the list's scrollbar.
    pin.style.right = `${list.offsetWidth - list.clientWidth}px`;
    pin.replaceChildren(...shown);
    list.style.setProperty('--ura-cmp-pin-h', `${height}px`);
    list.style.setProperty('--ura-cmp-pin-end', `${fadeEnd}px`);
    list.setAttribute('data-pinned', 'true');
  }
  const activeIndex = () =>
    props.harnesses.findIndex((harness) => harness.id === props.activeHarnessId);
  const showStrip = () => props.harnesses.length > 0;
  /** A tab panel under the harness tabs; with no harness at all, a plain group. */
  const panelAria = () =>
    showStrip()
      ? {
          role: 'tabpanel' as const,
          'aria-labelledby': activeIndex() >= 0 ? `${panelId}-tab-${activeIndex()}` : undefined,
        }
      : { role: 'group' as const, 'aria-label': props.harnesses[activeIndex()]?.name };
  const activeUnavailable = () => props.harnesses[activeIndex()]?.unavailable;
  const noAvailableHarnesses = () =>
    props.harnesses.length === 0 ||
    props.harnesses.every((harness) => Boolean(harness.unavailable));
  /**
   * Where each row and provider name sat just before a star was toggled. When the list redraws, they
   * slide from there to their new places, so a row joining or leaving Favorites moves the rest
   * smoothly instead of all at once.
   */
  let flipFrom: Map<string, number> | undefined;
  let flipTimer: ReturnType<typeof setTimeout> | undefined;

  onCleanup(() => {
    if (flipTimer !== undefined) clearTimeout(flipTimer);
  });

  function flipKeys(): HTMLElement[] {
    return [...list.querySelectorAll<HTMLElement>('[data-flip-key]')];
  }

  function captureFlip() {
    flipFrom = new Map(
      flipKeys().map((element) => [
        element.dataset.flipKey ?? '',
        element.getBoundingClientRect().top,
      ]),
    );
    if (flipTimer !== undefined) clearTimeout(flipTimer);
    // A star whose change never arrives shouldn't animate an unrelated redraw later.
    flipTimer = setTimeout(() => {
      flipFrom = undefined;
    }, FLIP_WAIT_MS);
  }

  function motionEase(): string | undefined {
    const doc = list.ownerDocument;
    const reduced =
      doc.documentElement.dataset.reducedMotion === 'true' ||
      (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches);
    if (reduced) return undefined;
    return (
      getComputedStyle(doc.documentElement).getPropertyValue('--ura-ease-expo-out').trim() ||
      'cubic-bezier(0.16, 1, 0.3, 1)'
    );
  }

  /**
   * The list's height as last drawn, so any change to it (a harness switch, a provider folded or
   * opened, a filter, a search, a star) grows or shrinks the picker smoothly instead of all at once.
   */
  let drawnHeight: number | undefined;
  let resizing: Animation | undefined;
  // Other changes to the list's height (the picker clamped to the room above the composer, a window resize)
  // are drawn at once, and the next animated change starts from there.
  const heightWatch =
    typeof ResizeObserver === 'function'
      ? new ResizeObserver(() => {
          if (!resizing && drawnHeight !== undefined)
            drawnHeight = list.getBoundingClientRect().height;
          // A taller or shorter list shows more or fewer rows of each windowed group.
          scheduleViewport();
        })
      : undefined;
  onCleanup(() => heightWatch?.disconnect());
  function playResize() {
    // A resize still running holds the list at the height on screen, which is where the next one starts.
    const from = resizing ? list.getBoundingClientRect().height : drawnHeight;
    resizing?.cancel();
    resizing = undefined;
    delete list.dataset.resizing;
    const to = list.getBoundingClientRect().height;
    drawnHeight = to;
    if (from === undefined || typeof list.animate !== 'function') return;
    const ease = motionEase();
    if (!ease || Math.abs(to - from) < 1) return;
    const animation = list.animate([{ height: `${from}px` }, { height: `${to}px` }], {
      duration: RESIZE_MS,
      easing: ease,
    });
    resizing = animation;
    // The scrollbar stays hidden while the list is still catching up with its rows.
    list.dataset.resizing = 'true';
    const done = () => {
      if (resizing !== animation) return;
      resizing = undefined;
      delete list.dataset.resizing;
    };
    animation.addEventListener('finish', done);
    animation.addEventListener('cancel', done);
  }

  function playFlip() {
    const from = flipFrom;
    if (!from) return;
    flipFrom = undefined;
    if (flipTimer !== undefined) clearTimeout(flipTimer);
    const ease = motionEase();
    if (!ease) return;
    const view = list.getBoundingClientRect();
    for (const element of flipKeys()) {
      if (typeof element.animate !== 'function') continue;
      const before = from.get(element.dataset.flipKey ?? '');
      if (before === undefined) {
        // Only rows that come into view fade in: a long list (OpenRouter) would run hundreds at once.
        const rect = element.getBoundingClientRect();
        if (rect.bottom < view.top || rect.top > view.bottom) continue;
        element.animate([{ opacity: 0, transform: 'scale(0.97)' }, { opacity: 1 }], {
          duration: FLIP_MS,
          easing: ease,
        });
        continue;
      }
      const delta = before - element.getBoundingClientRect().top;
      if (Math.abs(delta) < 0.5) continue;
      element.animate([{ transform: `translateY(${delta}px)` }, { transform: 'translateY(0)' }], {
        duration: FLIP_MS,
        easing: ease,
      });
    }
  }

  /** Rows animate in once, when the picker opens; later changes to the list don't replay it. */
  const [settled, setSettled] = createSignal(false);
  const settleTimer = setTimeout(() => setSettled(true), SETTLE_MS);
  onCleanup(() => clearTimeout(settleTimer));

  const groups = createMemo(() => {
    const needle = query().trim().toLocaleLowerCase();
    const map = new Map<string | symbol, PickerModel[]>();
    const favorites: PickerModel[] = [];
    for (const item of props.models) {
      if (
        ![item.displayName, item.provider, item.tag ?? ''].some((value) =>
          value.toLocaleLowerCase().includes(needle),
        )
      )
        continue;
      const key = providerKey(item);
      if (providerFilter() !== undefined && key !== providerFilter()) continue;
      if (item.favorite) favorites.push(item);
      const group = map.get(key);
      if (group) group.push(item);
      else map.set(key, [item]);
    }
    return favorites.length > 0 ? new Map([[FAVORITES, favorites], ...map]) : map;
  });

  /**
   * Where the list is scrolled, for the groups' row windows. A provider like OpenRouter brings hundreds
   * of models; each long group mounts only the rows near the visible part, with spacers for the rest,
   * so opening stays fast and the scrollbar keeps the list's real length. Each read publishes a fresh
   * snapshot object so groups re-place their windows when rows above them changed.
   */
  const [viewport, setViewport] = createSignal<{
    readonly root: HTMLElement | undefined;
    readonly top: number;
    readonly height: number;
  }>({ root: undefined, top: 0, height: 0 });
  let viewportFrame: number | undefined;
  function readViewport() {
    viewportFrame = undefined;
    if (!list) return;
    const doc = list.ownerDocument;
    const active = doc.activeElement;
    const hadRowFocus =
      active instanceof HTMLElement &&
      list.contains(active) &&
      active.closest('[role="option"]') !== null;
    setViewport({
      root: list,
      top: list.scrollTop,
      height: list.clientHeight,
    });
    if (hadRowFocus) {
      queueMicrotask(() => {
        // Rescue focus if wheel-scrolling unmounted the focused row and dropped focus to body.
        if (!active.isConnected && (doc.activeElement === doc.body || doc.activeElement === null)) {
          list.focus({ preventScroll: true });
        }
      });
    }
  }
  /** At most one viewport read per frame while scrolling. */
  function scheduleViewport() {
    if (viewportFrame !== undefined) return;
    if (typeof requestAnimationFrame !== 'function') {
      readViewport();
      return;
    }
    viewportFrame = requestAnimationFrame(readViewport);
  }
  onCleanup(() => {
    if (viewportFrame !== undefined && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(viewportFrame);
    }
  });

  /** Flat index map over every expanded group's rows, so keyboard navigation spans unmounted rows. */
  const rowLayout = createMemo(() => {
    const offsets = new Map<string | symbol, number>();
    const sections: Array<{ readonly flatStart: number; readonly count: number }> = [];
    let total = 0;
    for (const [key, items] of groups()) {
      if (collapsed().has(key)) continue;
      offsets.set(key, total);
      sections.push({ flatStart: total, count: items.length });
      total += items.length;
    }
    return { total, offsets, sections };
  });

  /** Every provider of the current harness, with how many models it has, for the filter menu. */
  const providers = createMemo(() => {
    const map = new Map<
      string,
      { key: string; name: string; providerId?: string; count: number }
    >();
    for (const item of props.models) {
      const key = providerKey(item);
      const entry = map.get(key);
      if (entry) entry.count += 1;
      else map.set(key, { key, name: item.provider, providerId: markIdOf(item), count: 1 });
    }
    return [...map.values()];
  });

  createEffect(
    () => props.activeHarnessId,
    () => {
      setProviderFilter(undefined);
      setProvidersOpen(false);
      // A levels panel belongs to a model of the harness it was opened in.
      closeLevels();
    },
  );

  function pickProvider(key: string | undefined) {
    if (key !== providerFilter()) captureFlip();
    setProviderFilter(key);
    setProvidersOpen(false);
    providerButton.focus();
    list.scrollTop = 0;
  }

  /**
   * The menu stays mounted for its short exit, and scrolls only when its rows, measured
   * without the rising animation's offset, are taller than the room it has.
   */
  const [providerMenuShown, setProviderMenuShown] = createSignal(false);
  const [providersScroll, setProvidersScroll] = createSignal(false);
  // Lets the menu frost the page behind the picker while it is up (see the picker's styles).
  createEffect(
    () => providersOpen() || providerMenuShown(),
    (shown) => {
      const picker = list?.closest<HTMLElement>('.ura-cmp-picker');
      if (!picker) return;
      if (shown) picker.setAttribute('data-menu-glass', 'true');
      else picker.removeAttribute('data-menu-glass');
    },
  );
  createEffect(
    () => providersOpen(),
    (open) => {
      if (open) {
        setProviderMenuShown(true);
        queueMicrotask(() => {
          if (!providerMenu) return;
          const rows = providerMenu.querySelectorAll<HTMLElement>('[role="option"]');
          const last = rows[rows.length - 1];
          const content = last ? last.offsetTop + last.offsetHeight : 0;
          setProvidersScroll(content > providerMenu.clientHeight + 0.5);
          providerMenu.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
          // A short filtered list must still leave room for the whole menu below the search box.
          const menu = providerMenu.closest<HTMLElement>('.ura-cmp-provider-menu');
          if (menu) {
            const room = menu.getBoundingClientRect().bottom - list.getBoundingClientRect().top;
            if (room > list.clientHeight) list.style.minHeight = `${Math.ceil(room)}px`;
          }
        });
        const away = (event: PointerEvent) => {
          const target = event.target as Node;
          const menu = providerMenu?.closest('.ura-cmp-provider-menu');
          if (menu?.contains(target) || providerButton.contains(target)) return;
          setProvidersOpen(false);
        };
        list.ownerDocument.addEventListener('pointerdown', away, true);
        return () => list.ownerDocument.removeEventListener('pointerdown', away, true);
      }
      if (!providerMenuShown()) return;
      list.style.minHeight = '';
      if (!motionEase()) {
        setProviderMenuShown(false);
        return;
      }
      const timer = setTimeout(() => setProviderMenuShown(false), PROVIDER_MENU_EXIT_MS);
      return () => clearTimeout(timer);
    },
  );

  function moveProvider(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setProvidersOpen(false);
      providerButton.focus();
      return;
    }
    const items = Array.from(providerMenu?.querySelectorAll<HTMLElement>('[role="option"]') ?? []);
    const current = items.indexOf(event.target as HTMLElement);
    const next = {
      ArrowDown: (current + 1) % items.length,
      ArrowUp: current <= 0 ? items.length - 1 : current - 1,
      Home: 0,
      End: items.length - 1,
    }[event.key];
    if (typeof next !== 'number') return;
    event.preventDefault();
    items[next]?.focus();
  }

  function toggle(key: string | symbol) {
    // Names below a folded or opened provider slide to their new places, and opened rows fade in.
    captureFlip();
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function focusFlatRow(targetFlatIndex: number) {
    const { total, sections } = rowLayout();
    if (total === 0) return;
    const index = Math.max(0, Math.min(total - 1, targetFlatIndex));
    const existing = list.querySelector<HTMLButtonElement>(
      `[role="option"][data-flat-index="${index}"]`,
    );
    if (existing) {
      existing.focus();
      existing.scrollIntoView?.({ block: 'nearest' });
      return;
    }
    const section = sections.find(
      (entry) => index >= entry.flatStart && index < entry.flatStart + entry.count,
    );
    if (!section) return;
    const indexInGroup = index - section.flatStart;
    const groupList = list.querySelector<HTMLElement>(
      `.ura-cmp-model-list[data-flat-start="${section.flatStart}"]`,
    );
    const sample = groupList?.querySelector<HTMLElement>('.ura-cmp-model-row');
    const rowH =
      (sample ? sample.offsetHeight || sample.getBoundingClientRect().height : 0) ||
      fallbackRowHeight(groupList ?? list);
    const groupRect = groupList?.getBoundingClientRect();
    const rootRect = list.getBoundingClientRect();
    const hasLayout = Boolean(groupRect && (groupRect.height > 0 || rootRect.height > 0));
    const groupOffset = hasLayout && groupRect ? groupRect.top - rootRect.top + list.scrollTop : 0;
    const viewH = list.clientHeight > 0 ? list.clientHeight : 480;
    const rowTop = groupOffset + indexInGroup * rowH;
    const rowBottom = rowTop + rowH;
    if (index === 0) {
      list.scrollTop = 0;
    } else if (rowTop < list.scrollTop) {
      list.scrollTop = Math.max(0, rowTop);
    } else if (rowBottom > list.scrollTop + viewH) {
      list.scrollTop = Math.max(0, rowBottom - viewH);
    } else {
      list.scrollTop = Math.max(0, rowTop);
    }
    readViewport();
    flush();
    const mounted = list.querySelector<HTMLButtonElement>(
      `[role="option"][data-flat-index="${index}"]`,
    );
    mounted?.focus();
    mounted?.scrollIntoView?.({ block: 'nearest' });
  }

  function moveRow(event: KeyboardEvent) {
    const { total } = rowLayout();
    if (total === 0) return;
    const target = event.target as HTMLElement | null;
    if (target === filter) {
      const next = { ArrowDown: 0, ArrowUp: total - 1 }[event.key];
      if (typeof next !== 'number') return;
      event.preventDefault();
      focusFlatRow(next);
      return;
    }
    if (target === list) {
      const mounted = list.querySelectorAll<HTMLButtonElement>('[role="option"]');
      const firstMounted = Number(mounted[0]?.dataset.flatIndex ?? 0);
      const lastMounted = Number(mounted[mounted.length - 1]?.dataset.flatIndex ?? total - 1);
      const next = {
        ArrowDown: Number.isInteger(firstMounted) ? firstMounted : 0,
        ArrowUp: Number.isInteger(lastMounted) ? lastMounted : total - 1,
        Home: 0,
        End: total - 1,
      }[event.key];
      if (typeof next !== 'number') return;
      event.preventDefault();
      focusFlatRow(next);
      return;
    }
    const currentRaw = target?.dataset.flatIndex;
    const current = currentRaw !== undefined ? Number(currentRaw) : -1;
    if (current < 0 || !Number.isInteger(current)) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      target?.click();
      return;
    }
    const next = {
      ArrowDown: (current + 1) % total,
      ArrowUp: current <= 0 ? total - 1 : current - 1,
      Home: 0,
      End: total - 1,
    }[event.key];
    if (typeof next !== 'number') return;
    event.preventDefault();
    focusFlatRow(next);
  }

  function select(model: PickerModel) {
    if (model.providerId)
      props.onSelectModel(props.activeHarnessId, model.modelId, model.providerId);
    else props.onSelectModel(props.activeHarnessId, model.modelId);
    props.onClose();
    props.anchor?.()?.focus();
  }

  createEffect(
    () => [groups(), collapsed(), activeUnavailable(), noAvailableHarnesses()],
    () => {
      // A collapsed group's chevron turns, so drop old copies before drawing again.
      copies.clear();
      queueMicrotask(() => {
        readViewport();
        syncPin();
        playFlip();
        playResize();
      });
    },
  );

  return (
    <ComposerPopover
      open={props.open}
      bloom={props.bloom}
      onClose={props.onClose}
      anchor={props.anchor}
      id={props.id}
      align={props.align}
      placement={props.placement}
      role="dialog"
      label={t('chat.composer.model.label')}
      class="ura-cmp-picker"
      focusFirst={() => {
        if (filter) filter.focus();
        // With no harness and no Settings button, the list itself (tabindex -1) takes focus.
        else (list?.querySelector<HTMLElement>('.ura-cmp-no-harness button') ?? list)?.focus();
      }}
    >
      <div class="ura-cmp-header">
        <Show when={showStrip()}>
          <ModelHarnessStrip
            harnesses={props.harnesses}
            activeHarnessId={props.activeHarnessId}
            onSelectTab={(harnessId) => {
              // The new harness's rows fade in where the old ones were.
              if (harnessId !== props.activeHarnessId) captureFlip();
              props.onSelectTab(harnessId);
            }}
            panelId={panelId}
          />
        </Show>
        {/* With no harness on, nothing can be filtered or added: the list shows the way to Settings. */}
        <Show when={!noAvailableHarnesses()}>
          <div class="ura-cmp-filter">
            <Search class="ura-cmp-icon-sm" aria-hidden="true" />
            <input
              ref={filter}
              type="search"
              class="ura-cmp-filter-input"
              aria-label={t('chat.composer.model.filter')}
              placeholder={t('chat.composer.model.filter')}
              value={query()}
              onInput={(event) => setQuery(event.currentTarget.value)}
              onKeyDown={moveRow}
            />
            <Show when={query()}>
              <button
                type="button"
                class="ura-cmp-clear"
                aria-label={t('chat.composer.model.clearFilter')}
                onClick={() => {
                  setQuery('');
                  filter?.focus();
                }}
              >
                <X class="ura-cmp-icon-sm" aria-hidden="true" />
              </button>
            </Show>
            <button
              ref={providerButton}
              type="button"
              class="ura-cmp-filter-btn"
              aria-label={t('chat.composer.model.filterProviders')}
              data-tooltip={t('chat.composer.model.filterProviders')}
              title={t('chat.composer.model.filterProviders')}
              aria-haspopup="listbox"
              aria-expanded={providersOpen() ? 'true' : 'false'}
              data-active={providerFilter() !== undefined ? 'true' : undefined}
              onClick={() => setProvidersOpen((open) => !open)}
            >
              <Filter class="ura-cmp-icon-sm" aria-hidden="true" />
            </button>
            <Show when={providersOpen() || providerMenuShown()}>
              <div
                class="ura-cmp-provider-menu bg-glass-floating-bg backdrop-blur-glass-floating backdrop-saturate-glass-floating"
                data-closing={providersOpen() ? undefined : 'true'}
                aria-hidden={providersOpen() ? undefined : 'true'}
              >
                <div class="ura-scrollbar-frame">
                  <div
                    ref={providerMenu}
                    role="listbox"
                    aria-label={t('chat.composer.model.filterProviders')}
                    class="ura-cmp-provider-list ura-scrollbar-viewport"
                    data-scroll={providersScroll() ? 'true' : 'false'}
                  >
                    <ProviderOption
                      all
                      label={t('chat.composer.model.allProviders')}
                      count={props.models.length}
                      selected={providerFilter() === undefined}
                      onPick={() => pickProvider(undefined)}
                      onKeyDown={moveProvider}
                    />
                    <For each={providers()}>
                      {(provider) => (
                        <ProviderOption
                          label={provider.name}
                          providerId={provider.providerId}
                          count={provider.count}
                          selected={providerFilter() === provider.key}
                          onPick={() => pickProvider(provider.key)}
                          onKeyDown={moveProvider}
                        />
                      )}
                    </For>
                  </div>
                  {/* Only when the providers really don't fit: rows rising into place never count. */}
                  <Show when={providersScroll()}>
                    <FloatingScrollbar viewport={() => providerMenu} />
                  </Show>
                </div>
              </div>
            </Show>
          </div>
        </Show>
      </div>
      <div class="ura-cmp-list-wrap">
        {/* Visual copies only: a click goes to the real provider name, which screen readers reach. */}
        <div ref={pin} class="ura-cmp-pin" aria-hidden="true" />
        <div
          ref={(element: HTMLDivElement) => {
            list = element;
            setListNode(element);
            heightWatch?.observe(element);
          }}
          id={panelId}
          tabindex={-1}
          {...panelAria()}
          class="ura-cmp-list"
          data-settled={settled() ? 'true' : undefined}
          onScroll={() => {
            if (list.scrollTop > 0 && !settled()) setSettled(true);
            scheduleViewport();
            syncPin();
            if (levels()) closeLevels();
          }}
        >
          <Show
            when={groups().size > 0 && !activeUnavailable()}
            fallback={
              <Show
                when={noAvailableHarnesses()}
                fallback={
                  <div class="ura-cmp-empty" role="status">
                    {activeUnavailable() ?? t('chat.composer.model.empty')}
                  </div>
                }
              >
                <ModelPickerNoHarness
                  onOpenSettings={
                    props.onOpenHarnesses
                      ? () => {
                          props.onClose();
                          props.onOpenHarnesses?.();
                        }
                      : undefined
                  }
                />
              </Show>
            }
          >
            <For each={[...groups().keys()]}>
              {(key) => (
                <ModelPickerGroup
                  label={
                    key === FAVORITES
                      ? t('chat.composer.model.favorites')
                      : (groups().get(key)?.[0]?.provider ?? '')
                  }
                  favorite={key === FAVORITES}
                  providerId={key === FAVORITES ? undefined : markIdOf(groups().get(key)?.[0])}
                  models={groups().get(key) ?? []}
                  viewport={viewport}
                  flatStart={rowLayout().offsets.get(key)}
                  collapsed={collapsed().has(key)}
                  onCollapse={() => toggle(key)}
                  selectedModelId={props.selectedModelId}
                  selectedProviderId={props.selectedProviderId}
                  onSelect={select}
                  onFavorite={(model) => {
                    captureFlip();
                    if (model.providerId)
                      props.onToggleFavorite(
                        props.activeHarnessId,
                        model.modelId,
                        model.providerId,
                      );
                    else props.onToggleFavorite(props.activeHarnessId, model.modelId);
                  }}
                  onRowKey={moveRow}
                  onLevels={props.onSelectEffort ? openLevels : undefined}
                  onLevelsLeave={leaveLevels}
                  levelsArrow={levels()?.arrow}
                />
              )}
            </For>
          </Show>
        </div>
      </div>
      <div class="ura-cmp-footer">
        <button
          type="button"
          class="ura-cmp-footer-btn"
          aria-label={t('chat.composer.model.addProvider')}
          data-tooltip={t('chat.composer.model.addProvider')}
          onClick={() => {
            props.onClose();
            props.onAddProvider();
          }}
        >
          <Plus class="ura-cmp-icon-sm" aria-hidden="true" />
        </button>
        <Show when={props.onOpenProviders}>
          <button
            type="button"
            class="ura-cmp-footer-btn"
            aria-label={t('chat.composer.model.providerSettings')}
            data-tooltip={t('chat.composer.model.providerSettings')}
            onClick={() => {
              props.onClose();
              props.onOpenProviders?.();
            }}
          >
            <Settings05 class="ura-cmp-icon-sm" aria-hidden="true" />
          </button>
        </Show>
        <Show when={props.onOpenHarnesses}>
          <button
            type="button"
            class="ura-cmp-footer-btn"
            aria-label={t('chat.composer.model.harnessSettings')}
            data-tooltip={t('chat.composer.model.harnessSettings')}
            onClick={() => {
              props.onClose();
              props.onOpenHarnesses?.();
            }}
          >
            <Settings class="ura-cmp-icon-sm" aria-hidden="true" />
          </button>
        </Show>
      </div>
      <ComposerPopover
        open={Boolean(levels())}
        onClose={() => closeLevels()}
        anchor={() => {
          const open = levels();
          if (!open) return undefined;
          return open.side === 'right' ? (open.arrow.parentElement ?? open.arrow) : open.arrow;
        }}
        placement={shownLevels()?.side === 'down' ? 'down' : 'right'}
        align="end"
        offsetPx={shownLevels()?.offset}
        subpanel
        role="menu"
        label={t('chat.composer.model.levels', {
          model: shownLevels()?.model.displayName ?? '',
        })}
        class="ura-cmp-levels"
        onPointerEnter={keepLevels}
        onPointerLeave={() => {
          if (levels()?.how === 'hover') leaveLevels();
        }}
      >
        <div ref={levelsMenu} class="ura-cmp-levels-list">
          <div class="ura-cmp-levels-title">
            <span class="ura-cmp-levels-kicker">{t('chat.composer.effort.label')}</span>
            <span class="ura-cmp-levels-model">{shownLevels()?.model.displayName}</span>
          </div>
          <For each={shownLevels()?.model.efforts ?? []}>
            {(effort) => {
              const meta = effortMeta(effort);
              const model = () => shownLevels()?.model;
              return (
                <button
                  type="button"
                  role="menuitemradio"
                  class="ura-cmp-option ura-cmp-level"
                  onKeyDown={moveLevel}
                  tabindex={-1}
                  aria-checked={
                    model() && levelChecked(model() as PickerModel, effort) ? 'true' : 'false'
                  }
                  onClick={() => {
                    const target = model();
                    if (target) pickLevel(target, effort);
                  }}
                >
                  <span class={meta.toneClass}>{t(meta.labelKey)}</span>
                  <Show when={model() && levelChecked(model() as PickerModel, effort)}>
                    <Check class="ura-cmp-icon-sm ml-auto" aria-hidden="true" />
                  </Show>
                </button>
              );
            }}
          </For>
        </div>
      </ComposerPopover>
    </ComposerPopover>
  );
}

function providerKey(model: PickerModel): string {
  return JSON.stringify([model.providerId ?? null, model.provider]);
}

function ProviderOption(props: {
  label: string;
  all?: boolean;
  providerId?: string;
  count: number;
  selected: boolean;
  onPick: () => void;
  onKeyDown: (event: KeyboardEvent) => void;
}): JSX.Element {
  return (
    <button
      type="button"
      role="option"
      class="ura-cmp-provider-option"
      aria-selected={props.selected ? 'true' : 'false'}
      tabindex={props.selected ? 0 : -1}
      onClick={() => props.onPick()}
      onKeyDown={(event) => props.onKeyDown(event)}
    >
      <Show
        when={!props.all}
        fallback={<Filter class="ura-cmp-icon-sm ura-cmp-provider-plug" aria-hidden="true" />}
      >
        <ProviderMark providerId={props.providerId} />
      </Show>
      <span class="ura-cmp-provider-name">{props.label}</span>
      <span class="ura-cmp-provider-count">{props.count}</span>
      <Check
        class="ura-cmp-icon-sm ura-cmp-provider-check"
        aria-hidden="true"
        data-shown={props.selected ? 'true' : 'false'}
      />
    </button>
  );
}
