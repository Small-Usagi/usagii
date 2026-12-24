/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import type { ActiveAnnotationMode, AnnotationLabels, AnnotationTheme } from '@usagii/shared';
import { getStroke } from 'perfect-freehand';
import {
  type Box,
  boxInTopFrame,
  boxOf,
  type DomTarget,
  deepestAt,
  describeTarget,
  outlinePath,
  overlapArea,
  strokesBounds,
  targetsInRegion,
} from './annotation-dom';

/**
 * Page side of the annotation tools. Bundled by `scripts/build-annotation-overlay.ts` and evaluated
 * in the engine's CDP isolated world, so page script can neither see nor call any of this.
 */

export interface OverlayConfig {
  readonly binding: string;
  readonly mode: ActiveAnnotationMode;
  readonly pinned: boolean;
  /** Where the user last left the palette. */
  readonly palette?: { readonly x: number; readonly y: number };
  readonly theme: AnnotationTheme;
  readonly labels: AnnotationLabels;
  readonly maxComment: number;
}

export interface OverlayCommit {
  readonly type: 'commit';
  readonly seq: number;
  readonly mode: ActiveAnnotationMode;
  readonly pinned: boolean;
  readonly comment: string;
  readonly url: string;
  readonly viewport: { readonly width: number; readonly height: number; readonly dpr: number };
  readonly region: Box;
  readonly targets: readonly DomTarget[];
}

export type OverlayMessage =
  | OverlayCommit
  | { readonly type: 'off' }
  | { readonly type: 'editing'; readonly editing: boolean }
  | { readonly type: 'pinned'; readonly pinned: boolean }
  | { readonly type: 'mode'; readonly mode: ActiveAnnotationMode }
  | { readonly type: 'palette'; readonly x: number; readonly y: number };

type Point = [number, number, number];

const SVG = 'http://www.w3.org/2000/svg';
const HOST_STYLE =
  'all:initial!important;position:fixed!important;inset:0!important;width:100vw!important;height:100vh!important;max-width:none!important;max-height:none!important;margin:0!important;border:0!important;padding:0!important;overflow:hidden!important;background:transparent!important;z-index:2147483647!important;';
/** Events the page must not see while they belong to the overlay. */
const BLOCKED_EVENTS = [
  'pointerdown',
  'pointermove',
  'pointerup',
  'pointercancel',
  'pointerover',
  'pointerout',
  'mousedown',
  'mousemove',
  'mouseup',
  'mouseover',
  'mouseout',
  'click',
  'dblclick',
  'auxclick',
  'contextmenu',
  'touchstart',
  'touchmove',
  'touchend',
  'keydown',
  'keypress',
  'keyup',
  'beforeinput',
  'input',
  'compositionstart',
  'compositionupdate',
  'compositionend',
  'copy',
  'cut',
  'paste',
  'focusin',
  'focusout',
  'dragstart',
  'drop',
] as const;

