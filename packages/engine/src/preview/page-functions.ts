/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * Functions evaluated inside the CDP isolated world through `Runtime.callFunctionOn`.
 *
 * Each is sent as `fn.toString()`, so it must be self-contained: no imports, no module-level
 * names, no helpers from this file. `this` is the target element.
 */

export interface TargetInspection {
  readonly ok: boolean;
  readonly why?: string;
  readonly origin: string;
  readonly topLevel: boolean;
  readonly tagName: string;
  readonly inputType: string;
  readonly fieldLabel: string;
}

/** Decides whether an element is an editable field that the user can really see. */
export function inspectCredentialTarget(this: Element): TargetInspection {
  const el = this as HTMLInputElement;
  const view = window;
  const tagName = (el.tagName || '').toLowerCase();
  const inputType = tagName === 'input' ? (el.type || 'text').toLowerCase() : '';
  const label =
    el.getAttribute?.('aria-label') ||
    el.labels?.[0]?.textContent ||
    el.getAttribute?.('placeholder') ||
    el.getAttribute?.('name') ||
    '';
  const base = {
    origin: view.location.origin,
    topLevel: view.top === view,
    tagName,
    inputType,
    fieldLabel: label.replace(/\s+/g, ' ').trim().slice(0, 80),
  };
  const no = (why: string) => ({ ok: false, why, ...base });
  if (!el.isConnected || el.ownerDocument !== document) return no('detached');
  const textTypes = ['text', 'password', 'email', 'tel', 'number', 'url', 'search'];
  if (tagName !== 'textarea' && !(tagName === 'input' && textTypes.includes(inputType))) {
    return no('not_editable');
  }
  if (el.matches(':disabled') || el.readOnly) return no('not_editable');
  // Opacity and clipping are not inherited in computed style, so walk every ancestor.
  let opacity = 1;
  let node: Element | null = el;
  while (node) {
    const style = view.getComputedStyle(node);
    if (style.display === 'none') return no('hidden');
    opacity *= Number.parseFloat(style.opacity || '1');
    node =
      node.assignedSlot ?? node.parentElement ?? (node.getRootNode() as ShadowRoot).host ?? null;
  }
  if (opacity < 0.1) return no('hidden');
  const own = view.getComputedStyle(el);
  if (own.visibility === 'hidden' || own.visibility === 'collapse') return no('hidden');
  const rect = el.getBoundingClientRect();
  if (rect.width < 4 || rect.height < 4) return no('hidden');
  if (
    rect.right <= 0 ||
    rect.bottom <= 0 ||
    rect.left >= view.innerWidth ||
    rect.top >= view.innerHeight
  ) {
    return no('offscreen');
  }
  // Something drawn over the field means the user would not be looking at what is filled.
  let hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
  while (hit?.shadowRoot) {
    const inner = hit.shadowRoot.elementFromPoint(
      rect.left + rect.width / 2,
      rect.top + rect.height / 2,
    );
    if (!inner || inner === hit) break;
    hit = inner;
  }
  if (hit !== el && !(hit && el.labels && Array.from(el.labels).some((l) => l.contains(hit)))) {
    return no('covered');
  }
  return { ok: true, ...base };
}

/** Scrolls a credential field into view before it is inspected. */
export function revealTarget(this: Element): void {
  this.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' as ScrollBehavior });
}

export type ClickPointResult =
  | { readonly ok: true; readonly x: number; readonly y: number }
  | {
      readonly ok: false;
      readonly why: 'occluded' | 'disabled' | 'hidden' | 'detached';
      readonly occluder?: { readonly tag: string; readonly role: string | null };
    };

