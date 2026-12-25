import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, For, untrack } from 'solid-js';
import { IndexPageTool } from './IndexTabsHost';

/** One tab of {@link SectionTabs}. */
export interface SectionTab {
  readonly id: string;
  readonly label: string;
}

/** Props for {@link SectionTabs}. */
export interface SectionTabsProps {
  readonly ariaLabel: string;
  readonly tabs: readonly SectionTab[];
  /** Maps a tab id to the DOM id of its section; without it the strip only reports `onChange`. */
  readonly sectionId?: (id: string) => string;
  /** The chosen tab, for a strip that filters the page; it then reports `onChange` instead of following the scroll. */
  readonly value?: string;
  readonly onChange?: (id: string) => void;
  /** Small tools (e.g. `<ExpandingSearch />`) at the end of the tab row, before the host's page tool. */
  readonly tools?: JSX.Element;
  /** A wider control the page places over the strip itself; it stays put with it while the page scrolls. */
  readonly trailing?: JSX.Element;
  /** Runs before the jump, e.g. to bring back sections a filter removed. */
  readonly onSelect?: () => void;
}

/**
 * @primitive SectionTabs
 * @invariants
 * - Sticky tab strip over one scrolling page inside `<IndexTabsHost />`: the section passing under the strip is the
 *   current tab, and choosing a tab scrolls to its section. Sections stay mounted, so search anchors keep working.
 * - Navigation, not ARIA tabs: a `<nav>` of buttons with `aria-current`.
 * - The accent line spans the active label and slides with `--ura-ease-expo-out`; reduced motion places it at once.
 * - The row ends with `tools` and the host's `<IndexPageTool />`; tabs wrap before they run into them.
 * - With `value` and `onChange` it is a plain controlled strip for pages that filter instead of scroll.
 * - Zero `features/*` imports.
 * @consumers `<PropertyPage />` (Settings pages)
 */
export function SectionTabs(props: SectionTabsProps): JSX.Element {
  const [spied, setActive] = createSignal(untrack(() => props.tabs[0]?.id ?? ''));
  const active = () => props.value ?? spied();
  const [listEl, setListEl] = createSignal<HTMLDivElement>();
  const [lineEl, setLineEl] = createSignal<HTMLSpanElement>();
  let lockUntil = 0;
  /** Where a clicked tab jumps to: it stays active until the page is scrolled away from there. */
  let jumpTop: number | undefined;

  const scroller = (): HTMLElement | null =>
    listEl()?.closest<HTMLElement>('.ura-index-sheet-body') ?? null;

  // Scroll-spy: the last section whose top has passed the tab strip is active.
  // The ref fires before the strip is attached, so the scroll body is resolved per event: one capture listener on
  // the document (scroll does not bubble) that only reacts to the sheet body this strip lives in.
  createEffect(
    () => ({ list: listEl(), sectionId: props.sectionId }),
    ({ list, sectionId }) => {
      if (!list || !sectionId) return;
      const onScroll = (event: Event) => {
        const root = scroller();
        if (!root || event.target !== root) return;
        if (jumpTop !== undefined) {
          if (Math.abs(root.scrollTop - jumpTop) < 2) {
            lockUntil = 0;
            return;
          }
          if (performance.now() < lockUntil) return;
          jumpTop = undefined;
        }
        // Short trailing sections never reach the strip, so over the last screenful of travel the activation edge
        // sweeps from under the strip down to the bottom of the view, handing each of them the tab in order.
        const top = list.getBoundingClientRect().bottom + 24;
        const bottom = root.getBoundingClientRect().bottom - 8;
        const maxScroll = root.scrollHeight - root.clientHeight;
        const span = Math.min(root.clientHeight, maxScroll);
        const progress = span > 0 ? Math.max(0, (root.scrollTop - (maxScroll - span)) / span) : 0;
        const edge = top + (bottom - top) * Math.min(1, progress);
        let current = props.tabs[0]?.id ?? '';
        for (const tab of props.tabs) {
          const el = document.getElementById(sectionId(tab.id));
          if (el && el.getBoundingClientRect().top <= edge) current = tab.id;
        }
        setActive(current);
      };
      document.addEventListener('scroll', onScroll, { capture: true, passive: true });
      return () => document.removeEventListener('scroll', onScroll, { capture: true });
    },
  );

  // Slide the accent line under the active tab.
  createEffect(
    () => ({ id: active(), list: listEl(), line: lineEl() }),
    ({ id, list, line }) => {
      if (!list || !line) return;
      const tab = list.querySelector<HTMLElement>(`[data-anchor="${id}"]`);
      if (!tab) return;
      // The line spans the label, so it stops at the tab's own padding.
      const place = () => {
        const inset = Number.parseFloat(getComputedStyle(tab).paddingInlineStart) || 0;
        // Tabs wrap in a narrow window: lift the line from the last row to the tab's own.
        const bottom = (element: HTMLElement) => element.offsetTop + element.offsetHeight;
        const last = list.querySelector<HTMLElement>(
          '[data-anchor]:nth-last-child(1 of [data-anchor])',
        );
        const lift = last ? bottom(tab) - bottom(last) : 0;
        line.style.transform = `translate(${tab.offsetLeft + inset}px, ${lift}px)`;
        // A real width: a stretched 1px line is rounded to whole screen pixels first and ends up short.
        line.style.width = `${Math.max(tab.offsetWidth - inset * 2, 8)}px`;
      };
      place();
      // Tabs change width when the font arrives, the active label turns bold or the interface is resized.
      const observer = new ResizeObserver(place);
      observer.observe(list);
      for (const child of list.querySelectorAll('[data-anchor]')) observer.observe(child);
      return () => observer.disconnect();
    },
  );

  const go = (id: string) => {
    if (props.onChange) {
      props.onChange(id);
      scroller()?.scrollTo(0, 0);
      return;
    }
    props.onSelect?.();
    setActive(id);
    const root = scroller();
    const target = props.sectionId ? document.getElementById(props.sectionId(id)) : null;
    const list = listEl();
    if (!root || !target || !list) return;
    const reduce = document.documentElement.getAttribute('data-reduced-motion') === 'true';
    const top =
      target.getBoundingClientRect().top -
      root.getBoundingClientRect().top +
      root.scrollTop -
      (list.closest<HTMLElement>('.ura-section-tabs') ?? list).offsetHeight -
      12;
    jumpTop = Math.min(Math.max(0, top), root.scrollHeight - root.clientHeight);
    lockUntil = performance.now() + 1200;
    root.scrollTo({ top: jumpTop, behavior: reduce ? 'auto' : 'smooth' });
  };

  return (
    <nav class="ura-section-tabs" aria-label={props.ariaLabel}>
      <div class="ura-section-tabs-row">
        <div ref={setListEl} class="ura-tabs-list">
          <For each={props.tabs}>
            {(tab) => (
              <button
                type="button"
                class="ura-tabs-tab"
                data-anchor={tab.id}
                aria-current={active() === tab.id ? 'true' : undefined}
                onClick={() => go(tab.id)}
              >
                {tab.label}
              </button>
            )}
          </For>
          <span ref={setLineEl} class="ura-section-tabs-line" aria-hidden="true" />
        </div>
        <div class="ura-section-tabs-tools">
          {props.tools}
          <IndexPageTool />
        </div>
      </div>
      {props.trailing}
    </nav>
  );
}