// Text styles sit on the parts: the host's `all:initial!important` beats any `:host` rule.
const CSS = `
*{box-sizing:border-box}
.bar,.pal{font:500 13px/18px var(--a-font);color:var(--a-text)}
svg.ink{position:absolute;inset:0;width:100%;height:100%;overflow:visible;pointer-events:none}
.ink path{fill:var(--a-accent);stroke:#0006;stroke-width:.75}
.box{position:absolute;border:1px solid var(--a-accent);outline:1px solid #0006;background:color-mix(in srgb,var(--a-accent) 16%,transparent);border-radius:2px;pointer-events:none}
.tag{position:absolute;max-width:min(320px,90vw);height:20px;padding:0 8px;border-radius:9999px;background:var(--a-accent);color:var(--a-on);font:600 11px/20px var(--a-font);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;pointer-events:none}
.bar{position:absolute;display:flex;align-items:flex-end;gap:2px;width:min(400px,calc(100vw - 16px));padding:3px 4px 3px 12px;border:1px solid var(--a-border);border-radius:18px;background:var(--a-surface);box-shadow:0 8px 20px -6px #0006;cursor:default;transform-origin:16px 0;animation:pop .3s cubic-bezier(.2,1.25,.4,1)}
.bar[data-still],.pal[data-still]{animation:none}
.bar:focus-within{border-color:var(--a-accent)}
.pal{position:absolute;display:flex;align-items:center;gap:2px;height:36px;padding:3px;border:1px solid var(--a-border);border-radius:9999px;background:var(--a-surface);box-shadow:0 8px 20px -6px #0006;cursor:default;touch-action:none;transform-origin:85% 0;animation:pop .3s cubic-bezier(.2,1.25,.4,1)}
.sep{flex:none;width:1px;height:16px;margin:0 3px;background:var(--a-border);opacity:.5}
button.grip{width:22px;color:var(--a-muted);cursor:grab}
.pal[data-drag] button.grip{cursor:grabbing}
button.grip svg{fill:currentColor;stroke:none}
@keyframes pop{from{transform:scale(.9);opacity:0}}
textarea{flex:1;min-width:0;height:28px;max-height:84px;margin:0;padding:5px 0;border:0;outline:0;resize:none;overflow:hidden;scrollbar-width:none;background:none;color:inherit;font:inherit;font-weight:400;caret-color:var(--a-accent)}
textarea::placeholder{color:var(--a-muted);opacity:1}
button{flex:none;display:inline-grid;place-items:center;height:28px;padding:0;border:0;border-radius:9999px;background:none;color:inherit;font:inherit;cursor:pointer}
button.icon{width:28px}
button.icon:hover{background:var(--a-hover)}
button.icon[aria-pressed=true]{background:color-mix(in srgb,var(--a-accent) 24%,transparent)}
button.add{padding:0 12px;background:var(--a-accent);color:var(--a-on);font-weight:600}
button:focus-visible{outline:2px solid var(--a-ring);outline-offset:1px}
button svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.75;stroke-linecap:round;stroke-linejoin:round}
.error{position:absolute;left:12px;top:calc(100% + 4px);padding:2px 8px;border-radius:8px;background:var(--a-surface);color:var(--a-danger);font-size:12px}
[hidden]{display:none!important}
@media (forced-colors:active){.box,.bar,.pal{border-color:Highlight}}
`;
const ICONS = {
  undo: 'M8 5L4 9l4 4M4 9h10a5 5 0 0 1 0 10h-3',
  pin: 'M9 4h6l-1 6 3 3H7l3-3zM12 13v7',
  cancel: 'M6 6l12 12M18 6L6 18',
  grip: [9, 15]
    .flatMap((x) =>
      [6, 12, 18].map((y) => `M${x - 1.6} ${y}a1.6 1.6 0 1 0 3.2 0a1.6 1.6 0 1 0-3.2 0`),
    )
    .join(''),
  element:
    'M4 9V6a2 2 0 0 1 2-2h3M15 4h3a2 2 0 0 1 2 2v3M9 20H6a2 2 0 0 1-2-2v-3M11 11l9 3.5-4 1.5-1.5 4z',
  area: 'M8 6H6a2 2 0 0 0-2 2v2M4 14v2a2 2 0 0 0 2 2h2M12 18h2M18 18a2 2 0 0 0 2-2v-2M20 10V8a2 2 0 0 0-2-2M12 6h2',
  draw: 'M3 17c3-8 6-11 8-9s-4 8-1 9 5-6 7-5 0 4 4 3',
};
const MODES = ['element', 'area', 'draw'] as const;
const EDGE = 8;

/** Page width without its scrollbar, which would cover the controls. */
const roomX = (): number =>
  Math.min(window.innerWidth, document.documentElement?.clientWidth || window.innerWidth);

const intersectsViewport = (box: Box): boolean =>
  box.x + box.width > 0 &&
  box.y + box.height > 0 &&
  box.x < window.innerWidth &&
  box.y < window.innerHeight;

/** Two painted frames, or `limit` ms when the page is not painting. */
function painted(limit = 250): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, limit);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        clearTimeout(timer);
        resolve();
      }),
    );
  });
}

/** Nearest nested scroller that can still move this way; `null` when the page itself scrolls. */
function scrollerFor(start: Element | null, dx: number, dy: number): Element | null {
  for (let node = start; node; node = node.parentElement) {
    if (node === document.scrollingElement || node.localName === 'body') return null;
    const style = getComputedStyle(node);
    const moves = (overflow: string, delta: number, at: number, max: number): boolean =>
      /auto|scroll/.test(overflow) && (delta < 0 ? at > 0 : delta > 0 && at < max - 1);
    if (
      moves(style.overflowY, dy, node.scrollTop, node.scrollHeight - node.clientHeight) ||
      moves(style.overflowX, dx, node.scrollLeft, node.scrollWidth - node.clientWidth)
    ) {
      return node;
    }
  }
  return null;
}

