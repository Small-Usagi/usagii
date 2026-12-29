import { ownerWindowOf } from '../../lib/own-window';
import { VIEWPORT_FROZEN_ATTR } from '../motion/viewport-freeze';

/**
 * Makes another window's empty document look and behave like the page's own.
 *
 * @primitive document-mirror (`linkDomClasses`, `mirrorDocument`, `restoreShadowStyles`)
 * @invariants
 * - Only reads the page's document; every change goes to the other one or to the moved element.
 * - `mirrorDocument` keeps following the page until `stop`.
 * @consumers `DetachedWindowHost.tsx`, `PierreFileView`
 */
const STYLE_LOAD_TIMEOUT_MS = 2000;

/**
 * Makes the page's own `instanceof` checks true for nodes and events of another window. Elements the browser first
 * meets there get that window's classes, so `target instanceof Element` would fail for half of a moved view.
 */
export function linkDomClasses(target: Window): void {
  const own = window as unknown as Record<string, unknown>;
  const other = target as unknown as Record<string, unknown>;
  for (const name of Object.getOwnPropertyNames(window)) {
    if (!/^[A-Z]/.test(name)) continue;
    const base = own[name] as { prototype?: object } | undefined;
    const twin = other[name] as { prototype?: object } | undefined;
    if (typeof base !== 'function' || typeof twin !== 'function' || base === twin) continue;
    const basePrototype = (base as { prototype?: object }).prototype;
    const twinPrototype = (twin as { prototype?: object }).prototype;
    if (!basePrototype || !twinPrototype || basePrototype === twinPrototype) continue;
    const isDomClass =
      basePrototype === Node.prototype ||
      basePrototype instanceof Node ||
      basePrototype === Event.prototype ||
      basePrototype instanceof Event;
    if (isDomClass) Object.setPrototypeOf(twinPrototype, basePrototype);
  }
}

/** The rules of the page's constructed stylesheets, which cannot be shared between documents. */
function constructedCss(): string {
  return [...(document.adoptedStyleSheets ?? [])]
    .flatMap((sheet) => [...sheet.cssRules].map((rule) => rule.cssText))
    .join('\n');
}

/**
 * Copies the page's styles and theme attributes into `target` and keeps them the same.
 *
 * @returns `ready`, which settles once the copied stylesheets are loaded (or after two seconds), and `stop`.
 */
export function mirrorDocument(target: Document): {
  readonly ready: Promise<void>;
  readonly stop: () => void;
} {
  const loads: Promise<void>[] = [];
  const copies = new Map<Element, Element>();
  const constructed = target.createElement('style');

  const copyStyle = (source: Element): Element => {
    const copy = target.importNode(source, true);
    if (source instanceof HTMLLinkElement) {
      copy.setAttribute('href', source.href);
      loads.push(
        new Promise((resolve) => {
          copy.addEventListener('load', () => resolve(), { once: true });
          copy.addEventListener('error', () => resolve(), { once: true });
        }),
      );
    }
    return copy;
  };

  /** Rebuilds only what changed: appending a node that is already there would reload its stylesheet. */
  const syncStyles = (changed: ReadonlySet<Element>): void => {
    const sources = [...document.head.querySelectorAll('style, link[rel="stylesheet"]')];
    for (const [source, copy] of copies) {
      if (sources.includes(source)) continue;
      copy.remove();
      copies.delete(source);
    }
    let previous: Element | null = null;
    for (const source of sources) {
      let copy = copies.get(source);
      if (!copy || changed.has(source)) {
        const fresh = copyStyle(source);
        if (copy) copy.replaceWith(fresh);
        else if (previous) previous.after(fresh);
        else target.head.prepend(fresh);
        copies.set(source, fresh);
        copy = fresh;
      }
      previous = copy;
    }
  };

  const syncAttributes = (): void => {
    const root = document.documentElement;
    for (const name of target.documentElement.getAttributeNames()) {
      if (!root.hasAttribute(name)) target.documentElement.removeAttribute(name);
    }
    for (const { name, value } of root.attributes) {
      // The main window being minimized says nothing about this one.
      if (name !== VIEWPORT_FROZEN_ATTR) target.documentElement.setAttribute(name, value);
    }
    target.body.className = document.body.className;
    const css = constructedCss();
    if (constructed.textContent !== css) constructed.textContent = css;
  };

  syncStyles(new Set());
  target.head.append(constructed);
  syncAttributes();

  const styleObserver = new MutationObserver((records) => {
    const changed = new Set<Element>();
    for (const record of records) {
      const el = record.target instanceof Element ? record.target : record.target.parentElement;
      const style = el?.closest('style, link');
      if (style) changed.add(style);
    }
    syncStyles(changed);
  });
  styleObserver.observe(document.head, { childList: true, subtree: true, characterData: true });
  const attributeObserver = new MutationObserver(syncAttributes);
  attributeObserver.observe(document.documentElement, { attributes: true });
  attributeObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });

  const loaded = Promise.all(loads).then(() => undefined);
  const timeout = new Promise<void>((resolve) => setTimeout(resolve, STYLE_LOAD_TIMEOUT_MS));
  return {
    ready: Promise.race([loaded, timeout]),
    stop: () => {
      styleObserver.disconnect();
      attributeObserver.disconnect();
    },
  };
}

/**
 * Gives a custom element its constructed stylesheets back after it moved to another window: the browser drops them
 * because they belong to the document that built them.
 */
export function restoreShadowStyles(host: Element): void {
  const root = host.shadowRoot;
  if (!root || root.adoptedStyleSheets.length > 0) return;
  const sheets = document.createElement(host.localName).shadowRoot?.adoptedStyleSheets ?? [];
  if (host.ownerDocument === document) {
    root.adoptedStyleSheets = [...sheets];
    return;
  }
  const { CSSStyleSheet: TargetSheet } = ownerWindowOf(host);
  root.adoptedStyleSheets = [...sheets].map((sheet) => {
    const copy = new TargetSheet();
    copy.replaceSync([...sheet.cssRules].map((rule) => rule.cssText).join('\n'));
    return copy;
  });
}