/** Finds a point of the element that a real pointer would hit: center, corners, then edges. */
export function resolveClickPointInFrame(this: Element): ClickPointResult {
  if (!this.isConnected) return { ok: false, why: 'detached' };
  if (this.matches(':disabled') || this.getAttribute('aria-disabled') === 'true') {
    return { ok: false, why: 'disabled' };
  }
  const style = window.getComputedStyle(this);
  if (style.visibility === 'hidden' || style.display === 'none')
    return { ok: false, why: 'hidden' };
  let occluder: { tag: string; role: string | null } | undefined;
  let sawArea = false;

  const topmostAt = (x: number, y: number): Element | null => {
    let scope: Document | ShadowRoot = document;
    let hit: Element | null = null;
    for (;;) {
      // Hit testing already skips `pointer-events: none`; the check covers engines that do not.
      const next: Element | undefined = scope
        .elementsFromPoint(x, y)
        .find((node) => window.getComputedStyle(node).pointerEvents !== 'none');
      if (!next || next === hit) return hit;
      hit = next;
      if (!next.shadowRoot) return hit;
      scope = next.shadowRoot;
    }
  };
  const belongs = (hit: Element): boolean => {
    let node: Node | null = hit;
    while (node) {
      if (node === this) return true;
      node = node.parentNode ?? (node as ShadowRoot).host ?? null;
    }
    return false;
  };

  const sample = (): { x: number; y: number } | null => {
    for (const rect of Array.from(this.getClientRects())) {
      if (rect.width < 1 || rect.height < 1) continue;
      sawArea = true;
      const insetX = Math.min(4, rect.width / 4);
      const insetY = Math.min(4, rect.height / 4);
      const xs = [rect.left + insetX, rect.left + rect.width / 2, rect.right - insetX] as const;
      const ys = [rect.top + insetY, rect.top + rect.height / 2, rect.bottom - insetY] as const;
      const grid = [
        [xs[1], ys[1]],
        [xs[0], ys[0]],
        [xs[2], ys[0]],
        [xs[0], ys[2]],
        [xs[2], ys[2]],
        [xs[1], ys[0]],
        [xs[2], ys[1]],
        [xs[1], ys[2]],
        [xs[0], ys[1]],
      ] as const;
      for (const [x, y] of grid) {
        if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) continue;
        const hit = topmostAt(x, y);
        if (!hit) continue;
        if (belongs(hit)) return { x, y };
        occluder ??= { tag: hit.tagName.toLowerCase(), role: hit.getAttribute('role') };
      }
    }
    return null;
  };

  let point = sample();
  if (!point) {
    this.scrollIntoView({
      block: 'center',
      inline: 'center',
      behavior: 'instant' as ScrollBehavior,
    });
    occluder = undefined;
    point = sample();
  }
  if (point) return { ok: true, ...point };
  if (!sawArea) return { ok: false, why: 'hidden' };
  return { ok: false, why: 'occluded', ...(occluder ? { occluder } : {}) };
}

/** Maps a child-frame point through its `<iframe>` element and checks nothing covers it there. */
export function mapPointThroughFrame(this: Element, x: number, y: number): ClickPointResult {
  const at = (): [number, number] => {
    const rect = this.getBoundingClientRect();
    return [rect.left + this.clientLeft + x, rect.top + this.clientTop + y];
  };
  let [px, py] = at();
  if (px < 0 || py < 0 || px >= window.innerWidth || py >= window.innerHeight) {
    // Visible inside its frame, but the frame itself is scrolled out of view.
    window.scrollBy({
      left: px - window.innerWidth / 2,
      top: py - window.innerHeight / 2,
      behavior: 'instant' as ScrollBehavior,
    });
    [px, py] = at();
  }
  let hit = document.elementFromPoint(px, py);
  while (hit?.shadowRoot) {
    const inner: Element | null = hit.shadowRoot.elementFromPoint(px, py);
    if (!inner || inner === hit) break;
    hit = inner;
  }
  if (hit === this) return { ok: true, x: px, y: py };
  return {
    ok: false,
    why: 'occluded',
    ...(hit
      ? { occluder: { tag: hit.tagName.toLowerCase(), role: hit.getAttribute('role') } }
      : {}),
  };
}

/** Focuses the element and optionally selects its content; true when it really has focus. */
export function focusTarget(this: Element, select: boolean): boolean {
  const el = this as HTMLInputElement;
  el.focus();
  const active = (el.getRootNode() as Document | ShadowRoot).activeElement;
  if (active !== el && !el.contains(active)) return false;
  if (select) {
    if (typeof el.select === 'function') el.select();
    else window.getSelection()?.selectAllChildren(el);
  }
  return true;
}

export type AtomicFillResult = 'filled' | 'binding_mismatch' | 'not_accepted';

/**
 * Sets a field in one step through the native prototype setter, so no key events exist to log and
 * no focus change can redirect it. Origin and connection are re-checked in the same task as the
 * write; the element's visibility was re-checked by `inspectCredentialTarget` just before.
 */
export async function fillAtomically(
  this: Element,
  value: string,
  expectedOrigin: string,
): Promise<AtomicFillResult> {
  const el = this as HTMLInputElement;
  if (!el.isConnected || el.ownerDocument !== document) return 'binding_mismatch';
  if (window.location.origin !== expectedOrigin) return 'binding_mismatch';
  if (el.matches(':disabled') || el.readOnly) return 'binding_mismatch';
  const proto =
    el.tagName.toLowerCase() === 'textarea'
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (!setter) return 'not_accepted';
  setter.call(el, value);
  el.dispatchEvent(
    new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText' }),
  );
  el.dispatchEvent(new Event('change', { bubbles: true }));
  // Controlled inputs may restore their old value on the next render.
  await new Promise((resolve) => setTimeout(resolve, 30));
  return el.value === value ? 'filled' : 'not_accepted';
}