class AnnotationOverlay {
  private readonly host = document.createElement('div');
  private readonly root: ShadowRoot;
  private readonly box = this.el('div', 'box');
  private readonly tag = this.el('div', 'tag');
  private readonly bar = this.el('div', 'bar');
  private readonly pal = this.el('div', 'pal');
  private readonly input = document.createElement('textarea');
  private readonly error = this.el('div', 'error');
  private readonly ink = document.createElementNS(SVG, 'svg');
  private readonly layer = document.createElementNS(SVG, 'g');
  private readonly undoButton: HTMLButtonElement;
  private readonly pinButton: HTMLButtonElement;
  private readonly grip: HTMLButtonElement;
  private readonly tools: readonly (readonly [ActiveAnnotationMode, HTMLButtonElement])[];
  private readonly timer: ReturnType<typeof setInterval>;

  private mode: ActiveAnnotationMode;
  private pinned: boolean;
  private palette: { readonly x: number; readonly y: number };
  /** Pointer position inside the palette while it is dragged. */
  private palDrag: readonly [number, number] | null = null;
  private region: Box | null = null;
  private elements: Element[] = [];
  private infos: DomTarget[] = [];
  /** Element the mark sticks to, with its place when the mark was made. */
  private anchor: { readonly element: Element; readonly at: Box } | null = null;
  private strokes: Point[][] = [];
  private live: Point[] | null = null;
  private dragFrom: readonly [number, number] | null = null;
  private pointerId: number | null = null;
  private mouseInk = true;
  private editing = false;
  private busy = false;
  private seq = 0;
  private frame = 0;
  private commitTimer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  constructor(private readonly config: OverlayConfig) {
    this.mode = config.mode;
    this.pinned = config.pinned;
    this.palette = config.palette ?? { x: Number.POSITIVE_INFINITY, y: EDGE };
    this.root = this.host.attachShadow({ mode: 'closed' });
    this.host.setAttribute('popover', 'manual');
    this.host.style.cssText = HOST_STYLE;
    const { theme, labels } = config;
    for (const [name, value] of Object.entries({
      accent: theme.accent,
      on: theme.onAccent,
      surface: theme.surface,
      text: theme.text,
      muted: theme.mutedText,
      border: theme.border,
      hover: theme.hover,
      ring: theme.focusRing,
      danger: theme.danger,
      font: theme.font,
    })) {
      this.host.style.setProperty(`--a-${name}`, value);
    }
    // A constructed sheet is not subject to the page's `style-src`.
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(CSS);
    this.root.adoptedStyleSheets = [sheet];

    this.ink.setAttribute('class', 'ink');
    this.ink.append(this.layer);
    this.input.rows = 1;
    this.input.maxLength = config.maxComment;
    this.input.placeholder = labels.placeholder;
    this.input.setAttribute('aria-label', labels.comment);
    this.error.setAttribute('role', 'alert');
    this.error.textContent = labels.failed;
    this.undoButton = this.button('undo', labels.undo);
    this.pinButton = this.button('pin', labels.pin);
    this.pinButton.setAttribute('aria-pressed', String(this.pinned));
    this.grip = this.button('grip', labels.move);
    this.grip.classList.add('grip');
    this.tools = MODES.map((mode) => [
      mode,
      this.button(
        mode,
        { element: labels.toolElement, area: labels.toolArea, draw: labels.toolDraw }[mode],
      ),
    ]);
    this.pal.setAttribute('role', 'toolbar');
    this.pal.setAttribute('aria-label', labels.palette);
    this.pal.toggleAttribute('data-still', theme.reducedMotion);
    this.pal.append(
      this.grip,
      ...this.tools.map(([, tool]) => tool),
      this.el('span', 'sep'),
      this.pinButton,
    );
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'add';
    add.dataset.act = 'add';
    add.textContent = labels.add;
    this.bar.append(
      this.input,
      this.undoButton,
      this.button('cancel', labels.cancel),
      add,
      this.error,
    );
    this.bar.setAttribute('role', 'group');
    this.bar.setAttribute('aria-label', labels.comment);
    this.root.append(this.ink, this.box, this.tag, this.bar, this.pal);
    this.clear();
    this.showMode();
    for (const type of BLOCKED_EVENTS) {
      window.addEventListener(type, this.onEvent, { capture: true, passive: false });
    }
    window.addEventListener('wheel', this.onWheel, { capture: true, passive: false });
    window.addEventListener('resize', this.onResize);
    this.mount();
    this.placePalette();
    this.timer = setInterval(() => this.mount(), 400);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    clearInterval(this.timer);
    clearTimeout(this.commitTimer);
    cancelAnimationFrame(this.frame);
    for (const type of BLOCKED_EVENTS) {
      window.removeEventListener(type, this.onEvent, { capture: true });
    }
    window.removeEventListener('wheel', this.onWheel, { capture: true });
    window.removeEventListener('resize', this.onResize);
    this.host.remove();
  }

  isEditing(): boolean {
    return this.editing;
  }

  /** Live node behind target `index` of the commit in progress. */
  node(index: number): Element | null {
    const element = this.elements[index];
    return element?.isConnected ? element : null;
  }

  /** The engine's answer to a commit. False when that commit is no longer the current one. */
  finish(seq: number, ok: boolean): boolean {
    if (!this.busy || seq !== this.seq) return false;
    clearTimeout(this.commitTimer);
    this.busy = false;
    this.pal.hidden = false;
    if (ok) {
      this.clear();
      return true;
    }
    // Keep the mark and the words: the user can simply try again.
    this.bar.hidden = false;
    this.error.hidden = false;
    this.input.focus({ preventScroll: true });
    return true;
  }

  private el(name: string, className: string): HTMLElement {
    const element = document.createElement(name);
    element.className = className;
    return element;
  }

  private button(act: keyof typeof ICONS, label: string): HTMLButtonElement {
    const element = document.createElement('button');
    element.type = 'button';
    element.className = 'icon';
    element.dataset.act = act;
    element.title = label;
    element.setAttribute('aria-label', label);
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', ICONS[act]);
    svg.append(path);
    element.append(svg);
    return element;
  }

  private post(message: OverlayMessage): void {
    const send = (globalThis as unknown as Record<string, unknown>)[this.config.binding];
    if (typeof send === 'function') (send as (payload: string) => void)(JSON.stringify(message));
  }

  /**
   * Keeps the overlay on top: re-added after the page replaced its markup, moved into an open modal
   * dialog (everything outside one is inert), and re-raised above newer top-layer elements.
   */
  private mount(): void {
    // Right after a navigation there may be no root element yet; the timer tries again.
    if (this.disposed || !document.documentElement) return;
    let parent: Element = document.documentElement;
    try {
      parent = Array.from(document.querySelectorAll('dialog:modal')).at(-1) ?? parent;
    } catch {
      // No `:modal` support: the root element is the only place.
    }
    const moved = this.host.parentElement !== parent;
    const covered =
      !moved &&
      document.elementsFromPoint(window.innerWidth / 2, window.innerHeight / 2)[0] !== this.host;
    if (!moved && !covered) return;
    const { selectionStart, selectionEnd } = this.input;
    const focused = this.root.activeElement === this.input;
    const first = !this.host.isConnected;
    if (moved) parent.append(this.host);
    try {
      if (this.host.matches(':popover-open')) this.host.hidePopover();
      this.host.showPopover();
    } catch {
      // The fixed, maximum z-index box still works without the top layer.
    }
    if (first) this.placePalette();
    if (focused) {
      this.input.focus({ preventScroll: true });
      this.input.setSelectionRange(selectionStart, selectionEnd);
    }
  }

  private readonly onResize = (): void => {
    this.placePalette();
    this.layout();
  };

  /** Puts the palette where it belongs, fully inside the page. */
  private placePalette(): void {
    if (this.pal.offsetWidth === 0) return;
    const fit = (value: number, size: number, room: number): number =>
      Math.max(EDGE, Math.min(value, room - size - EDGE));
    this.pal.style.left = `${fit(this.palette.x, this.pal.offsetWidth, roomX())}px`;
    this.pal.style.top = `${fit(this.palette.y, this.pal.offsetHeight, window.innerHeight)}px`;
  }

  private movePalette(x: number, y: number): void {
    this.palette = { x, y };
    this.placePalette();
    // Remember what is shown, so the next move does not start from outside the page.
    this.palette = { x: this.pal.offsetLeft, y: this.pal.offsetTop };
  }