/** Whether the field now holds exactly `value`. Reports only the comparison. */
export function fieldHolds(this: Element, value: string): boolean {
  return (this as HTMLInputElement).value === value;
}

/** Empties a field after a canceled or failed fill, so a partial value cannot be read back. */
export function clearField(this: Element): void {
  const el = this as HTMLInputElement;
  const proto =
    el.tagName.toLowerCase() === 'textarea'
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, '');
  el.dispatchEvent(
    new InputEvent('input', { bubbles: true, composed: true, inputType: 'deleteContent' }),
  );
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

/** Submits the element's form the way a submit button would. False when it has no form. */
export function submitForm(this: Element): boolean {
  const form = (this as HTMLInputElement).form ?? this.closest('form');
  if (!form) return false;
  form.requestSubmit();
  return true;
}

/** Scrolls the element into view, or the page by most of a screen. */
export function scrollTarget(this: Element, direction: string): void {
  if (direction === 'up' || direction === 'down') {
    window.scrollBy({ top: (direction === 'up' ? -0.8 : 0.8) * window.innerHeight });
  } else {
    this.scrollIntoView({ block: 'center', inline: 'center' });
  }
}

/**
 * Reports trusted user input through the isolated world's private binding. `pointerDepth` and
 * `keyDepth` are raised only around the engine's own dispatches of that kind, so a real key press
 * during an agent click is still seen. `isTrusted` rejects events that page script synthesizes.
 */
export function installHumanInputListener(bindingName: string): void {
  const world = globalThis as unknown as Record<string, unknown> & {
    __usagiiInput?: { pointerDepth: number; keyDepth: number };
  };
  if (world.__usagiiInput) return;
  const depth = { pointerDepth: 0, keyDepth: 0 };
  world.__usagiiInput = depth;
  const report = (event: Event): void => {
    if (!event.isTrusted) return;
    const kind = event.type === 'keydown' || event.type === 'paste' ? 'key' : 'pointer';
    if ((kind === 'key' ? depth.keyDepth : depth.pointerDepth) > 0) return;
    (world[bindingName] as ((payload: string) => void) | undefined)?.(kind);
  };
  for (const type of ['pointerdown', 'keydown', 'wheel', 'paste']) {
    window.addEventListener(type, report, { capture: true, passive: true });
  }
}

/**
 * Draws one temporary box over the element: a labeled outline, or an opaque mask when `label` is
 * empty. The overlay lives in a closed shadow root in the top layer, so it also covers modal
 * dialogs, and takes no pointer events. `clearOverlay` removes all of it.
 */
export function drawOverlayBox(this: Element, label: string): void {
  const world = globalThis as unknown as {
    __usagiiOverlay?: { host: HTMLElement; root: ShadowRoot };
  };
  const rect = this.getBoundingClientRect();
  if (rect.width < 1 || rect.height < 1) return;
  let overlay = world.__usagiiOverlay;
  if (!overlay?.host.isConnected) {
    const host = document.createElement('div');
    host.setAttribute('popover', 'manual');
    host.style.cssText =
      'all:initial!important;position:absolute!important;inset:0 auto auto 0!important;width:0!important;height:0!important;margin:0!important;border:0!important;padding:0!important;overflow:visible!important;background:transparent!important;pointer-events:none!important;z-index:2147483647!important';
    overlay = { host, root: host.attachShadow({ mode: 'closed' }) };
    world.__usagiiOverlay = overlay;
    document.documentElement.append(host);
    host.showPopover?.();
  }
  const origin = overlay.host.getBoundingClientRect();
  const box = document.createElement('div');
  const pad = label ? 0 : 2;
  box.style.cssText = `position:absolute;box-sizing:border-box;left:${rect.left - origin.left - pad}px;top:${rect.top - origin.top - pad}px;width:${rect.width + pad * 2}px;height:${rect.height + pad * 2}px;${label ? 'outline:2px solid #d6336c' : 'background:#555'}`;
  if (label) {
    const badge = document.createElement('span');
    badge.textContent = label;
    badge.style.cssText =
      'position:absolute;left:0;top:0;padding:0 3px;background:#d6336c;color:#fff;font:bold 11px/14px sans-serif;white-space:nowrap';
    box.append(badge);
  }
  overlay.root.append(box);
}

/** Removes everything `drawOverlayBox` added to this frame. */
export function clearOverlay(): void {
  const world = globalThis as unknown as { __usagiiOverlay?: { host: HTMLElement } };
  world.__usagiiOverlay?.host.remove();
  delete world.__usagiiOverlay;
}