  private setMode(mode: ActiveAnnotationMode): void {
    if (mode === this.mode) return;
    const comment = this.input.value;
    this.clear();
    this.input.value = comment;
    this.mode = mode;
    this.showMode();
    this.post({ type: 'mode', mode });
  }

  private showMode(): void {
    for (const [mode, tool] of this.tools) {
      tool.setAttribute('aria-pressed', String(mode === this.mode));
    }
    this.undoButton.hidden = this.mode !== 'draw';
    this.setCursor();
  }

  private setCursor(): void {
    this.host.style.setProperty('cursor', 'crosshair', 'important');
    this.host.style.setProperty(
      'touch-action',
      this.mode === 'element' ? 'auto' : 'none',
      'important',
    );
  }

  private readonly onEvent = (event: Event): void => {
    const own = event.target === this.host;
    // Escape and keyboard picking must work before anything in the overlay has focus.
    if (event.type === 'keydown' && event.isTrusted && this.onKey(event as KeyboardEvent, own)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (!own) return;
    event.stopImmediatePropagation();
    if (!event.isTrusted) return;
    switch (event.type) {
      case 'pointerdown':
        this.onPointerDown(event as PointerEvent);
        break;
      case 'pointermove':
        this.onPointerMove(event as PointerEvent);
        break;
      case 'pointerup':
        this.onPointerUp(event as PointerEvent);
        break;
      case 'pointercancel':
        this.cancelDrag();
        break;
      case 'click':
        this.onClick(event as MouseEvent);
        break;
      case 'input':
        this.sizeInput();
        break;
      case 'mousedown':
        // Presses on the page area must not take the caret out of the comment.
        if (!this.inBar(event as MouseEvent)) event.preventDefault();
        break;
      case 'contextmenu':
      case 'dragstart':
      case 'drop':
        event.preventDefault();
        break;
    }
  };

  private readonly onWheel = (event: WheelEvent): void => {
    if (event.target !== this.host) return;
    event.stopImmediatePropagation();
    if (event.ctrlKey) return;
    if (this.busy) {
      event.preventDefault();
      return;
    }
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? window.innerHeight : 1;
    const dx = event.deltaX * unit;
    const dy = event.deltaY * unit;
    const scroller = scrollerFor(deepestAt(event.clientX, event.clientY, this.host), dx, dy);
    if (!scroller) return;
    event.preventDefault();
    scroller.scrollBy({ left: dx, top: dy, behavior: 'instant' });
  };

  /** True when the key was used. */
  private onKey(event: KeyboardEvent, own: boolean): boolean {
    if (event.isComposing || event.keyCode === 229) return false;
    if (event.key === 'Escape') {
      if (this.busy) return true;
      if (this.region) this.clear();
      else this.post({ type: 'off' });
      return true;
    }
    if (own && this.root.activeElement === this.input && event.key === 'Enter' && !event.shiftKey) {
      void this.commit();
      return true;
    }
    if (own && this.root.activeElement === this.grip) {
      const step = {
        ArrowLeft: [-16, 0],
        ArrowRight: [16, 0],
        ArrowUp: [0, -16],
        ArrowDown: [0, 16],
      }[event.key];
      if (step) {
        this.movePalette(this.pal.offsetLeft + (step[0] ?? 0), this.pal.offsetTop + (step[1] ?? 0));
        this.post({ type: 'palette', ...this.palette });
        return true;
      }
    }
    if (own && this.editing && event.key === 'Tab') {
      this.cycleFocus(event.shiftKey);
      return true;
    }
    if (!own && !this.region && this.mode === 'element' && event.key === 'Enter') {
      const active = document.activeElement;
      if (!active || active === document.body || event.ctrlKey || event.altKey) return false;
      this.pick(active);
      return true;
    }
    return false;
  }

  private cycleFocus(back: boolean): void {
    const buttons = [this.bar, this.pal].flatMap((part) =>
      Array.from(part.querySelectorAll('button')),
    );
    const stops = [this.input, ...buttons].filter((stop) => !stop.hidden);
    const at = stops.indexOf(this.root.activeElement as HTMLButtonElement);
    stops[(at + (back ? -1 : 1) + stops.length) % stops.length]?.focus();
  }

  private within(part: HTMLElement, { clientX, clientY }: MouseEvent): boolean {
    if (part.hidden) return false;
    const rect = part.getBoundingClientRect();
    return (
      clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom
    );
  }

  private inBar(event: MouseEvent): boolean {
    return this.within(this.bar, event);
  }

  private inControls(event: MouseEvent): boolean {
    return this.inBar(event) || this.within(this.pal, event);
  }

  private onClick(event: MouseEvent): void {
    // Keyboard activation reports no useful point, so it uses the focused button.
    const hit =
      event.detail === 0
        ? this.root.activeElement
        : this.root.elementFromPoint(event.clientX, event.clientY);
    const act = hit?.closest<HTMLElement>('[data-act]')?.dataset.act;
    if (act) {
      if (this.busy) return;
      if (act === 'add') void this.commit();
      else if (act === 'cancel') this.clear();
      else if (act === 'undo') this.undo();
      else if (act === 'element' || act === 'area' || act === 'draw') this.setMode(act);
      else if (act === 'pin') {
        this.pinned = !this.pinned;
        this.pinButton.setAttribute('aria-pressed', String(this.pinned));
        this.post({ type: 'pinned', pinned: this.pinned });
      }
      return;
    }
    if (this.mode !== 'element' || this.region || this.busy || event.button !== 0) return;
    if (this.inControls(event)) return;
    const element = this.elementAt(event);
    if (element) this.pick(element);
  }

  private onPointerDown(event: PointerEvent): void {
    if (this.busy || event.button !== 0 || !event.isPrimary) return;
    if (this.inControls(event)) {
      const hit = this.root.elementFromPoint(event.clientX, event.clientY);
      if (!hit || !this.grip.contains(hit)) return;
      this.palDrag = [event.clientX - this.pal.offsetLeft, event.clientY - this.pal.offsetTop];
      this.pal.toggleAttribute('data-drag', true);
      this.pointerId = event.pointerId;
      this.host.setPointerCapture(event.pointerId);
      return;
    }
    if (this.mode === 'element') return;
    if (this.mode === 'area') {
      if (this.region) return;
      this.dragFrom = [event.clientX, event.clientY];
    } else {
      this.mouseInk = event.pointerType !== 'pen';
      const [x, y] = this.offset();
      this.live = [[event.clientX - x, event.clientY - y, event.pressure || 0.5]];
      this.strokes.push(this.live);
      this.paintInk();
    }
    this.pointerId = event.pointerId;
    this.host.setPointerCapture(event.pointerId);
  }

  private onPointerMove(event: PointerEvent): void {
    if (this.busy) return;
    if (this.palDrag && event.pointerId === this.pointerId) {
      this.movePalette(event.clientX - this.palDrag[0], event.clientY - this.palDrag[1]);
      return;
    }
    if (this.dragFrom && event.pointerId === this.pointerId) {
      const [x, y] = this.dragFrom;
      this.place({
        x: Math.min(x, event.clientX),
        y: Math.min(y, event.clientY),
        width: Math.abs(event.clientX - x),
        height: Math.abs(event.clientY - y),
      });
      return;
    }
    if (this.live && event.pointerId === this.pointerId) {
      const [x, y] = this.offset();
      const moves = event.getCoalescedEvents?.() ?? [];
      for (const move of moves.length > 0 ? moves : [event]) {
        this.live.push([move.clientX - x, move.clientY - y, move.pressure || 0.5]);
      }
      this.schedule();
      return;
    }
    if (this.mode === 'element' && !this.region) {
      const element = this.inControls(event) ? null : this.elementAt(event);
      if (!element) {
        this.box.hidden = this.tag.hidden = true;
        return;
      }
      this.place(boxInTopFrame(element), this.nameOf(element));
    }
  }

  private onPointerUp(event: PointerEvent): void {
    if (event.pointerId !== this.pointerId) return;
    this.pointerId = null;
    if (this.palDrag) {
      this.endPaletteDrag();
      return;
    }
    if (this.dragFrom) {
      const [x, y] = this.dragFrom;
      this.dragFrom = null;
      const region = {
        x: Math.min(x, event.clientX),
        y: Math.min(y, event.clientY),
        width: Math.abs(event.clientX - x),
        height: Math.abs(event.clientY - y),
      };
      // A plain click is not an area.
      if (region.width < 5 || region.height < 5) this.box.hidden = true;
      else this.select(region, targetsInRegion(region, this.host));
      return;
    }
    if (this.live) {
      this.live = null;
      this.selectDrawing();
    }
  }

  private endPaletteDrag(): void {
    this.palDrag = null;
    this.pal.removeAttribute('data-drag');
    this.post({ type: 'palette', ...this.palette });
  }

  private cancelDrag(): void {
    this.pointerId = null;
    if (this.palDrag) this.endPaletteDrag();
    if (this.dragFrom) {
      this.dragFrom = null;
      this.box.hidden = true;
    }
    if (this.live) {
      this.live = null;
      this.undo();
    }
  }

  private elementAt({ clientX, clientY }: MouseEvent): Element | null {
    const hit = deepestAt(clientX, clientY, this.host);
    // An icon is one thing, not a set of paths.
    return hit?.closest('svg') ?? hit;
  }

  private pick(element: Element): void {
    this.select(boxInTopFrame(element), [element]);
  }

  private selectDrawing(): void {
    const [x, y] = this.offset();
    const strokes = this.strokes.map((stroke) =>
      stroke.map(([px, py, pressure]): Point => [px + x, py + y, pressure]),
    );
    const region = strokesBounds(strokes, 4);
    if (!region) {
      this.clear();
      return;
    }
    // Ink is stored relative to the first anchor, so later strokes must not move it.
    const { anchor } = this;
    this.select(region, targetsInRegion(region, this.host, strokes.flat()));
    if (anchor) this.anchor = anchor;
    if (anchor) this.region = { ...region, x: region.x - x, y: region.y - y };
  }

  private select(region: Box, elements: Element[]): void {
    this.region = region;
    this.elements = elements;
    this.infos = elements.map(describeTarget);
    const middle = deepestAt(region.x + region.width / 2, region.y + region.height / 2, this.host);
    const element = elements[0] ?? middle;
    this.anchor = element ? { element, at: boxInTopFrame(element) } : null;
    this.error.hidden = true;
    const opening = this.bar.hidden;
    this.bar.hidden = false;
    this.sizeInput();
    this.bar.toggleAttribute('data-still', !opening || this.config.theme.reducedMotion);
    this.layout();
    this.input.focus({ preventScroll: true });
    this.setEditing(true);
    this.schedule();
  }

  private setEditing(editing: boolean): void {
    if (this.editing === editing) return;
    this.editing = editing;
    this.post({ type: 'editing', editing });
  }

  private clear(): void {
    this.region = null;
    this.elements = [];
    this.infos = [];
    this.anchor = null;
    this.strokes = [];
    this.live = null;
    this.dragFrom = null;
    this.layer.replaceChildren();
    this.layer.removeAttribute('transform');
    this.input.value = '';
    this.sizeInput();
    this.box.hidden = this.tag.hidden = this.bar.hidden = this.error.hidden = true;
    this.input.blur();
    this.setEditing(false);
  }

  private undo(): void {
    this.strokes.pop();
    this.paintInk();
    if (this.strokes.length === 0) {
      const comment = this.input.value;
      this.clear();
      this.input.value = comment;
      return;
    }
    this.selectDrawing();
  }

  /** How far the marked content has moved since it was marked. */
  private offset(): readonly [number, number] {
    if (!this.anchor?.element.isConnected) return [0, 0];
    const now = boxInTopFrame(this.anchor.element);
    return [now.x - this.anchor.at.x, now.y - this.anchor.at.y];
  }

  private currentRegion(): Box | null {
    if (!this.region) return null;
    if (this.mode === 'element' && this.elements[0]?.isConnected) {
      return boxInTopFrame(this.elements[0]);
    }
    const [x, y] = this.offset();
    return { ...this.region, x: this.region.x + x, y: this.region.y + y };
  }

  private schedule(): void {
    if (this.frame || this.disposed) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      if (this.live) this.paintInk();
      if (this.region) {
        this.layout();
        this.schedule();
      }
    });
  }

  private paintInk(): void {
    this.layer.replaceChildren(
      ...this.strokes.map((stroke) => {
        const path = document.createElementNS(SVG, 'path');
        const outline = getStroke(stroke, {
          size: 7,
          thinning: 0.5,
          smoothing: 0.5,
          streamline: 0.4,
          simulatePressure: this.mouseInk,
          last: stroke !== this.live,
        });
        path.setAttribute('d', outlinePath(outline));
        return path;
      }),
    );
  }

  private nameOf(element: Element): string {
    const role = element.getAttribute('role');
    const id = element.id && element.id.length <= 32 ? `#${element.id}` : '';
    return `${element.localName}${id}${role ? ` · ${role}` : ''}`;
  }

  private place(region: Box, name?: string): void {
    this.box.hidden = false;
    Object.assign(this.box.style, {
      left: `${region.x}px`,
      top: `${region.y}px`,
      width: `${region.width}px`,
      height: `${region.height}px`,
    });
    this.tag.hidden = !name;
    if (!name) return;
    this.tag.textContent = name;
    const left = Math.min(region.x, roomX() - this.tag.offsetWidth - 4);
    const above = region.y >= 24;
    const top = above ? region.y - 22 : region.y + region.height + 2;
    this.tag.style.left = `${Math.max(4, left)}px`;
    this.tag.style.top = `${Math.max(2, Math.min(top, window.innerHeight - 22))}px`;
  }

  private layout(): void {
    const region = this.currentRegion();
    if (!region) return;
    const { mode } = this;
    const { labels } = this.config;
    if (mode === 'draw') {
      const [x, y] = this.offset();
      this.layer.setAttribute('transform', `translate(${x} ${y})`);
      this.box.hidden = this.tag.hidden = true;
    } else {
      const [element] = this.elements;
      this.place(region, mode === 'area' ? labels.area : element && this.nameOf(element));
    }
    if (this.bar.hidden) return;
    const width = this.bar.offsetWidth;
    const height = this.bar.offsetHeight;
    const below = region.y + region.height + 8;
    const above = region.y - height - 28;
    const top = below + height + 8 <= window.innerHeight ? below : above;
    const left = Math.max(EDGE, Math.min(region.x, roomX() - width - EDGE));
    let y = Math.max(EDGE, Math.min(top, window.innerHeight - height - EDGE));
    const bar = { x: left, y, width, height };
    const palette = boxOf(this.pal.getBoundingClientRect());
    if (overlapArea(bar, palette) > 0) {
      const under = palette.y + palette.height + EDGE;
      y = under + height + EDGE <= window.innerHeight ? under : palette.y - height - EDGE;
    }
    this.bar.style.left = `${left}px`;
    this.bar.style.top = `${y}px`;
  }

  private sizeInput(): void {
    this.input.style.height = '28px';
    const needed = this.input.value ? this.input.scrollHeight : 28;
    this.input.style.height = `${Math.min(84, Math.max(28, needed))}px`;
    this.input.style.overflowY = needed > 84 ? 'auto' : 'hidden';
  }

  private async commit(): Promise<void> {
    if (this.busy || !this.region) return;
    this.busy = true;
    this.seq += 1;
    const { seq } = this;
    this.error.hidden = true;
    let region = this.currentRegion() ?? this.region;
    if (!intersectsViewport(region)) {
      const target = this.elements[0] ?? this.anchor?.element;
      target?.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    }
    this.bar.hidden = this.pal.hidden = true;
    this.layout();
    await painted();
    if (this.disposed || seq !== this.seq || !this.busy) return;
    region = this.currentRegion() ?? region;
    this.infos = this.infos.map((info, index) => {
      const element = this.elements[index];
      return element?.isConnected ? describeTarget(element) : info;
    });
    this.commitTimer = setTimeout(() => this.finish(seq, false), 20_000);
    this.post({
      type: 'commit',
      seq,
      mode: this.mode,
      pinned: this.pinned,
      comment: this.input.value.trim().slice(0, this.config.maxComment),
      url: location.href.slice(0, 8192),
      viewport: {
        width: window.innerWidth,
        height: window.innerHeight,
        dpr: window.devicePixelRatio,
      },
      region,
      targets: this.infos,
    });
  }
}

export interface OverlayApi {
  arm(config: OverlayConfig): boolean;
  disarm(): boolean;
  editing(): boolean;
  finish(seq: number, ok: boolean): boolean;
  node(index: number): Element | null;
}

const world = globalThis as unknown as { __usagiiAnnotate?: OverlayApi };
if (!world.__usagiiAnnotate) {
  let current: AnnotationOverlay | null = null;
  world.__usagiiAnnotate = {
    arm(config) {
      current?.dispose();
      current = new AnnotationOverlay(config);
      return true;
    },
    disarm() {
      current?.dispose();
      current = null;
      return true;
    },
    editing: () => current?.isEditing() ?? false,
    finish: (seq, ok) => current?.finish(seq, ok) ?? false,
    node: (index) => current?.node(index) ?? null,
  };
}
