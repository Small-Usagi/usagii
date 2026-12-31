import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, render } from '@solidjs/testing-library';
import { DEFAULT_APPEARANCE_SETTINGS } from '@usagii/shared';
import { createSignal as createSolidSignal, flush as flushSolid, Show } from 'solid-js';
import { AppShell, createNoopChatIpc } from '../src/AppShell';
import { observeTimelineElementRect } from '../src/components/chat/timeline/virtual-viewport';
import { Inspector } from '../src/features/inspector';
import {
  INSPECTOR_NARROW_QUERY,
  useInspectorNarrow,
} from '../src/features/inspector/inspector-narrow';
import { createChatSession } from '../src/lib/chat-session';
import { createSyncedSignal } from '../src/lib/sync-signal';
import { createMemoryLayoutStorage } from '../src/lib/workspace-layout';
import { BottomDrawerHost } from '../src/primitives/bottom-drawer/BottomDrawerHost';
import { FloatingScrollbar } from '../src/primitives/controls/FloatingScrollbar';
import { MiddleTruncate } from '../src/primitives/controls/MiddleTruncate';
import { SmartScrollArea } from '../src/primitives/controls/SmartScrollArea';
import {
  isViewportFrozen,
  LAYOUT_ENTERING_ATTR,
  layoutMotionCount,
  motionAnimate,
  resetViewportFreezeForTest,
  setHostWindowMinimized,
  sizePresence,
  subscribeViewportFreeze,
  subscribeViewportRestore,
  trackLayoutMotion,
} from '../src/primitives/motion';
import { SecondaryDrawerHost } from '../src/primitives/rail/SecondaryDrawerHost';
import { WorkspaceShell } from '../src/primitives/shell/WorkspaceShell';
import { PaneAside } from '../src/primitives/split-pane/PaneAside';
import { RightSplitHost } from '../src/primitives/split-pane/RightSplitHost';
import {
  createBottomPaneRegistry,
  createDrawerRegistry,
  createRightPaneRegistry,
} from '../src/registries';
import { readStyles } from './helpers/read-styles';

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  readonly targets: Element[] = [];
  constructor(readonly callback: ResizeObserverCallback) {
    FakeResizeObserver.instances.push(this);
  }
  observe(target: Element): void {
    this.targets.push(target);
  }
  unobserve(target: Element): void {
    const index = this.targets.indexOf(target);
    if (index >= 0) this.targets.splice(index, 1);
  }
  disconnect(): void {
    this.targets.length = 0;
  }
  trigger(): void {
    this.callback([], this as unknown as ResizeObserver);
  }
}

const originalResizeObserver = globalThis.ResizeObserver;
const originalGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;

function installFakeResizeObserver(): void {
  FakeResizeObserver.instances = [];
  globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;
}

function observerFor(target: Element, instanceIndex = 0): FakeResizeObserver {
  const matches = FakeResizeObserver.instances.filter((instance) =>
    instance.targets.includes(target),
  );
  const observer = matches[instanceIndex];
  if (!observer) throw new Error('Expected a ResizeObserver for the target element');
  return observer;
}

const nextFrame = (): Promise<void> =>
  new Promise((resolveFrame) => requestAnimationFrame(() => resolveFrame()));

interface FakeAnimation {
  readonly el: HTMLElement;
  readonly name: string;
  readonly frames: readonly string[];
  cancelled: boolean;
  playState: AnimationPlayState;
  onfinish: (() => void) | null;
  finishNow(): void;
}

const MID: Record<string, string> = { opacity: '0.5', transform: 'scale(0.97)' };
let animations: FakeAnimation[] = [];
let restoreFakeGlobals: (() => void) | undefined;

function installFakeWaapi(): void {
  animations = [];
  const { EventTarget: eventTarget, getComputedStyle: computedStyle } = globalThis;
  restoreFakeGlobals = () => {
    globalThis.EventTarget = eventTarget;
    globalThis.getComputedStyle = computedStyle;
  };
  globalThis.EventTarget = Object.getPrototypeOf(Node.prototype).constructor;
  globalThis.getComputedStyle = (el, pseudo) => {
    const style = computedStyle(el, pseudo);
    return new Proxy(style, {
      get(target, prop, receiver) {
        if (prop !== 'getPropertyValue') return Reflect.get(target, prop, receiver);
        return (name: string) => {
          const active = animations.some(
            (anim) => anim.el === el && anim.name === name && anim.playState === 'running',
          );
          return (active ? MID[name] : undefined) ?? target.getPropertyValue(name);
        };
      },
    });
  };
  Object.defineProperty(HTMLElement.prototype, 'animate', {
    configurable: true,
    writable: true,
    value(
      this: HTMLElement,
      keyframes: Record<string, unknown>,
      options?: KeyframeAnimationOptions,
    ) {
      const name = Object.keys(keyframes).find((k) => k !== 'offset' && k !== 'easing') ?? '';
      const frames = (keyframes[name] as unknown[]).map(String);
      const anim = {
        el: this,
        name,
        frames,
        easing: options?.easing,
        cancelled: false,
        onfinish: null as (() => void) | null,
        playState: 'running' as AnimationPlayState,
        currentTime: 0,
        startTime: 0,
        playbackRate: 1,
        effect: { getComputedTiming: () => ({ duration: 200 }), updateTiming: () => {} },
        play() {},
        pause() {},
        finish() {
          anim.playState = 'finished';
          anim.onfinish?.();
        },
        cancel() {
          anim.cancelled = true;
          anim.playState = 'idle';
        },
        finishNow() {
          anim.finish();
        },
      };
      animations.push(anim);
      return anim;
    },
  });
}

const flushMicrotasks = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await Promise.resolve();
};

async function finishAllAnimations(): Promise<void> {
  // Late-mounted companions (e.g. the Inspector attached by the reveal sync `MutationObserver` after
  // `onActiveChange(true)`) register animations during the microtask drain, after the first finish
  // pass. Keep settling until a full pass creates nothing new (bounded so a self-perpetuating
  // animation cannot hang the suite).
  for (let pass = 0; pass < 10; pass++) {
    const pending = animations.filter(
      (entry) => !entry.cancelled && entry.playState === 'running' && entry.onfinish,
    );
    if (pending.length === 0) break;
    for (const anim of pending) anim.finishNow();
    await flushMicrotasks();
  }
  await flushMicrotasks();
}

afterEach(() => {
  cleanup();
  resetViewportFreezeForTest();
  globalThis.ResizeObserver = originalResizeObserver;
  HTMLElement.prototype.getBoundingClientRect = originalGetBoundingClientRect;
  restoreFakeGlobals?.();
  restoreFakeGlobals = undefined;
  Object.defineProperty(HTMLElement.prototype, 'animate', {
    value: undefined,
    writable: true,
    configurable: true,
  });
  document.documentElement.removeAttribute('data-instant-motion');
  document.documentElement.removeAttribute('data-reduced-motion');
});

describe('layout motion CSS contract', () => {
  test('--ura-sidebar-reveal and --ura-right-pane-reveal are declared inherits: false', () => {
    const css = readStyles();
    for (const prop of ['--ura-sidebar-reveal', '--ura-right-pane-reveal', '--ura-shell-push']) {
      const match = new RegExp(`@property\\s+${prop}\\s*\\{([^}]*)\\}`).exec(css);
      expect(match).not.toBeNull();
      expect(match?.[1]).toContain('inherits: false');
    }
  });
});

describe('ResizeObserver layout-motion gating', () => {
  test('MiddleTruncate defers ResizeObserver recompute until layout motion ends and flushes once', async () => {
    installFakeResizeObserver();
    const { container } = render(() => <MiddleTruncate text="a long middle-truncated label" />);
    flushSolid();
    const host = container.querySelector<HTMLElement>('[data-middle-truncate="true"]');
    expect(host).not.toBeNull();
    const observer = observerFor(host as Element);
    let reads = 0;
    Object.defineProperty(host, 'clientWidth', {
      configurable: true,
      get() {
        reads += 1;
        return 80;
      },
    });
    const end = trackLayoutMotion();
    observer.trigger();
    observer.trigger();
    expect(reads).toBe(0);
    end();
    await nextFrame();
    expect(reads).toBe(1);
  });

  test('SmartScrollArea defers ResizeObserver edge sync until layout motion ends and flushes once', async () => {
    installFakeResizeObserver();
    const { container } = render(() => (
      <SmartScrollArea ariaLabel="Messages">
        <div>Row 1</div>
      </SmartScrollArea>
    ));
    flushSolid();
    const viewport = container.querySelector<HTMLElement>('.ura-scrollbar-viewport');
    expect(viewport).not.toBeNull();
    const observer = observerFor(viewport as Element, 0);
    let reads = 0;
    Object.defineProperty(viewport, 'clientHeight', {
      configurable: true,
      get() {
        reads += 1;
        return 100;
      },
    });
    Object.defineProperty(viewport, 'scrollHeight', {
      configurable: true,
      get() {
        reads += 1;
        return 240;
      },
    });
    const end = trackLayoutMotion();
    observer.trigger();
    observer.trigger();
    expect(reads).toBe(0);
    end();
    await nextFrame();
    expect(reads).toBeGreaterThan(0);
  });

  test('FloatingScrollbar defers ResizeObserver sync until layout motion ends and flushes once', async () => {
    installFakeResizeObserver();
    const viewportEl = document.createElement('div');
    const child = document.createElement('div');
    viewportEl.appendChild(child);
    document.body.appendChild(viewportEl);
    render(() => <FloatingScrollbar viewport={() => viewportEl} />);
    flushSolid();
    const observer = observerFor(viewportEl);
    let reads = 0;
    Object.defineProperty(viewportEl, 'scrollHeight', {
      configurable: true,
      get() {
        reads += 1;
        return 240;
      },
    });
    Object.defineProperty(viewportEl, 'clientHeight', {
      configurable: true,
      get() {
        return 100;
      },
    });
    const end = trackLayoutMotion();
    observer.trigger();
    observer.trigger();
    expect(reads).toBe(0);
    end();
    await nextFrame();
    expect(reads).toBe(1);
    viewportEl.remove();
  });

  test('Timeline observeElementRect defers ResizeObserver reads until layout motion ends and flushes once', async () => {
    installFakeResizeObserver();
    const element = document.createElement('div');
    document.body.appendChild(element);
    let reports = 0;
    let reads = 0;
    Object.defineProperty(element, 'clientWidth', {
      configurable: true,
      get() {
        reads += 1;
        return 500;
      },
    });
    Object.defineProperty(element, 'clientHeight', {
      configurable: true,
      get() {
        return 300;
      },
    });
    const dispose = observeTimelineElementRect(element, () => {
      reports += 1;
    });
    expect(reports).toBe(1);
    expect(reads).toBe(1);
    const observer = observerFor(element);
    const end = trackLayoutMotion();
    observer.trigger();
    observer.trigger();
    expect(reads).toBe(1);
    end();
    await nextFrame();
    expect(reads).toBe(2);
    expect(reports).toBe(2);
    dispose();
    element.remove();
  });
});

describe('host keep-alive & spring motion regression suite', () => {
  test('SecondaryDrawerHost renders immediately on frame 1, stays warm across close/reopen, parks with inert/aria-hidden, and uses spring: "pane" in lockstep with --ura-sidebar-reveal', async () => {
    installFakeWaapi();
    document.documentElement.removeAttribute('data-instant-motion');
    document.documentElement.setAttribute('data-reduced-motion', 'false');
    await new Promise((resolveWait) => setTimeout(resolveWait, 40));
    await nextFrame();
    await nextFrame();

    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const width = this.style.width === '0px' ? 0 : 264;
      return {
        x: 0,
        y: 0,
        width,
        height: 640,
        top: 0,
        left: 0,
        right: width,
        bottom: 640,
        toJSON: () => ({}),
      } as DOMRect;
    };

    let mounts = 0;
    const registry = createDrawerRegistry([
      {
        id: 'threads',
        label: 'Sessions',
        icon: () => <span>S</span>,
        order: 1,
        component: () => {
          mounts += 1;
          return <div data-drawer-body="threads">Threads body</div>;
        },
      },
    ]);
    const [open, setOpen] = createSolidSignal(false);
    const view = render(() => (
      <div data-workspace-canvas="true" style={{ display: 'flex' }}>
        <SecondaryDrawerHost
          open={open()}
          activeDrawerId="threads"
          registry={registry}
          onClose={() => {}}
        />
      </div>
    ));
    flushSolid();
    // Lazy mount: not mounted before first open.
    expect(mounts).toBe(0);
    expect(view.container.querySelector('[data-drawer-body="threads"]')).toBeNull();

    // First open: content mounts immediately on frame 1 (no DeferredDrawerSlot wait).
    setOpen(true);
    flushSolid();
    expect(mounts).toBe(1);
    const body = view.container.querySelector('[data-drawer-body="threads"]');
    expect(body).not.toBeNull();
    const drawerHost = view.container.querySelector<HTMLElement>('[data-layout-left-pane="true"]');
    expect(drawerHost).not.toBeNull();

    const widthOpenAnim = animations.find((a) => a.el === drawerHost && a.name === 'width');
    const revealOpenAnim = animations.find((a) => a.name === '--ura-sidebar-reveal');
    expect(widthOpenAnim?.frames).toEqual(['0px', '264px']);
    expect(revealOpenAnim?.frames).toEqual(['0px', '264px']);
    expect((widthOpenAnim as FakeAnimation & { easing?: string })?.easing).toMatch(
      /^(linear\(.+\)|ease-out)$/,
    );
    expect((revealOpenAnim as FakeAnimation & { easing?: string })?.easing).toBe(
      (widthOpenAnim as FakeAnimation & { easing?: string })?.easing,
    );

    await finishAllAnimations();
    flushSolid();
    // Inline width cleared on settle so CSS drag-resize tracks 1:1.
    expect(drawerHost?.style.width).toBe('');
    const canvas = view.container.querySelector<HTMLElement>('[data-workspace-canvas="true"]');
    expect(canvas?.style.getPropertyValue('--ura-sidebar-reveal')).toBe('264px');

    // Close: animates to 0 and parks with inert/aria-hidden (keeps DOM warm, no display: none).
    animations = [];
    setOpen(false);
    flushSolid();
    const widthCloseAnim = animations.find((a) => a.el === drawerHost && a.name === 'width');
    const revealCloseAnim = animations.find((a) => a.name === '--ura-sidebar-reveal');
    expect(widthCloseAnim?.frames).toEqual(['264px', '0px']);
    expect(revealCloseAnim?.frames).toEqual(['264px', '0px']);

    await finishAllAnimations();
    flushSolid();
    expect(drawerHost?.style.width).toBe('0px');
    expect(drawerHost?.style.visibility).toBe('hidden');
    expect(drawerHost?.style.pointerEvents).toBe('none');
    expect(drawerHost?.hasAttribute('inert')).toBe(true);
    expect(drawerHost?.getAttribute('aria-hidden')).toBe('true');
    expect(drawerHost?.classList.contains('hidden')).toBe(false);
    expect(canvas?.style.getPropertyValue('--ura-sidebar-reveal')).toBe('0px');

    // Reopen: same DOM instance (mounts still 1), content immediate on frame 1.
    animations = [];
    setOpen(true);
    flushSolid();
    expect(mounts).toBe(1);
    expect(view.container.querySelector('[data-drawer-body="threads"]')).toBe(body as Element);
    expect(drawerHost?.hasAttribute('inert')).toBe(false);
    expect(drawerHost?.getAttribute('aria-hidden')).toBeNull();
    expect(drawerHost?.style.visibility).toBe('');
    await finishAllAnimations();
  });

  test('RightSplitHost close/reopen keeps display: flex, pins group width, re-measures 1 <-> 2 panes, leaves 0px when expanded closes, and switches overlay <-> docked', async () => {
    installFakeWaapi();
    document.documentElement.removeAttribute('data-instant-motion');
    document.documentElement.setAttribute('data-reduced-motion', 'false');
    await new Promise((resolveWait) => setTimeout(resolveWait, 40));
    await nextFrame();
    await nextFrame();

    const registry = createRightPaneRegistry([
      {
        kind: 'browser',
        label: 'Browser',
        allowMultiple: true,
        component: (props) => (
          <div data-view={props.tabId} data-view-hidden={props.hidden?.() ? 'true' : 'false'}>
            Browser
          </div>
        ),
      },
    ]);

    const onePane = [
      { id: 'pane-a', activeTabId: 'ta', tabs: [{ id: 'ta', kind: 'browser' as const }] },
    ];
    const twoPanes = [
      { id: 'pane-a', activeTabId: 'ta', tabs: [{ id: 'ta', kind: 'browser' as const }] },
      { id: 'pane-b', activeTabId: 'tb', tabs: [{ id: 'tb', kind: 'browser' as const }] },
    ];

    const [panes, setPanes] = createSolidSignal<readonly (typeof onePane)[number][]>(onePane);
    const [expanded, setExpanded] = createSolidSignal(false);
    const [overlay, setOverlay] = createSolidSignal(false);

    // Dynamic rect simulation: host width reflects 1 vs 2 panes when unparked, 0 when parked at 0px.
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.style.flex === '0 0 0px') {
        return {
          x: 0,
          y: 0,
          width: 0,
          height: 600,
          top: 0,
          left: 0,
          right: 0,
          bottom: 600,
          toJSON: () => ({}),
        } as DOMRect;
      }
      if (this.hasAttribute('data-right-pane-group')) {
        const host = this.parentElement;
        const m = /^0 0 (\d+(?:\.\d+)?)px$/.exec(host?.style.flex ?? '');
        const w = m ? Number(m[1]) : panes().length >= 2 ? 640 : 400;
        return {
          x: 0,
          y: 0,
          width: w,
          height: 600,
          top: 0,
          left: 0,
          right: w,
          bottom: 600,
          toJSON: () => ({}),
        } as DOMRect;
      }
      const w = panes().length >= 2 ? 640 : 400;
      return {
        x: 0,
        y: 0,
        width: w,
        height: 600,
        top: 0,
        left: 0,
        right: w,
        bottom: 600,
        toJSON: () => ({}),
      } as DOMRect;
    };

    const { container } = render(() => (
      <div data-stage="true" style={{ display: 'flex', 'flex-direction': 'row' }}>
        <style>{'.flex { display: flex; }'}</style>
        <div data-canvas="true" style={{ 'flex-grow': '1' }} />
        <RightSplitHost
          panes={panes()}
          registry={registry}
          expanded={expanded()}
          overlay={overlay()}
          onSelectTab={() => {}}
          onCloseTab={() => {}}
          onSpawnTab={() => {}}
        />
      </div>
    ));
    flushSolid();
    await finishAllAnimations();
    flushSolid();

    const host = container.querySelector<HTMLElement>('[data-right-split-host="true"]');
    expect(host).not.toBeNull();
    const group = host?.querySelector<HTMLElement>('[data-right-pane-group="true"]');
    expect(group).not.toBeNull();

    // Expand then close: parked host must drop `pl-2` and never carry Tailwind `hidden`.
    setExpanded(true);
    flushSolid();
    expect(host?.classList.contains('pl-2')).toBe(true);

    animations = [];
    setPanes([]);
    flushSolid();
    await finishAllAnimations();
    flushSolid();
    expect(host?.classList.contains('hidden')).toBe(false);
    expect(host?.classList.contains('pl-2')).toBe(false);
    expect(host?.style.flex).toBe('0 0 0px');
    expect(host?.style.visibility).toBe('hidden');
    expect(host?.hasAttribute('inert')).toBe(true);
    expect(host?.getAttribute('aria-hidden')).toBe('true');
    const paneAside = host?.querySelector<HTMLElement>('[data-pane-id="pane-a"]');
    expect(paneAside?.classList.contains('hidden')).toBe(false);

    // Reopen with 2 panes (pane count changed while closed): re-measures 640px and pins group to 640px.
    setExpanded(false);
    animations = [];
    setPanes(twoPanes);
    flushSolid();
    expect(host?.classList.contains('hidden')).toBe(false);
    const enterAnim = animations.find((a) => a.el === host && a.name === 'flexBasis');
    expect(enterAnim?.frames).toEqual(['0px', '640px']);
    expect(group?.style.flex).toBe('0 0 640px');
    expect(group?.style.minWidth).toBe('640px');
    await finishAllAnimations();
    flushSolid();
    expect(host?.hasAttribute(LAYOUT_ENTERING_ATTR)).toBe(false);

    // Switch to overlay mode while mounted and close -> uses opacity fade instead of flexBasis.
    setOverlay(true);
    flushSolid();
    animations = [];
    setPanes([]);
    flushSolid();
    expect(animations.some((a) => a.el === host && a.name === 'opacity')).toBe(true);
    expect(animations.some((a) => a.el === host && a.name === 'flexBasis')).toBe(false);
    await finishAllAnimations();
    flushSolid();

    // Switch back to docked mode while closed and reopen -> uses flexBasis slide.
    setOverlay(false);
    flushSolid();
    animations = [];
    setPanes(onePane);
    flushSolid();
    const dockedReopen = animations.find((a) => a.el === host && a.name === 'flexBasis');
    expect(dockedReopen?.frames).toEqual(['0px', '400px']);
    await finishAllAnimations();
  });

  /** One right-pane column as `<RightSplitHost />` receives it. */
  interface SharePane {
    readonly id: string;
    readonly activeTabId: string;
    readonly tabs: readonly { readonly id: string; readonly kind: 'browser' }[];
  }

  interface ShareHostHarness {
    readonly host: HTMLElement;
    readonly group: HTMLElement;
    readonly onePane: readonly SharePane[];
    readonly twoPanes: readonly SharePane[];
    readonly setPanes: (panes: readonly SharePane[]) => void;
    readonly setContainerFlexGrow: (grow: number) => void;
    /**
     * Width the browser lays the host out at. A running WAAPI `flex-grow` spring renders an animated share
     * without touching the inline style, so this models mid-spring geometry for every measurement.
     */
    setRenderedWidth(width: number | undefined): void;
    /** Delivers what a real `ResizeObserver` reports for the host right now; the fake never fires on its own. */
    notifyHostObservers(): void;
  }

  /**
   * Mounts one pane in a fake 1000px row with the share signals of AppShell's `rightContainerFlexGrow()`: the
   * 2-pane share while split, the 1-pane `splitRatio` (0.3) as soon as the last pane closes, dropped in the same
   * flush as the panes empty.
   */
  async function mountShareHost(): Promise<ShareHostHarness> {
    installFakeWaapi();
    installFakeResizeObserver();
    document.documentElement.removeAttribute('data-instant-motion');
    document.documentElement.setAttribute('data-reduced-motion', 'false');
    await new Promise((resolveWait) => setTimeout(resolveWait, 40));
    await nextFrame();
    await nextFrame();

    const registry = createRightPaneRegistry([
      {
        kind: 'browser',
        label: 'Browser',
        allowMultiple: true,
        component: () => <div>Browser</div>,
      },
    ]);
    const onePane: readonly SharePane[] = [
      { id: 'pane-a', activeTabId: 'ta', tabs: [{ id: 'ta', kind: 'browser' }] },
    ];
    const twoPanes: readonly SharePane[] = [
      { id: 'pane-a', activeTabId: 'ta', tabs: [{ id: 'ta', kind: 'browser' }] },
      { id: 'pane-b', activeTabId: 'tb', tabs: [{ id: 'tb', kind: 'browser' }] },
    ];
    const [panes, setPanes] = createSolidSignal<readonly SharePane[]>(onePane);
    const [containerFlexGrow, setContainerFlexGrow] = createSolidSignal(0.3);

    const rect = (width: number): DOMRect =>
      ({
        x: 0,
        y: 0,
        width,
        height: 600,
        top: 0,
        left: 0,
        right: width,
        bottom: 600,
        toJSON: () => ({}),
      }) as DOMRect;
    let host: HTMLElement | undefined;
    let renderedWidth: number | undefined;
    // Flexbox model of a 1000px row: a parked host is 0, a presence-pinned host is exactly its `flex` size, a
    // rendered width stands in for a running share spring, and otherwise the inline `flex-grow` share decides,
    // so a dropped share measures as a crushed width.
    const hostWidth = (el: HTMLElement): number => {
      if (el.style.flex === '0 0 0px') return 0;
      const pinned = /^0 0 (\d+(?:\.\d+)?)px$/.exec(el.style.flex);
      if (pinned) return Number(pinned[1]);
      if (renderedWidth !== undefined) return renderedWidth;
      return el.style.flexGrow === '' ? 1000 : Math.round(1000 * Number(el.style.flexGrow));
    };
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.hasAttribute('data-right-pane-group')) {
        const parent = this.parentElement;
        return rect(parent ? hostWidth(parent) : 0);
      }
      if (this === host || this.hasAttribute('data-right-split-host')) return rect(hostWidth(this));
      return rect(1000);
    };

    const { container } = render(() => (
      <div data-stage="true" style={{ display: 'flex', 'flex-direction': 'row' }}>
        <style>{'.flex { display: flex; }'}</style>
        <div data-canvas="true" style={{ 'flex-grow': '1' }} />
        <RightSplitHost
          panes={panes()}
          registry={registry}
          containerFlexGrow={containerFlexGrow()}
          onSelectTab={() => {}}
          onCloseTab={() => {}}
          onSpawnTab={() => {}}
        />
      </div>
    ));
    flushSolid();
    await finishAllAnimations();
    flushSolid();
    const element = container.querySelector<HTMLElement>('[data-right-split-host="true"]');
    const paneGroup = element?.querySelector<HTMLElement>('[data-right-pane-group="true"]');
    if (!element || !paneGroup) throw new Error('Expected the right split host and its pane group');
    host = element;
    expect(host.style.flexGrow).toBe('0.3');
    return {
      host,
      group: paneGroup,
      onePane,
      twoPanes,
      setPanes,
      setContainerFlexGrow,
      setRenderedWidth: (width) => {
        renderedWidth = width;
      },
      notifyHostObservers: () => {
        for (const observer of FakeResizeObserver.instances) {
          if (observer.targets.includes(element)) observer.trigger();
        }
      },
    };
  }

  test('closing RightSplitHost from a settled 2-pane split exits from the last open 620px width, not the crushed 1-pane share', async () => {
    const {
      host,
      group,
      onePane,
      twoPanes,
      setPanes,
      setContainerFlexGrow,
      setRenderedWidth,
      notifyHostObservers,
    } = await mountShareHost();
    // Observation starts at the 1-pane rest, so the browser reports the 300px resting width once.
    notifyHostObservers();

    // Split right: AppShell widens the right group's share to 0.62, so the host springs towards 620px.
    animations = [];
    setPanes(twoPanes);
    setContainerFlexGrow(0.62);
    flushSolid();
    // The browser's last notification carries the settled 620px, but it lands in the frame the spring ends,
    // before the motion count drops, and nothing follows it. These are every notification a real browser
    // delivers; nothing may be reported once the spring has settled.
    setRenderedWidth(620);
    notifyHostObservers();
    await finishAllAnimations();
    flushSolid();
    setRenderedWidth(undefined);
    expect(host.style.flexGrow).toBe('0.62');
    expect(layoutMotionCount()).toBe(0);

    // Close both panes: the share drops to the 1-pane `splitRatio` synchronously. Measuring now would force a
    // layout at the crushed 300px, so the exit must slide out from the last open 620px.
    animations = [];
    setPanes([]);
    setContainerFlexGrow(0.3);
    flushSolid();
    const exitAnim = animations.find((a) => a.el === host && a.name === 'flexBasis');
    expect(exitAnim?.frames).toEqual(['620px', '0px']);
    expect(host.style.flex).toBe('0 0 620px');
    // `runExit` pins the start size before `anchorContent` measures, so the group keeps its full 2-pane width.
    expect(group.style.flex).toBe('0 0 620px');
    expect(group.style.minWidth).toBe('620px');
    await finishAllAnimations();
    flushSolid();
    expect(host.style.flex).toBe('0 0 0px');
    expect(host.style.visibility).toBe('hidden');

    // Reopen with 1 pane: the host adopts the fresh 1-pane share again.
    animations = [];
    setPanes(onePane);
    flushSolid();
    const reopenAnim = animations.find((a) => a.el === host && a.name === 'flexBasis');
    expect(reopenAnim?.frames).toEqual(['0px', '300px']);
    await finishAllAnimations();
    flushSolid();
    expect(host.style.flexGrow).toBe('0.3');
  });

  test('closing RightSplitHost mid share-spring exits from the width the browser last reported, not the stale 1-pane rest', async () => {
    const {
      host,
      group,
      twoPanes,
      setPanes,
      setContainerFlexGrow,
      setRenderedWidth,
      notifyHostObservers,
    } = await mountShareHost();
    // Observation starts at the 1-pane rest, so the browser reports the 300px resting width once.
    notifyHostObservers();

    // Split right: the host's share springs from 0.3 towards 0.62 and is still running.
    animations = [];
    setPanes(twoPanes);
    setContainerFlexGrow(0.62);
    flushSolid();
    expect(layoutMotionCount()).toBeGreaterThan(0);
    // Mid-spring the browser lays the host out at an intermediate width and reports it while the motion runs.
    setRenderedWidth(544);
    notifyHostObservers();

    // Close both panes mid-spring. The resting 300px is stale and Solid has already dropped the share, so the
    // exit must slide out from the 544px the browser last reported.
    animations = [];
    setPanes([]);
    setContainerFlexGrow(0.3);
    flushSolid();
    const exitAnim = animations.find((a) => a.el === host && a.name === 'flexBasis');
    expect(exitAnim?.frames).toEqual(['544px', '0px']);
    expect(host.style.flex).toBe('0 0 544px');
    expect(group.style.flex).toBe('0 0 544px');
    // The share spring ends before the exit does, and the exit still parks the host with no share left behind.
    setRenderedWidth(undefined);
    await finishAllAnimations();
    flushSolid();
    expect(host.style.flex).toBe('0 0 0px');
    expect(host.style.flexGrow).toBe('0');
    expect(host.style.visibility).toBe('hidden');
  });

  test('spam-toggling RightSplitHost and SecondaryDrawerHost mid-close reverses from live width without leaking resting or LAYOUT_ENTERING_ATTR', async () => {
    installFakeWaapi();
    document.documentElement.removeAttribute('data-instant-motion');
    document.documentElement.setAttribute('data-reduced-motion', 'false');
    await new Promise((resolveWait) => setTimeout(resolveWait, 40));
    await nextFrame();
    await nextFrame();

    let liveSplitWidth = 400;
    let liveDrawerWidth = 264;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.hasAttribute('data-layout-left-pane')) {
        const w = this.style.width === '0px' ? 0 : liveDrawerWidth;
        return {
          x: 0,
          y: 0,
          width: w,
          height: 600,
          top: 0,
          left: 0,
          right: w,
          bottom: 600,
          toJSON: () => ({}),
        } as DOMRect;
      }
      const w = this.style.flex === '0 0 0px' ? 0 : liveSplitWidth;
      return {
        x: 0,
        y: 0,
        width: w,
        height: 600,
        top: 0,
        left: 0,
        right: w,
        bottom: 600,
        toJSON: () => ({}),
      } as DOMRect;
    };

    const paneRegistry = createRightPaneRegistry([
      {
        kind: 'browser',
        label: 'Browser',
        allowMultiple: true,
        component: () => <div>Browser</div>,
      },
    ]);
    const drawerRegistry = createDrawerRegistry([
      {
        id: 'threads',
        label: 'Sessions',
        icon: () => <span>S</span>,
        order: 1,
        component: () => <div>Threads</div>,
      },
    ]);
    const onePane = [
      { id: 'pane-a', activeTabId: 'ta', tabs: [{ id: 'ta', kind: 'browser' as const }] },
    ];

    const [panes, setPanes] = createSolidSignal<readonly (typeof onePane)[number][]>(onePane);
    const [drawerOpen, setDrawerOpen] = createSolidSignal(true);

    const { container } = render(() => (
      <div data-stage="true" style={{ display: 'flex', 'flex-direction': 'row' }}>
        <div data-workspace-canvas="true" style={{ display: 'flex', 'flex-grow': '1' }}>
          <SecondaryDrawerHost
            open={drawerOpen()}
            activeDrawerId="threads"
            registry={drawerRegistry}
            onClose={() => {}}
          />
        </div>
        <RightSplitHost
          panes={panes()}
          registry={paneRegistry}
          onSelectTab={() => {}}
          onCloseTab={() => {}}
          onSpawnTab={() => {}}
        />
      </div>
    ));
    flushSolid();
    await finishAllAnimations();
    flushSolid();

    const splitHost = container.querySelector<HTMLElement>(
      '[data-right-split-host="true"]',
    ) as HTMLElement;
    const drawerHost = container.querySelector<HTMLElement>(
      '[data-layout-left-pane="true"]',
    ) as HTMLElement;

    // Start closing both.
    animations = [];
    setPanes([]);
    setDrawerOpen(false);
    flushSolid();

    // Simulate mid-flight rendered widths before reopening mid-close.
    liveSplitWidth = 180;
    liveDrawerWidth = 110;
    animations = [];
    // Reopen mid-close: live width is captured before stop(), then target measures full width (400 / 264).
    const origGetRect = HTMLElement.prototype.getBoundingClientRect;
    let splitReads = 0;
    let drawerReads = 0;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this === splitHost) {
        splitReads += 1;
        // 1st read is liveSize before stop(), 2nd read is target after unpark.
        const w = splitReads === 1 ? 180 : 400;
        return {
          x: 0,
          y: 0,
          width: w,
          height: 600,
          top: 0,
          left: 0,
          right: w,
          bottom: 600,
          toJSON: () => ({}),
        } as DOMRect;
      }
      if (this === drawerHost) {
        drawerReads += 1;
        const w = drawerReads === 1 ? 110 : 264;
        return {
          x: 0,
          y: 0,
          width: w,
          height: 600,
          top: 0,
          left: 0,
          right: w,
          bottom: 600,
          toJSON: () => ({}),
        } as DOMRect;
      }
      return origGetRect.call(this);
    };

    setPanes(onePane);
    setDrawerOpen(true);
    flushSolid();

    const splitReopen = animations.find((a) => a.el === splitHost && a.name === 'flexBasis');
    const drawerReopen = animations.find((a) => a.el === drawerHost && a.name === 'width');
    expect(splitReopen?.frames).toEqual(['180px', '400px']);
    expect(drawerReopen?.frames).toEqual(['110px', '264px']);
    // Interrupted exit must NOT have left either host parked/inert.
    expect(splitHost.hasAttribute('inert')).toBe(false);
    expect(drawerHost.hasAttribute('inert')).toBe(false);

    await finishAllAnimations();
    flushSolid();
    expect(splitHost.hasAttribute(LAYOUT_ENTERING_ATTR)).toBe(false);
    expect(splitHost.getAttribute('data-right-split-host')).toBe('true');
    expect(drawerHost.getAttribute('data-secondary-drawer-host')).toBe('true');
  });

  test('closing RightSplitHost animates --ura-right-pane-reveal on .ura-inspector-reveal even when Inspector mounts in response to onRevealActiveChange(true)', async () => {
    installFakeWaapi();
    document.documentElement.removeAttribute('data-instant-motion');
    document.documentElement.setAttribute('data-reduced-motion', 'false');
    await new Promise((resolveWait) => setTimeout(resolveWait, 40));
    await nextFrame();
    await nextFrame();

    HTMLElement.prototype.getBoundingClientRect = () =>
      ({
        x: 0,
        y: 0,
        width: 400,
        height: 600,
        top: 0,
        left: 0,
        right: 400,
        bottom: 600,
        toJSON: () => ({}),
      }) as DOMRect;

    const registry = createRightPaneRegistry([
      {
        kind: 'browser',
        label: 'Browser',
        allowMultiple: true,
        component: () => <div>Browser</div>,
      },
    ]);
    const onePane = [
      { id: 'pane-a', activeTabId: 'ta', tabs: [{ id: 'ta', kind: 'browser' as const }] },
    ];
    const [panes, setPanes] = createSolidSignal<readonly (typeof onePane)[number][]>(onePane);
    const [revealActive, setRevealActive] = createSolidSignal(false);

    const { container } = render(() => (
      <div data-stage="true" style={{ display: 'flex', 'flex-direction': 'row' }}>
        <div data-canvas="true" style={{ 'flex-grow': '1' }}>
          <Show when={revealActive()}>
            <div class="ura-inspector-reveal" data-testid="inspector" />
          </Show>
        </div>
        <RightSplitHost
          panes={panes()}
          registry={registry}
          onRevealActiveChange={(active) => setRevealActive(active)}
          onSelectTab={() => {}}
          onCloseTab={() => {}}
          onSpawnTab={() => {}}
        />
      </div>
    ));
    flushSolid();
    await finishAllAnimations();
    await flushMicrotasks();
    flushSolid();
    expect(container.querySelector('.ura-inspector-reveal')).toBeNull();

    animations = [];
    setPanes([]);
    flushSolid();
    await flushMicrotasks();
    flushSolid();

    const inspector = container.querySelector<HTMLElement>('.ura-inspector-reveal');
    expect(inspector).not.toBeNull();
    const inspectorAnim = animations.find(
      (a) => a.el === inspector && a.name === '--ura-right-pane-reveal',
    );
    expect(inspectorAnim).toBeDefined();
    expect(inspectorAnim?.frames).toEqual(['400px', '0px']);

    await finishAllAnimations();
    await flushMicrotasks();
    flushSolid();
    expect(revealActive()).toBe(false);
  });

  test('opening RightSplitHost covers Inspector in place with --ura-right-pane-reveal attached directly to .ura-inspector-reveal', async () => {
    installFakeWaapi();
    document.documentElement.removeAttribute('data-instant-motion');
    document.documentElement.setAttribute('data-reduced-motion', 'false');
    await new Promise((resolveWait) => setTimeout(resolveWait, 40));
    await nextFrame();
    await nextFrame();

    HTMLElement.prototype.getBoundingClientRect = () =>
      ({
        x: 0,
        y: 0,
        width: 400,
        height: 600,
        top: 0,
        left: 0,
        right: 400,
        bottom: 600,
        toJSON: () => ({}),
      }) as DOMRect;

    const registry = createRightPaneRegistry([
      {
        kind: 'browser',
        label: 'Browser',
        allowMultiple: true,
        component: () => <div>Browser</div>,
      },
    ]);
    const onePane = [
      { id: 'pane-a', activeTabId: 'ta', tabs: [{ id: 'ta', kind: 'browser' as const }] },
    ];
    const [panes, setPanes] = createSolidSignal<readonly (typeof onePane)[number][]>([]);
    const [revealActive, setRevealActive] = createSolidSignal(false);

    const { container } = render(() => (
      <div data-stage="true" style={{ display: 'flex', 'flex-direction': 'row' }}>
        <div data-canvas="true" style={{ 'flex-grow': '1' }}>
          <Show when={panes().length === 0 || revealActive()}>
            <div class="ura-inspector-reveal" data-testid="inspector" />
          </Show>
        </div>
        <RightSplitHost
          panes={panes()}
          registry={registry}
          onRevealActiveChange={(active) => setRevealActive(active)}
          onSelectTab={() => {}}
          onCloseTab={() => {}}
          onSpawnTab={() => {}}
        />
      </div>
    ));
    flushSolid();
    await finishAllAnimations();
    await flushMicrotasks();
    flushSolid();
    expect(container.querySelector('.ura-inspector-reveal')).not.toBeNull();

    animations = [];
    setPanes(onePane);
    flushSolid();
    await flushMicrotasks();
    flushSolid();

    const inspector = container.querySelector<HTMLElement>('.ura-inspector-reveal');
    expect(inspector).not.toBeNull();
    const inspectorAnim = animations.find(
      (a) => a.el === inspector && a.name === '--ura-right-pane-reveal',
    );
    expect(inspectorAnim).toBeDefined();
    expect(inspectorAnim?.frames).toEqual(['0px', '400px']);

    await finishAllAnimations();
    await flushMicrotasks();
    flushSolid();
    expect(revealActive()).toBe(false);
    expect(inspector?.style.getPropertyValue('--ura-right-pane-reveal')).toBe('');
  });

  test('reveal sync observer disconnects in cleanup when .ura-inspector-reveal never mounts (narrow)', async () => {
    installFakeWaapi();
    const OriginalMutationObserver = globalThis.MutationObserver;
    interface TrackedObserver {
      target: Node | undefined;
      subtree: boolean;
      disconnected: boolean;
    }
    const tracked: TrackedObserver[] = [];
    class TrackingMutationObserver extends OriginalMutationObserver {
      target: Node | undefined = undefined;
      subtree = false;
      disconnected = false;
      constructor(callback: MutationCallback) {
        super(callback);
        tracked.push(this);
      }
      override observe(target: Node, options?: MutationObserverInit): void {
        this.target = target;
        this.subtree = options?.subtree === true;
        super.observe(target, options);
      }
      override disconnect(): void {
        this.disconnected = true;
        super.disconnect();
      }
    }
    globalThis.MutationObserver = TrackingMutationObserver as typeof MutationObserver;
    try {
      document.documentElement.removeAttribute('data-instant-motion');
      document.documentElement.setAttribute('data-reduced-motion', 'false');
      await new Promise((resolveWait) => setTimeout(resolveWait, 40));
      await nextFrame();
      await nextFrame();

      HTMLElement.prototype.getBoundingClientRect = () =>
        ({
          x: 0,
          y: 0,
          width: 400,
          height: 600,
          top: 0,
          left: 0,
          right: 400,
          bottom: 600,
          toJSON: () => ({}),
        }) as DOMRect;

      const registry = createRightPaneRegistry([
        {
          kind: 'browser',
          label: 'Browser',
          allowMultiple: true,
          component: () => <div>Browser</div>,
        },
      ]);
      const onePane = [
        { id: 'pane-a', activeTabId: 'ta', tabs: [{ id: 'ta', kind: 'browser' as const }] },
      ];
      const [panes, setPanes] = createSolidSignal<readonly (typeof onePane)[number][]>([]);

      const { container } = render(() => (
        <div data-stage="true" style={{ display: 'flex', 'flex-direction': 'row' }}>
          <div data-canvas="true" style={{ 'flex-grow': '1' }} />
          <RightSplitHost
            panes={panes()}
            registry={registry}
            onSelectTab={() => {}}
            onCloseTab={() => {}}
            onSpawnTab={() => {}}
          />
        </div>
      ));
      flushSolid();
      await finishAllAnimations();
      await flushMicrotasks();
      flushSolid();

      const stage = container.querySelector('[data-stage="true"]');
      tracked.length = 0;
      animations = [];
      setPanes(onePane);
      flushSolid();
      await flushMicrotasks();
      flushSolid();
      await finishAllAnimations();
      await flushMicrotasks();
      flushSolid();

      const syncObservers = tracked.filter((o) => o.subtree && o.target === stage);
      expect(syncObservers.length).toBeGreaterThan(0);
      for (const observer of syncObservers) expect(observer.disconnected).toBe(true);

      // Behavioral half of the leak check: an Inspector mounting after settle gets no reveal.
      const late = document.createElement('div');
      late.className = 'ura-inspector-reveal';
      container.querySelector('[data-canvas="true"]')?.appendChild(late);
      await flushMicrotasks();
      flushSolid();
      expect(
        animations.find((a) => a.el === late && a.name === '--ura-right-pane-reveal'),
      ).toBeUndefined();
      expect(late.style.getPropertyValue('--ura-right-pane-reveal')).toBe('');
    } finally {
      globalThis.MutationObserver = OriginalMutationObserver;
    }
  });

  async function mountTwoPaneHostForGhost() {
    installFakeWaapi();
    document.documentElement.removeAttribute('data-instant-motion');
    document.documentElement.setAttribute('data-reduced-motion', 'false');
    await new Promise((resolveWait) => setTimeout(resolveWait, 40));
    await nextFrame();
    await nextFrame();

    HTMLElement.prototype.getBoundingClientRect = () =>
      ({
        x: 0,
        y: 0,
        width: 400,
        height: 600,
        top: 0,
        left: 0,
        right: 400,
        bottom: 600,
        toJSON: () => ({}),
      }) as DOMRect;

    const registry = createRightPaneRegistry([
      {
        kind: 'browser',
        label: 'Browser',
        allowMultiple: true,
        component: () => <div>Browser</div>,
      },
    ]);
    const primaryPane = {
      id: 'primary',
      activeTabId: 'tp',
      tabs: [{ id: 'tp', kind: 'browser' as const }],
    };
    const secondaryPane = {
      id: 'secondary',
      activeTabId: 'ts',
      tabs: [{ id: 'ts', kind: 'browser' as const }],
    };
    const twoPanes = [primaryPane, secondaryPane];
    const [panes, setPanes] = createSolidSignal<readonly (typeof twoPanes)[number][]>(twoPanes);

    const { container } = render(() => (
      <div data-stage="true" style={{ display: 'flex', 'flex-direction': 'row' }}>
        <div data-canvas="true" style={{ 'flex-grow': '1' }} />
        <RightSplitHost
          panes={panes()}
          registry={registry}
          onSelectTab={() => {}}
          onCloseTab={() => {}}
          onSpawnTab={() => {}}
        />
      </div>
    ));
    flushSolid();
    await finishAllAnimations();
    await flushMicrotasks();
    flushSolid();
    animations = [];
    return { container, setPanes, primaryPane, secondaryPane };
  }

  test('closing the left split pane places its exit ghost before the surviving pane, not after it', async () => {
    const { container, setPanes, secondaryPane } = await mountTwoPaneHostForGhost();

    setPanes([secondaryPane]);
    flushSolid();
    await flushMicrotasks();
    await flushMicrotasks();
    flushSolid();

    const group = container.querySelector<HTMLElement>('[data-right-pane-group="true"]');
    const ghost = group?.querySelector<HTMLElement>('[data-motion-ghost="true"]');
    const secondary = group?.querySelector<HTMLElement>('[data-right-pane-id="secondary"]');
    if (!group || !ghost || !secondary) {
      throw new Error('Expected the primary exit ghost and the surviving secondary pane');
    }
    const children = Array.from(group.children);
    expect(children.indexOf(ghost)).toBeLessThan(children.indexOf(secondary));

    await finishAllAnimations();
    await flushMicrotasks();
    flushSolid();
  });

  test('closing the right split pane places its exit ghost after the surviving pane', async () => {
    const { container, setPanes, primaryPane } = await mountTwoPaneHostForGhost();

    setPanes([primaryPane]);
    flushSolid();
    await flushMicrotasks();
    await flushMicrotasks();
    flushSolid();

    const group = container.querySelector<HTMLElement>('[data-right-pane-group="true"]');
    const ghost = group?.querySelector<HTMLElement>('[data-motion-ghost="true"]');
    const primary = group?.querySelector<HTMLElement>('[data-right-pane-id="primary"]');
    if (!group || !ghost || !primary) {
      throw new Error('Expected the secondary exit ghost and the surviving primary pane');
    }
    const children = Array.from(group.children);
    expect(children.indexOf(ghost)).toBeGreaterThan(children.indexOf(primary));

    await finishAllAnimations();
    await flushMicrotasks();
    flushSolid();
  });

  test('closing an expanded RightSplitHost inside WorkspaceShell lets the host exit slide run without split-focus pins', async () => {
    installFakeWaapi();
    document.documentElement.removeAttribute('data-instant-motion');
    document.documentElement.setAttribute('data-reduced-motion', 'false');
    await new Promise((resolveWait) => setTimeout(resolveWait, 40));
    await nextFrame();
    await nextFrame();

    const rect = (width: number): DOMRect =>
      ({
        x: 0,
        y: 0,
        width,
        height: 600,
        top: 0,
        left: 0,
        right: width,
        bottom: 600,
        toJSON: () => ({}),
      }) as DOMRect;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.hasAttribute('data-right-split-host')) {
        const pinned = /^0 0 (\d+(?:\.\d+)?)px$/.exec(this.style.flex);
        return rect(pinned ? Number(pinned[1]) : 700);
      }
      if (this.hasAttribute('data-right-pane-group')) {
        const parent = this.parentElement;
        const pinned = parent ? /^0 0 (\d+(?:\.\d+)?)px$/.exec(parent.style.flex) : null;
        return rect(pinned ? Number(pinned[1]) : 700);
      }
      if (this.hasAttribute('data-shell-drawer-slot')) {
        return rect(this.classList.contains('hidden') ? 0 : 264);
      }
      if (this.hasAttribute('data-workspace-canvas')) return rect(300);
      return rect(1000);
    };

    const registry = createRightPaneRegistry([
      {
        kind: 'browser',
        label: 'Browser',
        allowMultiple: true,
        component: () => <div>Browser</div>,
      },
    ]);
    const twoPanes = [
      { id: 'primary', activeTabId: 'tp', tabs: [{ id: 'tp', kind: 'browser' as const }] },
      { id: 'secondary', activeTabId: 'ts', tabs: [{ id: 'ts', kind: 'browser' as const }] },
    ];
    const [focused, setFocused] = createSolidSignal(true);
    const [panes, setPanes] = createSolidSignal<readonly (typeof twoPanes)[number][]>(twoPanes);

    const { container } = render(() => (
      <WorkspaceShell
        rail={<div />}
        splitFocused={focused()}
        drawer={<div>Drawer</div>}
        main={<div>Main</div>}
        rightSplit={
          <RightSplitHost
            panes={panes()}
            registry={registry}
            expanded={true}
            onSelectTab={() => {}}
            onCloseTab={() => {}}
            onSpawnTab={() => {}}
          />
        }
      />
    ));
    flushSolid();
    await finishAllAnimations();
    await flushMicrotasks();
    flushSolid();
    const host = container.querySelector<HTMLElement>('[data-right-split-host="true"]');
    expect(host).not.toBeNull();
    if (!host) return;

    animations = [];
    // Un-focus and close every pane in the same flush, as AppShell does when the last pane closes.
    setFocused(false);
    setPanes([]);
    flushSolid();
    await flushMicrotasks();
    await flushMicrotasks();
    flushSolid();

    // The split-focus push must not lease its remainder pins onto the host: that would override the
    // host's `flex-basis` and freeze its exit slide. The host's own exit only zeroes its min-width.
    expect(host.style.maxWidth).toBe('');
    expect(host.style.minWidth).not.toContain('calc(100%');
    const exitAnim = animations.find((a) => a.el === host && a.name === 'flexBasis');
    expect(exitAnim?.frames).toEqual(['700px', '0px']);
    // The pre-expansion drawer (264px once unhidden) slides back in on its own, canvas untouched.
    const drawerSlot = container.querySelector<HTMLElement>('[data-shell-drawer-slot="true"]');
    const drawerAnim = animations.find((a) => a.el === drawerSlot && a.name === 'flexBasis');
    expect(drawerAnim?.frames).toEqual(['0px', '264px']);

    await finishAllAnimations();
    await flushMicrotasks();
    flushSolid();
    // Parked agreement: Solid's re-applied `flex-grow` must be 0, not the expanded/retained share,
    // or it overrides the presence park's `flex: 0 0 0px` and resurrects the host box at settle.
    expect(host.style.flexGrow).toBe('0');
    expect(host.style.flexBasis).toBe('0px');
  });

  test('double-toggling RightSplitHost at liveSize 0 parks immediately without animating from the last target', async () => {
    installFakeWaapi();
    document.documentElement.removeAttribute('data-instant-motion');
    document.documentElement.setAttribute('data-reduced-motion', 'false');
    await new Promise((resolveWait) => setTimeout(resolveWait, 40));
    await nextFrame();
    await nextFrame();

    const rect = (width: number): DOMRect =>
      ({
        x: 0,
        y: 0,
        width,
        height: 600,
        top: 0,
        left: 0,
        right: width,
        bottom: 600,
        toJSON: () => ({}),
      }) as DOMRect;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.hasAttribute('data-right-split-host')) {
        const pinned = /^0 0 (\d+(?:\.\d+)?)px$/.exec(this.style.flex);
        return rect(pinned ? Number(pinned[1]) : 400);
      }
      return rect(400);
    };

    const registry = createRightPaneRegistry([
      {
        kind: 'browser',
        label: 'Browser',
        allowMultiple: true,
        component: () => <div>Browser</div>,
      },
    ]);
    const onePane = [
      { id: 'pane-a', activeTabId: 'ta', tabs: [{ id: 'ta', kind: 'browser' as const }] },
    ];
    const [panes, setPanes] = createSolidSignal<readonly (typeof onePane)[number][]>([]);
    const [revealActive, setRevealActive] = createSolidSignal(false);

    const { container } = render(() => (
      <div data-stage="true" style={{ display: 'flex', 'flex-direction': 'row' }}>
        <div data-canvas="true" style={{ 'flex-grow': '1' }} />
        <RightSplitHost
          panes={panes()}
          registry={registry}
          onRevealActiveChange={(active) => setRevealActive(active)}
          onSelectTab={() => {}}
          onCloseTab={() => {}}
          onSpawnTab={() => {}}
        />
      </div>
    ));
    flushSolid();
    await finishAllAnimations();
    await flushMicrotasks();
    flushSolid();

    // Open: the enter starts pinned at `flex: 0 0 0px` (its first frame), still running.
    setPanes(onePane);
    flushSolid();
    await flushMicrotasks();
    flushSolid();
    const host = container.querySelector<HTMLElement>('[data-right-split-host="true"]');
    expect(host).not.toBeNull();
    if (!host) return;
    expect(host.style.flex).toBe('0 0 0px');

    animations = [];
    // Close mid-double-toggle: liveSize is 0, so exit parks at once instead of flashing to 400px.
    setPanes([]);
    flushSolid();
    await flushMicrotasks();
    flushSolid();

    expect(animations.filter((a) => a.el === host && a.name === 'flexBasis')).toEqual([]);
    expect(host.style.visibility).toBe('hidden');
    expect(revealActive()).toBe(false);
  });

  test('BottomDrawerHost stays mounted parked across close/reopen instead of unmounting', async () => {
    installFakeWaapi();
    document.documentElement.removeAttribute('data-instant-motion');
    document.documentElement.setAttribute('data-reduced-motion', 'false');
    await new Promise((resolveWait) => setTimeout(resolveWait, 40));
    await nextFrame();
    await nextFrame();

    HTMLElement.prototype.getBoundingClientRect = () =>
      ({
        x: 0,
        y: 0,
        width: 400,
        height: 220,
        top: 0,
        left: 0,
        right: 400,
        bottom: 220,
        toJSON: () => ({}),
      }) as DOMRect;

    const registry = createBottomPaneRegistry([
      {
        kind: 'terminal',
        label: 'Terminal',
        allowMultiple: true,
        component: (props) => (
          <div
            data-terminal-tab={props.tabId}
            data-view-hidden={props.hidden?.() ? 'true' : 'false'}
          >
            Terminal Output
          </div>
        ),
      },
    ]);
    const [open, setOpen] = createSolidSignal(true);
    const tabs = [{ id: 'term-1', kind: 'terminal' as const }];

    const { container } = render(() => (
      <BottomDrawerHost
        open={open()}
        tabs={tabs}
        activeTabId="term-1"
        registry={registry}
        onSelectTab={() => {}}
        onCloseTab={() => {}}
        onSpawnTab={() => {}}
      />
    ));
    flushSolid();
    await finishAllAnimations();
    await flushMicrotasks();
    flushSolid();
    // The terminal view hydrates after layout motion settles (`createDeferredAfterLayoutMotion`).
    // Earlier tests in this file leave `layoutMotionCount() > 0`, so under a full-file run hydration
    // rides the deferred fallback timer (585ms) instead of the motion-end event: poll until it lands.
    for (
      let waited = 0;
      waited < 2000 && !container.querySelector('[data-terminal-tab="term-1"]');
      waited += 25
    ) {
      await new Promise((resolveWait) => setTimeout(resolveWait, 25));
      await nextFrame();
      await flushMicrotasks();
      flushSolid();
      await finishAllAnimations();
    }
    const frame = container.querySelector<HTMLElement>('[data-bottom-drawer-frame="true"]');
    expect(frame).not.toBeNull();
    if (!frame) return;
    expect(
      container.querySelector('[data-terminal-tab="term-1"]')?.getAttribute('data-view-hidden'),
    ).toBe('false');

    setOpen(false);
    flushSolid();
    await flushMicrotasks();
    flushSolid();
    await finishAllAnimations();
    await flushMicrotasks();
    flushSolid();

    expect(container.querySelector('[data-bottom-drawer-frame="true"]')).toBe(frame);
    expect(frame.style.height).toBe('0px');
    expect(frame.style.visibility).toBe('hidden');
    expect(
      container.querySelector('[data-terminal-tab="term-1"]')?.getAttribute('data-view-hidden'),
    ).toBe('true');
    expect(container.querySelector('[data-motion-ghost="true"]')).toBeNull();

    setOpen(true);
    flushSolid();
    await flushMicrotasks();
    flushSolid();
    await finishAllAnimations();
    await flushMicrotasks();
    flushSolid();

    expect(container.querySelector('[data-bottom-drawer-frame="true"]')).toBe(frame);
    expect(frame.style.height).toBe('');
    expect(
      container.querySelector('[data-terminal-tab="term-1"]')?.getAttribute('data-view-hidden'),
    ).toBe('false');
  });

  test('RightSplitHost preserves PaneContainer keep-alive views while collapsed and parks views hidden', () => {
    let mounts = 0;
    const registry = createRightPaneRegistry([
      {
        kind: 'browser',
        label: 'Browser',
        allowMultiple: true,
        component: (props) => {
          mounts += 1;
          return (
            <div data-view={props.tabId} data-view-hidden={props.hidden?.() ? 'true' : 'false'}>
              Browser
            </div>
          );
        },
      },
    ]);
    const panes = [
      { id: 'pane-a', activeTabId: 'ta', tabs: [{ id: 'ta', kind: 'browser' as const }] },
    ];
    const [currentPanes, setCurrentPanes] =
      createSyncedSignal<readonly (typeof panes)[number][]>(panes);
    const { container } = render(() => (
      <RightSplitHost
        panes={currentPanes()}
        registry={registry}
        onSelectTab={() => {}}
        onCloseTab={() => {}}
        onSpawnTab={() => {}}
      />
    ));
    expect(mounts).toBe(1);
    const view = container.querySelector('[data-view="ta"]');
    expect(view?.getAttribute('data-view-hidden')).toBe('false');

    setCurrentPanes([]);
    expect(container.querySelector('[data-right-split-host="true"]')).toBeNull();
    expect(container.querySelector('[data-view="ta"]')).toBe(view as Element);
    expect(container.querySelector('[data-view="ta"]')?.getAttribute('data-view-hidden')).toBe(
      'true',
    );

    setCurrentPanes(panes);
    expect(container.querySelector('[data-right-split-host="true"]')).not.toBeNull();
    expect(container.querySelector('[data-view="ta"]')).toBe(view as Element);
    expect(container.querySelector('[data-view="ta"]')?.getAttribute('data-view-hidden')).toBe(
      'false',
    );
    expect(mounts).toBe(1);
  });

  test('useInspectorNarrow ignores 0-width and hidden-document matchMedia changes and re-syncs when visible', () => {
    const originalMatchMedia = window.matchMedia;
    const innerWidthDesc = Object.getOwnPropertyDescriptor(window, 'innerWidth');
    const visibilityDesc = Object.getOwnPropertyDescriptor(document, 'visibilityState');

    let currentWidth = 1440;
    let currentVisibility: DocumentVisibilityState = 'visible';
    let currentMatches = false;
    const listeners = new Set<(event: MediaQueryListEvent) => void>();

    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      get: () => currentWidth,
    });
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => currentVisibility,
    });
    window.matchMedia = ((query: string) =>
      ({
        media: query,
        get matches() {
          return currentMatches;
        },
        addEventListener: (_type: string, fn: (event: MediaQueryListEvent) => void) => {
          listeners.add(fn);
        },
        removeEventListener: (_type: string, fn: (event: MediaQueryListEvent) => void) => {
          listeners.delete(fn);
        },
      }) as unknown as MediaQueryList) as typeof window.matchMedia;

    const emitChange = (nextMatches: boolean): void => {
      currentMatches = nextMatches;
      for (const listener of listeners) {
        listener({ matches: nextMatches } as MediaQueryListEvent);
      }
      flushSolid();
    };

    try {
      const Probe = () => {
        const narrow = useInspectorNarrow();
        return <div data-inspector-narrow={narrow() ? 'true' : 'false'} />;
      };
      const { container } = render(() => <Probe />);
      flushSolid();
      const probe = container.querySelector('[data-inspector-narrow]');
      expect(probe?.getAttribute('data-inspector-narrow')).toBe('false');

      // Windows minimize / 0x0 resize glitch: must not flip narrow to true.
      currentWidth = 0;
      emitChange(true);
      expect(probe?.getAttribute('data-inspector-narrow')).toBe('false');

      // Hidden document transition: must not flip narrow to true.
      currentWidth = 800;
      currentVisibility = 'hidden';
      emitChange(true);
      expect(probe?.getAttribute('data-inspector-narrow')).toBe('false');

      // Returning visible at a genuinely narrow width re-syncs narrow to true.
      currentVisibility = 'visible';
      currentMatches = true;
      document.dispatchEvent(new Event('visibilitychange'));
      flushSolid();
      expect(probe?.getAttribute('data-inspector-narrow')).toBe('true');

      // Returning visible at desktop width re-syncs narrow back to false.
      currentWidth = 1440;
      currentMatches = false;
      document.dispatchEvent(new Event('visibilitychange'));
      flushSolid();
      expect(probe?.getAttribute('data-inspector-narrow')).toBe('false');
    } finally {
      window.matchMedia = originalMatchMedia;
      if (innerWidthDesc) {
        Object.defineProperty(window, 'innerWidth', innerWidthDesc);
      }
      if (visibilityDesc) {
        Object.defineProperty(document, 'visibilityState', visibilityDesc);
      }
    }
  });

  test('AppShell ignores 0-width and hidden-document resize events so right split panes stay docked until visible', () => {
    const innerWidthDesc = Object.getOwnPropertyDescriptor(window, 'innerWidth');
    const visibilityDesc = Object.getOwnPropertyDescriptor(document, 'visibilityState');

    let currentWidth = 1440;
    let currentVisibility: DocumentVisibilityState = 'visible';

    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      get: () => currentWidth,
    });
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => currentVisibility,
    });

    try {
      const appearance = { settings: DEFAULT_APPEARANCE_SETTINGS, themes: [] };
      const storage = createMemoryLayoutStorage({
        version: 1,
        leftPanel: 'threads',
        splitTab: 'git',
        splitOpen: true,
        splitRatio: 0.4,
      });
      const { container } = render(() => (
        <AppShell
          ipc={{
            attach: async () => ({
              pid: 1,
              engineVersion: '0.1.0',
              reattached: false,
              pipeName: 'test',
            }),
            getAppearance: async () => appearance,
            updateSettings: async (settings) => ({ ...appearance, settings }),
            scanThemes: async () => [],
            importTheme: async () => {
              throw new Error('unused');
            },
          }}
          layoutStorage={storage}
          restoreSidePaneOnLaunch
          mediaPort={{
            matchMedia: (media) => ({
              media,
              matches: false,
              addEventListener: () => {},
              removeEventListener: () => {},
            }),
          }}
          pickFile={async () => null}
          themeRoot={document.createElement('div')}
          locale="en"
        />
      ));
      flushSolid();

      const group = container.querySelector<HTMLElement>('[data-right-pane-group="true"]');
      expect(group).not.toBeNull();
      expect(group?.classList.contains('absolute')).toBe(false);

      // 0-width Windows minimize resize must not flip RightSplitHost into overlay mode.
      currentWidth = 0;
      window.dispatchEvent(new Event('resize'));
      flushSolid();
      expect(group?.classList.contains('absolute')).toBe(false);

      // Hidden-document narrow resize must also be ignored.
      currentWidth = 800;
      currentVisibility = 'hidden';
      window.dispatchEvent(new Event('resize'));
      flushSolid();
      expect(group?.classList.contains('absolute')).toBe(false);

      // Becoming visible again at a narrow width re-syncs overlay mode.
      currentVisibility = 'visible';
      document.dispatchEvent(new Event('visibilitychange'));
      flushSolid();
      expect(group?.classList.contains('absolute')).toBe(true);
    } finally {
      if (innerWidthDesc) {
        Object.defineProperty(window, 'innerWidth', innerWidthDesc);
      }
      if (visibilityDesc) {
        Object.defineProperty(document, 'visibilityState', visibilityDesc);
      }
    }
  });

  test('opening left drawer while split is expanded does not pin drawerSlot to 0px during un-focus', async () => {
    installFakeWaapi();
    document.documentElement.removeAttribute('data-instant-motion');
    document.documentElement.setAttribute('data-reduced-motion', 'false');
    await new Promise((resolveWait) => setTimeout(resolveWait, 40));
    await nextFrame();
    await nextFrame();

    const rect = (width: number): DOMRect =>
      ({
        x: 0,
        y: 0,
        width,
        height: 600,
        top: 0,
        left: 0,
        right: width,
        bottom: 600,
        toJSON: () => ({}),
      }) as DOMRect;

    const drawerRegistry = createDrawerRegistry([
      {
        id: 'threads',
        label: 'Sessions',
        icon: () => <span>S</span>,
        order: 1,
        component: () => <div data-drawer-body="threads">Threads</div>,
      },
    ]);
    const rightRegistry = createRightPaneRegistry([
      {
        kind: 'browser',
        label: 'Browser',
        allowMultiple: true,
        component: () => <div>Browser</div>,
      },
    ]);
    const onePane = [
      { id: 'primary', activeTabId: 'tp', tabs: [{ id: 'tp', kind: 'browser' as const }] },
    ];
    const [focused, setFocused] = createSolidSignal(true);
    const [drawerOpen, setDrawerOpen] = createSolidSignal(false);

    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      // On frame 1 of SecondaryDrawerHost opening from closed, the slot still measures 0px.
      if (this.hasAttribute('data-shell-drawer-slot')) return rect(0);
      if (this.hasAttribute('data-layout-left-pane')) {
        return rect(this.style.width === '0px' ? 0 : 264);
      }
      if (this.hasAttribute('data-right-split-host')) return rect(400);
      if (this.hasAttribute('data-workspace-canvas')) return rect(600);
      return rect(1000);
    };

    const { container } = render(() => (
      <WorkspaceShell
        rail={<div />}
        splitFocused={focused()}
        drawer={
          <SecondaryDrawerHost
            open={drawerOpen()}
            activeDrawerId="threads"
            registry={drawerRegistry}
            onClose={() => {}}
          />
        }
        main={<div>Main</div>}
        rightSplit={
          <RightSplitHost
            panes={onePane}
            registry={rightRegistry}
            expanded={focused()}
            onSelectTab={() => {}}
            onCloseTab={() => {}}
            onSpawnTab={() => {}}
          />
        }
      />
    ));
    flushSolid();
    await finishAllAnimations();
    await flushMicrotasks();
    flushSolid();

    const canvas = container.querySelector<HTMLElement>('[data-workspace-canvas="true"]');
    const drawerSlot = container.querySelector<HTMLElement>('[data-shell-drawer-slot="true"]');
    expect(canvas).not.toBeNull();
    expect(drawerSlot).not.toBeNull();
    if (!canvas || !drawerSlot) return;

    animations = [];
    // Opening the left drawer auto-un-expands the split in the same flush.
    setDrawerOpen(true);
    setFocused(false);
    flushSolid();
    await flushMicrotasks();
    await flushMicrotasks();
    flushSolid();

    // drawerSlot must NOT be pinned to 0px or animated with --ura-shell-push while lastD <= 0.
    expect(drawerSlot.style.flex).toBe('');
    expect(drawerSlot.style.getPropertyValue('--ura-shell-push')).toBe('');
    expect(animations.some((a) => a.el === drawerSlot && a.name === '--ura-shell-push')).toBe(
      false,
    );
    // Canvas still runs the un-focus push cleanly.
    expect(animations.some((a) => a.el === canvas && a.name === '--ura-shell-push')).toBe(true);

    await finishAllAnimations();
    await flushMicrotasks();
    flushSolid();
    expect(drawerSlot.style.flex).toBe('');
  });

  test('expanding the split starts from the width the canvas had before the expanded styles applied', async () => {
    installFakeWaapi();
    document.documentElement.setAttribute('data-reduced-motion', 'false');
    await nextFrame();
    await nextFrame();
    const [focused, setFocused] = createSolidSignal(false);
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const host = document.querySelector<HTMLElement>('[data-right-split-host]');
      // The expanded split host claims more space as soon as its styles apply.
      const width = this.hasAttribute('data-workspace-canvas')
        ? host?.style.flexGrow === '1'
          ? 500
          : 600
        : this.hasAttribute('data-shell-drawer-slot')
          ? 0
          : 400;
      return {
        x: 0,
        y: 0,
        width,
        height: 500,
        top: 0,
        left: 0,
        right: width,
        bottom: 500,
      } as DOMRect;
    };
    const { container } = render(() => (
      <WorkspaceShell
        rail={<div />}
        splitFocused={focused()}
        main={<div>Main</div>}
        rightSplit={
          <div data-right-split-host="true" style={{ 'flex-grow': focused() ? 1 : 0.4 }} />
        }
      />
    ));
    flushSolid();
    const canvas = container.querySelector<HTMLElement>('[data-workspace-canvas="true"]');
    setFocused(true);
    flushSolid();
    const push = animations.find((a) => a.el === canvas && a.name === '--ura-shell-push');
    // 600px resting minus the 360px compact chat.
    expect(push?.frames).toEqual(['0px', '240px']);
    expect(canvas?.style.minWidth).toContain('600px');
    await finishAllAnimations();
  });

  test('BottomDrawerHost keeps last-tab content rendered during exit and clears it at rest', async () => {
    installFakeWaapi();
    document.documentElement.removeAttribute('data-instant-motion');
    document.documentElement.setAttribute('data-reduced-motion', 'false');
    await new Promise((resolveWait) => setTimeout(resolveWait, 40));
    await nextFrame();
    await nextFrame();

    HTMLElement.prototype.getBoundingClientRect = () =>
      ({
        x: 0,
        y: 0,
        width: 400,
        height: 220,
        top: 0,
        left: 0,
        right: 400,
        bottom: 220,
        toJSON: () => ({}),
      }) as DOMRect;

    const registry = createBottomPaneRegistry([
      {
        kind: 'terminal',
        label: 'Terminal',
        allowMultiple: true,
        component: (props) => (
          <div
            data-terminal-tab={props.tabId}
            data-view-hidden={props.hidden?.() ? 'true' : 'false'}
          >
            Terminal Output
          </div>
        ),
      },
    ]);
    const [tabs, setTabs] = createSolidSignal<
      readonly { readonly id: string; readonly kind: 'terminal' }[]
    >([{ id: 'term-1', kind: 'terminal' }]);
    const [activeTabId, setActiveTabId] = createSolidSignal<string | null>('term-1');

    const { container } = render(() => (
      <BottomDrawerHost
        open={true}
        tabs={tabs()}
        activeTabId={activeTabId()}
        registry={registry}
        onSelectTab={() => {}}
        onCloseTab={() => {}}
        onSpawnTab={() => {}}
      />
    ));
    flushSolid();
    await finishAllAnimations();
    await flushMicrotasks();
    flushSolid();
    for (
      let waited = 0;
      waited < 2000 && !container.querySelector('[data-terminal-tab="term-1"]');
      waited += 25
    ) {
      await new Promise((resolveWait) => setTimeout(resolveWait, 25));
      await nextFrame();
      await flushMicrotasks();
      flushSolid();
      await finishAllAnimations();
    }
    expect(container.querySelector('[data-terminal-tab="term-1"]')).not.toBeNull();

    animations = [];
    // Close the last tab: drawer starts exiting while still !restCollapsed().
    setTabs([]);
    setActiveTabId(null);
    flushSolid();
    await flushMicrotasks();
    flushSolid();

    // During exit, the last tab's content must remain rendered so it slides out instead of an empty shell.
    const frame = container.querySelector<HTMLElement>('[data-bottom-drawer-frame="true"]');
    expect(frame).not.toBeNull();
    expect(animations.some((a) => a.el === frame && a.name === 'height')).toBe(true);
    expect(container.querySelector('[data-terminal-tab="term-1"]')).not.toBeNull();

    // Once the exit settles at rest, the retained snapshot clears and the closed view disposes.
    await finishAllAnimations();
    await flushMicrotasks();
    flushSolid();
    expect(frame?.style.height).toBe('0px');
    expect(frame?.style.visibility).toBe('hidden');
    expect(container.querySelector('[data-terminal-tab="term-1"]')).toBeNull();
  });

  test('expanded 1-pane and 2-pane close keeps flex-grow: 0, pins compact canvas, freezes splitter/icon, and anchors right', async () => {
    installFakeWaapi();
    document.documentElement.removeAttribute('data-instant-motion');
    document.documentElement.setAttribute('data-reduced-motion', 'false');
    await new Promise((resolveWait) => setTimeout(resolveWait, 40));
    await nextFrame();
    await nextFrame();

    const rect = (width: number): DOMRect =>
      ({
        x: 0,
        y: 0,
        width,
        height: 600,
        top: 0,
        left: 0,
        right: width,
        bottom: 600,
        toJSON: () => ({}),
      }) as DOMRect;
    // Return degenerate 0x0 rects for the host position checks so only explicit `edge: 'end'` guarantees anchoring.
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.hasAttribute('data-right-split-host')) {
        const pinned = /^0 0 (\d+(?:\.\d+)?)px$/.exec(this.style.flex);
        return rect(pinned ? Number(pinned[1]) : 700);
      }
      if (this.hasAttribute('data-workspace-canvas')) return rect(360);
      return rect(0);
    };

    const registry = createRightPaneRegistry([
      {
        kind: 'browser',
        label: 'Browser',
        allowMultiple: true,
        component: () => <div>Browser</div>,
      },
    ]);
    for (const share of [0.45, 0.667]) {
      animations = [];
      const panesSeed =
        share > 0.5
          ? [
              { id: 'primary', activeTabId: 'tp', tabs: [{ id: 'tp', kind: 'browser' as const }] },
              {
                id: 'secondary',
                activeTabId: 'ts',
                tabs: [{ id: 'ts', kind: 'browser' as const }],
              },
            ]
          : [{ id: 'primary', activeTabId: 'tp', tabs: [{ id: 'tp', kind: 'browser' as const }] }];
      const [expanded, setExpanded] = createSolidSignal(true);
      const [panes, setPanes] = createSolidSignal<readonly (typeof panesSeed)[number][]>(panesSeed);
      const [revealActive, setRevealActive] = createSolidSignal(false);

      const { container, unmount } = render(() => (
        <WorkspaceShell
          rail={<div />}
          splitFocused={expanded() && panes().length > 0}
          splitOpen={panes().length > 0}
          mainStyle={
            expanded() && panes().length > 0
              ? { 'flex-grow': 0 }
              : { 'flex-grow': panes().length > 0 ? 1 - share : 1 }
          }
          main={
            <Show when={panes().length === 0 || revealActive()}>
              <div class="ura-inspector-reveal" />
            </Show>
          }
          rightSplit={
            <RightSplitHost
              panes={panes()}
              registry={registry}
              expanded={expanded()}
              containerFlexGrow={share}
              onRevealActiveChange={setRevealActive}
              primarySplitter={{
                ariaLabel: 'Resize split',
                value: 1 - share,
                min: 0.2,
                max: 0.8,
                onChange: () => {},
                onReset: () => {},
              }}
              onSelectTab={() => {}}
              onCloseTab={() => {}}
              onSpawnTab={() => {}}
            />
          }
        />
      ));
      flushSolid();
      await finishAllAnimations();
      await flushMicrotasks();
      flushSolid();

      const host = container.querySelector<HTMLElement>('[data-right-split-host="true"]');
      const canvas = container.querySelector<HTMLElement>('[data-workspace-canvas="true"]');
      expect(host).not.toBeNull();
      expect(canvas).not.toBeNull();
      if (!host || !canvas) continue;
      // Simulate `.ura-main-compact` setting `flex-grow: 0` on the canvas before exit runs.
      canvas.style.flexGrow = '0';

      animations = [];
      // Flush 1: close panes (as AppShell does on last tab close).
      setPanes([]);
      flushSolid();
      await flushMicrotasks();
      flushSolid();

      // Flush 2: `expanded` flips true -> false one flush later while the exit slide is mid-flight.
      setExpanded(false);
      flushSolid();
      await flushMicrotasks();
      flushSolid();

      // `host.style.flexGrow` MUST remain '0' during exit even after `expanded` flips false with real containerFlexGrow.
      expect(host.style.flexGrow).toBe('0');
      // `<Splitter>` MUST NOT mount mid-exit while closing from expanded.
      expect(container.querySelector('[role="separator"][aria-label="Resize split"]')).toBeNull();
      // Explicit `edge: 'end'` guarantees `slideAnchor === 'start'` (never `justify-content: flex-end`).
      expect(host.style.justifyContent).not.toBe('flex-end');
      // `LAYOUT_GROWER_ATTR` allows `pinRemainder` & reveal companion to find compact canvas (`flexGrow: 0`).
      expect(canvas.style.minWidth).toContain('var(--ura-right-pane-reveal)');
      expect(animations.some((a) => a.el === canvas && a.name === '--ura-right-pane-reveal')).toBe(
        true,
      );
      const inspector = container.querySelector<HTMLElement>('.ura-inspector-reveal');
      expect(inspector).not.toBeNull();
      expect(
        animations.find((a) => a.el === inspector && a.name === '--ura-right-pane-reveal')?.frames,
      ).toEqual(['700px', '0px']);

      await finishAllAnimations();
      await flushMicrotasks();
      flushSolid();
      expect(host.style.flexGrow).toBe('0');
      expect(host.style.flexBasis).toBe('0px');
      unmount();
    }
  });

  test('closing split while un-expand push is running cancels pinRemainder so exit slide runs unimpeded', async () => {
    installFakeWaapi();
    document.documentElement.removeAttribute('data-instant-motion');
    document.documentElement.setAttribute('data-reduced-motion', 'false');
    await new Promise((resolveWait) => setTimeout(resolveWait, 40));
    await nextFrame();
    await nextFrame();

    const rect = (width: number): DOMRect =>
      ({
        x: 0,
        y: 0,
        width,
        height: 600,
        top: 0,
        left: 0,
        right: width,
        bottom: 600,
        toJSON: () => ({}),
      }) as DOMRect;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.hasAttribute('data-right-split-host')) {
        const pinned = /^0 0 (\d+(?:\.\d+)?)px$/.exec(this.style.flex);
        return rect(pinned ? Number(pinned[1]) : 700);
      }
      if (this.hasAttribute('data-shell-drawer-slot')) return rect(0);
      if (this.hasAttribute('data-workspace-canvas')) return rect(600);
      return rect(1000);
    };

    const registry = createRightPaneRegistry([
      {
        kind: 'browser',
        label: 'Browser',
        allowMultiple: true,
        component: () => <div>Browser</div>,
      },
    ]);
    const onePane = [
      { id: 'primary', activeTabId: 'tp', tabs: [{ id: 'tp', kind: 'browser' as const }] },
    ];
    const [focused, setFocused] = createSolidSignal(true);
    const [panes, setPanes] = createSolidSignal<readonly (typeof onePane)[number][]>(onePane);

    const { container } = render(() => (
      <WorkspaceShell
        rail={<div />}
        splitFocused={focused()}
        splitOpen={panes().length > 0}
        drawer={<div>Drawer</div>}
        main={<div>Main</div>}
        rightSplit={
          <RightSplitHost
            panes={panes()}
            registry={registry}
            expanded={focused()}
            onSelectTab={() => {}}
            onCloseTab={() => {}}
            onSpawnTab={() => {}}
          />
        }
      />
    ));
    flushSolid();
    await finishAllAnimations();
    await flushMicrotasks();
    flushSolid();

    const host = container.querySelector<HTMLElement>('[data-right-split-host="true"]');
    expect(host).not.toBeNull();
    if (!host) return;

    // Start un-expand push (split stays open).
    setFocused(false);
    flushSolid();
    await flushMicrotasks();
    await flushMicrotasks();
    flushSolid();
    expect(host.style.maxWidth).toContain('calc(100%');

    animations = [];
    // Close split mid-unexpand while `focused()` stays false -> false.
    setPanes([]);
    flushSolid();
    await flushMicrotasks();
    flushSolid();

    expect(host.style.maxWidth).toBe('');
    expect(host.style.minWidth).not.toContain('calc(100%');
    expect(animations.some((a) => a.el === host && a.name === 'flexBasis')).toBe(true);
  });

  test('reopening RightSplitHost mid-close when liveSize > target does not clamp start width down', async () => {
    installFakeWaapi();
    document.documentElement.removeAttribute('data-instant-motion');
    document.documentElement.setAttribute('data-reduced-motion', 'false');
    await new Promise((resolveWait) => setTimeout(resolveWait, 40));
    await nextFrame();
    await nextFrame();

    let currentLiveWidth = 800;
    const rect = (width: number): DOMRect =>
      ({
        x: 0,
        y: 0,
        width,
        height: 600,
        top: 0,
        left: 0,
        right: width,
        bottom: 600,
        toJSON: () => ({}),
      }) as DOMRect;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.hasAttribute('data-right-split-host')) {
        return rect(this.hasAttribute('data-motion-clip') ? currentLiveWidth : 500);
      }
      return rect(500);
    };

    const registry = createRightPaneRegistry([
      {
        kind: 'browser',
        label: 'Browser',
        allowMultiple: true,
        component: () => <div>Browser</div>,
      },
    ]);
    const onePane = [
      { id: 'pane-a', activeTabId: 'ta', tabs: [{ id: 'ta', kind: 'browser' as const }] },
    ];
    const [panes, setPanes] = createSolidSignal<readonly (typeof onePane)[number][]>(onePane);

    const { container } = render(() => (
      <div style={{ display: 'flex', 'flex-direction': 'row' }}>
        <div data-canvas="true" style={{ 'flex-grow': '1' }} />
        <RightSplitHost
          panes={panes()}
          registry={registry}
          onSelectTab={() => {}}
          onCloseTab={() => {}}
          onSpawnTab={() => {}}
        />
      </div>
    ));
    flushSolid();
    await finishAllAnimations();
    await flushMicrotasks();
    flushSolid();

    // Start exit at 800px.
    setPanes([]);
    flushSolid();
    await flushMicrotasks();
    flushSolid();

    animations = [];
    // Reopen mid-close while still wider (800px) than resting un-expanded target (500px).
    currentLiveWidth = 800;
    setPanes(onePane);
    flushSolid();
    await flushMicrotasks();
    flushSolid();

    const host = container.querySelector<HTMLElement>('[data-right-split-host="true"]');
    const enterAnim = animations.find((a) => a.el === host && a.name === 'flexBasis');
    expect(enterAnim?.frames).toEqual(['800px', '500px']);
  });

  test('closing RightSplitHost cancels any competing flexGrow WAAPI animation on the host', async () => {
    installFakeWaapi();
    document.documentElement.removeAttribute('data-instant-motion');
    document.documentElement.setAttribute('data-reduced-motion', 'false');
    await new Promise((resolveWait) => setTimeout(resolveWait, 40));
    await nextFrame();
    await nextFrame();

    const rect = (width: number): DOMRect =>
      ({
        x: 0,
        y: 0,
        width,
        height: 600,
        top: 0,
        left: 0,
        right: width,
        bottom: 600,
        toJSON: () => ({}),
      }) as DOMRect;
    HTMLElement.prototype.getBoundingClientRect = () => rect(500);

    const registry = createRightPaneRegistry([
      {
        kind: 'browser',
        label: 'Browser',
        allowMultiple: true,
        component: () => <div>Browser</div>,
      },
    ]);
    const onePane = [
      { id: 'pane-a', activeTabId: 'ta', tabs: [{ id: 'ta', kind: 'browser' as const }] },
    ];
    const [panes, setPanes] = createSolidSignal<readonly (typeof onePane)[number][]>(onePane);

    const { container } = render(() => (
      <div style={{ display: 'flex', 'flex-direction': 'row' }}>
        <div data-canvas="true" style={{ 'flex-grow': '1' }} />
        <RightSplitHost
          panes={panes()}
          registry={registry}
          containerFlexGrow={0.45}
          onSelectTab={() => {}}
          onCloseTab={() => {}}
          onSpawnTab={() => {}}
        />
      </div>
    ));
    flushSolid();
    await finishAllAnimations();
    await flushMicrotasks();
    flushSolid();

    const host = container.querySelector<HTMLElement>('[data-right-split-host="true"]');
    expect(host).not.toBeNull();
    if (!host) return;

    // Start a competing `flexGrow` spring as a share update would.
    const competing = motionAnimate(
      host,
      { flexGrow: [0.45, 0.667] },
      {
        spring: 'pane',
        layout: true,
        settle: (node) => {
          node.style.flexGrow = '0.667';
        },
      },
    );

    setPanes([]);
    flushSolid();
    await flushMicrotasks();
    flushSolid();

    expect(competing.completed()).toBe(false);
    expect(host.style.flexGrow).toBe('0');
    await finishAllAnimations();
    await flushMicrotasks();
    flushSolid();
    expect(host.style.flexGrow).toBe('0');
  });

  test('expanding RightSplitHost mid-enter interrupts the enter slide cleanly', async () => {
    installFakeWaapi();
    document.documentElement.removeAttribute('data-instant-motion');
    document.documentElement.setAttribute('data-reduced-motion', 'false');
    await new Promise((resolveWait) => setTimeout(resolveWait, 40));
    await nextFrame();
    await nextFrame();

    const rect = (width: number): DOMRect =>
      ({
        x: 0,
        y: 0,
        width,
        height: 600,
        top: 0,
        left: 0,
        right: width,
        bottom: 600,
        toJSON: () => ({}),
      }) as DOMRect;
    HTMLElement.prototype.getBoundingClientRect = () => rect(420);

    const registry = createRightPaneRegistry([
      {
        kind: 'browser',
        label: 'Browser',
        allowMultiple: true,
        component: () => <div>Browser</div>,
      },
    ]);
    const onePane = [
      { id: 'pane-a', activeTabId: 'ta', tabs: [{ id: 'ta', kind: 'browser' as const }] },
    ];
    const [panes, setPanes] = createSolidSignal<readonly (typeof onePane)[number][]>([]);
    const [expanded, setExpanded] = createSolidSignal(false);
    const [revealActive, setRevealActive] = createSolidSignal(false);

    const { container } = render(() => (
      <div style={{ display: 'flex', 'flex-direction': 'row' }}>
        <div data-canvas="true" style={{ 'flex-grow': '1' }} />
        <RightSplitHost
          panes={panes()}
          registry={registry}
          expanded={expanded()}
          containerFlexGrow={0.45}
          onRevealActiveChange={setRevealActive}
          onSelectTab={() => {}}
          onCloseTab={() => {}}
          onSpawnTab={() => {}}
        />
      </div>
    ));
    flushSolid();
    await finishAllAnimations();
    await flushMicrotasks();
    flushSolid();

    setPanes(onePane);
    flushSolid();
    await flushMicrotasks();
    flushSolid();
    const host = container.querySelector<HTMLElement>('[data-right-split-host="true"]');
    expect(host).not.toBeNull();
    expect(revealActive()).toBe(true);
    expect(host?.hasAttribute(LAYOUT_ENTERING_ATTR)).toBe(true);

    // Expand mid-enter: `interruptEnter` cancels `runEnter`, clears `enterAnimating`, and restores expanded flex-grow.
    setExpanded(true);
    flushSolid();
    await flushMicrotasks();
    flushSolid();

    expect(host?.hasAttribute(LAYOUT_ENTERING_ATTR)).toBe(false);
    expect(host?.style.flexGrow).toBe('1');
    expect(revealActive()).toBe(false);
  });

  test('natural RightSplitHost enter settle unmounts .ura-inspector-reveal before clearing reveal var', async () => {
    installFakeWaapi();
    document.documentElement.removeAttribute('data-instant-motion');
    document.documentElement.setAttribute('data-reduced-motion', 'false');
    await new Promise((resolveWait) => setTimeout(resolveWait, 40));
    await nextFrame();
    await nextFrame();

    const rect = (width: number): DOMRect =>
      ({
        x: 0,
        y: 0,
        width,
        height: 600,
        top: 0,
        left: 0,
        right: width,
        bottom: 600,
        toJSON: () => ({}),
      }) as DOMRect;
    HTMLElement.prototype.getBoundingClientRect = () => rect(420);

    const registry = createRightPaneRegistry([
      {
        kind: 'browser',
        label: 'Browser',
        allowMultiple: true,
        component: () => <div>Browser</div>,
      },
    ]);
    const onePane = [
      { id: 'pane-a', activeTabId: 'ta', tabs: [{ id: 'ta', kind: 'browser' as const }] },
    ];
    const [panes, setPanes] = createSolidSignal<readonly (typeof onePane)[number][]>([]);
    const [revealActive, setRevealActive] = createSolidSignal(false);
    let revealVarAtUnmount: string | undefined;
    let inspectorEl: HTMLElement | null = null;

    const { container } = render(() => (
      <div style={{ display: 'flex', 'flex-direction': 'row' }}>
        <div data-canvas="true" style={{ 'flex-grow': '1' }}>
          <Show when={panes().length === 0 || revealActive()}>
            <div class="ura-inspector-reveal" />
          </Show>
        </div>
        <RightSplitHost
          panes={panes()}
          registry={registry}
          onRevealActiveChange={(active) => {
            setRevealActive(active);
            if (!active && inspectorEl) {
              revealVarAtUnmount = inspectorEl.style.getPropertyValue('--ura-right-pane-reveal');
            }
          }}
          onSelectTab={() => {}}
          onCloseTab={() => {}}
          onSpawnTab={() => {}}
        />
      </div>
    ));
    flushSolid();
    await finishAllAnimations();
    await flushMicrotasks();
    flushSolid();

    setPanes(onePane);
    flushSolid();
    await flushMicrotasks();
    flushSolid();
    inspectorEl = container.querySelector<HTMLElement>('.ura-inspector-reveal');
    expect(inspectorEl).not.toBeNull();

    await finishAllAnimations();
    await flushMicrotasks();
    flushSolid();

    expect(revealVarAtUnmount).toBe('420px');
    expect(container.querySelector('.ura-inspector-reveal')).toBeNull();
  });

  test('sizePresence double-toggle at liveSize 0 parks immediately without flashing to lastKnownTarget', async () => {
    installFakeWaapi();
    document.documentElement.removeAttribute('data-instant-motion');
    document.documentElement.setAttribute('data-reduced-motion', 'false');
    await new Promise((resolveWait) => setTimeout(resolveWait, 40));
    await nextFrame();
    await nextFrame();

    const rect = (width: number): DOMRect =>
      ({
        x: 0,
        y: 0,
        width,
        height: 600,
        top: 0,
        left: 0,
        right: width,
        bottom: 600,
        toJSON: () => ({}),
      }) as DOMRect;
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.hasAttribute('data-layout-left-pane')) {
        return rect(this.style.width === '0px' ? 0 : 264);
      }
      return rect(264);
    };

    const drawerRegistry = createDrawerRegistry([
      {
        id: 'threads',
        label: 'Sessions',
        icon: () => <span>S</span>,
        order: 1,
        component: () => <div>Threads</div>,
      },
    ]);
    const [open, setOpen] = createSolidSignal(false);

    const { container } = render(() => (
      <div data-workspace-canvas="true" style={{ display: 'flex' }}>
        <SecondaryDrawerHost
          open={open()}
          activeDrawerId="threads"
          registry={drawerRegistry}
          onClose={() => {}}
        />
      </div>
    ));
    flushSolid();
    await finishAllAnimations();
    await flushMicrotasks();
    flushSolid();

    // Open: starts pinned at `width: 0px`.
    setOpen(true);
    flushSolid();
    await flushMicrotasks();
    flushSolid();
    const drawer = container.querySelector<HTMLElement>('[data-layout-left-pane="true"]');
    const canvas = container.querySelector<HTMLElement>('[data-workspace-canvas="true"]');
    expect(drawer).not.toBeNull();
    expect(drawer?.style.width).toBe('0px');

    animations = [];
    // Close immediately on frame 0 while liveSize === 0: must park immediately without animating from 264px.
    setOpen(false);
    flushSolid();
    await flushMicrotasks();
    flushSolid();

    expect(animations.filter((a) => a.el === drawer && a.name === 'width')).toEqual([]);
    expect(drawer?.style.visibility).toBe('hidden');
    expect(canvas?.style.getPropertyValue('--ura-sidebar-reveal')).toBe('0px');
  });

  test('a mounted sizePresence slides both ways, and skip shows and removes it at once', async () => {
    installFakeWaapi();
    document.documentElement.removeAttribute('data-instant-motion');
    document.documentElement.setAttribute('data-reduced-motion', 'false');
    await nextFrame();
    await nextFrame();
    HTMLElement.prototype.getBoundingClientRect = () =>
      ({ width: 320, height: 600, top: 0, left: 0, right: 320, bottom: 600 }) as DOMRect;
    let skip = false;
    const [open, setOpen] = createSolidSignal(false);
    const Panel = () => {
      const presence = sizePresence({ axis: 'width', edge: 'end', skip: () => skip });
      return (
        <Show when={open()}>
          <div ref={presence} data-testid="panel" />
        </Show>
      );
    };
    render(() => (
      <div>
        <Panel />
      </div>
    ));
    const toggle = async (next: boolean) => {
      animations = [];
      setOpen(next);
      flushSolid();
      await flushMicrotasks();
      const widths = animations.filter((a) => a.name === 'width').map((a) => a.frames);
      await finishAllAnimations();
      await flushMicrotasks();
      return widths;
    };
    expect(await toggle(true)).toEqual([['0px', '320px']]);
    expect(await toggle(false)).toEqual([['320px', '0px']]);
    skip = true;
    expect(await toggle(true)).toEqual([]);
    expect(await toggle(false)).toEqual([]);
  });

  test('a right pane covers the Session Overview, which slides only for its own toggle', async () => {
    installFakeWaapi();
    document.documentElement.removeAttribute('data-instant-motion');
    document.documentElement.setAttribute('data-reduced-motion', 'false');
    await nextFrame();
    await nextFrame();
    HTMLElement.prototype.getBoundingClientRect = () =>
      ({ width: 320, height: 600, top: 0, left: 0, right: 320, bottom: 600 }) as DOMRect;
    const matchMedia = window.matchMedia;
    let setNarrow = (_narrow: boolean): void => {};
    window.matchMedia = ((query: string) =>
      query === INSPECTOR_NARROW_QUERY
        ? {
            matches: false,
            addEventListener: (_type: string, fn: (event: MediaQueryListEvent) => void) => {
              setNarrow = (matches) => fn({ matches } as MediaQueryListEvent);
            },
            removeEventListener: () => {},
          }
        : matchMedia.call(window, query)) as typeof window.matchMedia;
    const [open, setOpen] = createSolidSignal(true);
    const [pane, setPane] = createSolidSignal({ open: false, moving: false });
    const { container } = render(() => (
      <Inspector
        session={createChatSession(createNoopChatIpc())}
        open={open()}
        rightPane={pane()}
      />
    ));
    await flushMicrotasks();
    const slides = async (change: () => void) => {
      animations = [];
      change();
      flushSolid();
      await flushMicrotasks();
      return animations.filter((a) => a.name === 'width').map((a) => a.frames);
    };
    const panels = () => container.querySelectorAll('.ura-inspector-reveal').length;
    // The pane counts as open before its slide is reported, and uncovers the panel the same way back.
    for (const [isOpen, moving, shown] of [
      [true, false, 0],
      [true, true, 1],
      [true, false, 0],
      [false, true, 1],
      [false, false, 1],
      // Closing the last tab can take the pane away at once.
      [true, false, 0],
      [false, false, 1],
    ] as const) {
      expect(await slides(() => setPane({ open: isOpen, moving }))).toEqual([]);
      expect(panels()).toBe(shown);
    }
    // A window that gets narrow takes it away at once, and a wide one brings it back the same way.
    expect(await slides(() => setNarrow(true))).toEqual([]);
    expect(panels()).toBe(0);
    expect(await slides(() => setNarrow(false))).toEqual([]);
    expect(panels()).toBe(1);
    expect(await slides(() => setOpen(false))).toEqual([['320px', '0px']]);
    window.matchMedia = matchMedia;
  });

  test('SecondaryDrawerHost, BottomDrawerHost, and PaneAside anchor to explicit edges even with 0x0 rects', async () => {
    installFakeWaapi();
    document.documentElement.removeAttribute('data-instant-motion');
    document.documentElement.setAttribute('data-reduced-motion', 'false');
    await new Promise((resolveWait) => setTimeout(resolveWait, 40));
    await nextFrame();
    await nextFrame();

    const rect = (width: number, height: number): DOMRect =>
      ({
        x: 0,
        y: 0,
        width,
        height,
        top: 0,
        left: 0,
        right: width,
        bottom: height,
        toJSON: () => ({}),
      }) as DOMRect;
    // Parent rect is 0x0, child rect is non-zero -> naive edgeAnchor would mis-detect edge.
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      if (this.hasAttribute('data-layout-left-pane')) return rect(264, 600);
      if (this.hasAttribute('data-bottom-drawer-frame')) return rect(800, 220);
      if (this.hasAttribute('data-pane-aside')) return rect(160, 600);
      return rect(0, 0);
    };

    const drawerRegistry = createDrawerRegistry([
      {
        id: 'threads',
        label: 'Sessions',
        icon: () => <span>S</span>,
        order: 1,
        component: () => <div>Threads</div>,
      },
    ]);
    const bottomRegistry = createBottomPaneRegistry([
      {
        kind: 'terminal',
        label: 'Terminal',
        allowMultiple: true,
        component: () => <div>Term</div>,
      },
    ]);
    const [drawerOpen, setDrawerOpen] = createSolidSignal(false);
    const [bottomOpen, setBottomOpen] = createSolidSignal(false);
    const [asideOpen, setAsideOpen] = createSolidSignal(false);

    const { container } = render(() => (
      <div data-workspace-canvas="true" style={{ display: 'flex', 'flex-direction': 'column' }}>
        <SecondaryDrawerHost
          open={drawerOpen()}
          activeDrawerId="threads"
          registry={drawerRegistry}
          onClose={() => {}}
        />
        <BottomDrawerHost
          open={bottomOpen()}
          tabs={[{ id: 't1', kind: 'terminal' }]}
          activeTabId="t1"
          registry={bottomRegistry}
          onSelectTab={() => {}}
          onCloseTab={() => {}}
          onSpawnTab={() => {}}
        />
        <PaneAside asideVisible={asideOpen()} aside={<div>Aside</div>}>
          <div>Body</div>
        </PaneAside>
      </div>
    ));
    flushSolid();
    await finishAllAnimations();
    await flushMicrotasks();
    flushSolid();

    const origGetComputedStyle = globalThis.getComputedStyle;
    globalThis.getComputedStyle = ((el: Element, pseudo?: string | null) => {
      const style = origGetComputedStyle(el, pseudo);
      if (
        el instanceof HTMLElement &&
        (el.hasAttribute('data-layout-left-pane') ||
          el.hasAttribute('data-bottom-drawer-frame') ||
          el.hasAttribute('data-pane-aside'))
      ) {
        const isColumn = el.hasAttribute('data-bottom-drawer-frame');
        return new Proxy(style, {
          get(target, prop) {
            if (prop === 'display') return 'flex';
            if (prop === 'flexDirection') return isColumn ? 'column' : 'row';
            const value = Reflect.get(target, prop);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
      }
      return style;
    }) as typeof getComputedStyle;

    try {
      setDrawerOpen(true);
      setBottomOpen(true);
      setAsideOpen(true);
      flushSolid();
      await flushMicrotasks();
      flushSolid();

      const drawer = container.querySelector<HTMLElement>('[data-layout-left-pane="true"]');
      const bottom = container.querySelector<HTMLElement>('[data-bottom-drawer-frame="true"]');
      const aside = container.querySelector<HTMLElement>('[data-pane-aside="true"]');
      // SecondaryDrawerHost (`edge: 'start'`) -> anchor 'end' -> `justify-content: flex-end`.
      expect(drawer?.style.justifyContent).toBe('flex-end');
      // BottomDrawerHost (`edge: 'end'`) -> anchor 'start' -> not `justify-content: flex-end`.
      expect(bottom?.style.justifyContent).not.toBe('flex-end');
      // PaneAside (`edge: 'end'`) -> anchor 'start' -> not `justify-content: flex-end`.
      expect(aside?.style.justifyContent).not.toBe('flex-end');
    } finally {
      globalThis.getComputedStyle = origGetComputedStyle;
    }
  });

  test('AppShell minimize -> restore preserves expanded split state and replays zero animations', async () => {
    installFakeWaapi();
    document.documentElement.removeAttribute('data-instant-motion');
    document.documentElement.setAttribute('data-reduced-motion', 'false');
    await new Promise((resolveWait) => setTimeout(resolveWait, 40));
    await nextFrame();
    await nextFrame();

    const innerWidthDesc = Object.getOwnPropertyDescriptor(window, 'innerWidth');
    const innerHeightDesc = Object.getOwnPropertyDescriptor(window, 'innerHeight');
    const visibilityDesc = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    const tauriDesc = Object.getOwnPropertyDescriptor(window, '__TAURI_INTERNALS__');

    let currentWidth = 1440;
    let currentHeight = 900;
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      get: () => currentWidth,
    });
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      get: () => currentHeight,
    });
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible' as DocumentVisibilityState,
    });
    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      configurable: true,
      value: {},
    });

    try {
      const appearance = { settings: DEFAULT_APPEARANCE_SETTINGS, themes: [] };
      const storage = createMemoryLayoutStorage({
        version: 1,
        leftPanel: 'threads',
        leftOpen: false,
        splitTab: 'git',
        splitOpen: true,
        splitRatio: 0.4,
      });
      const { container } = render(() => (
        <AppShell
          ipc={{
            attach: async () => ({
              pid: 1,
              engineVersion: '0.1.0',
              reattached: false,
              pipeName: 'test',
            }),
            getAppearance: async () => appearance,
            updateSettings: async (settings) => ({ ...appearance, settings }),
            scanThemes: async () => [],
            importTheme: async () => {
              throw new Error('unused');
            },
          }}
          layoutStorage={storage}
          restoreSidePaneOnLaunch
          mediaPort={{
            matchMedia: (media) => ({
              media,
              matches: false,
              addEventListener: () => {},
              removeEventListener: () => {},
            }),
          }}
          pickFile={async () => null}
          themeRoot={document.createElement('div')}
          locale="en"
        />
      ));
      flushSolid();
      await finishAllAnimations();
      await flushMicrotasks();
      flushSolid();

      const expandBtn = container.querySelector<HTMLButtonElement>(
        '[data-shortcut="Ctrl+Shift+F"]',
      );
      expect(expandBtn).not.toBeNull();
      expandBtn?.click();
      flushSolid();
      await finishAllAnimations();
      await flushMicrotasks();
      await nextFrame();
      flushSolid();

      const group = container.querySelector<HTMLElement>('[data-right-pane-group="true"]');
      const main = container.querySelector<HTMLElement>('main[data-main-compact="true"]');
      expect(group).not.toBeNull();
      expect(expandBtn?.getAttribute('aria-pressed')).toBe('true');
      expect(main).not.toBeNull();

      const baseMotionCount = layoutMotionCount();
      animations = [];

      // Case A: Tauri desktop Win32 iconic minimize rect (160x28) while visibilityState stays 'visible'.
      currentWidth = 160;
      currentHeight = 28;
      window.dispatchEvent(new Event('resize'));
      flushSolid();

      expect(isViewportFrozen()).toBe(true);
      expect(document.documentElement.getAttribute('data-viewport-frozen')).toBe('true');
      expect(layoutMotionCount()).toBeGreaterThan(baseMotionCount);
      expect(group?.classList.contains('absolute')).toBe(false);
      expect(expandBtn?.getAttribute('aria-pressed')).toBe('true');

      // Case B: Authoritative host minimize event + restore back to 1440x900.
      setHostWindowMinimized(true);
      currentWidth = 1440;
      currentHeight = 900;
      window.dispatchEvent(new Event('resize'));
      flushSolid();
      // Still frozen while host minimized flag is true.
      expect(isViewportFrozen()).toBe(true);

      setHostWindowMinimized(false);
      flushSolid();
      await flushMicrotasks();
      flushSolid();

      expect(isViewportFrozen()).toBe(false);
      expect(document.documentElement.getAttribute('data-viewport-frozen')).toBeNull();
      expect(layoutMotionCount()).toBe(baseMotionCount);
      expect(group?.classList.contains('absolute')).toBe(false);
      expect(container.querySelector('main[data-main-compact="true"]')).not.toBeNull();
      expect(expandBtn?.getAttribute('aria-pressed')).toBe('true');
      expect(animations.filter((a) => a.name === 'flexBasis' || a.name === 'flexGrow')).toEqual([]);
    } finally {
      if (innerWidthDesc) Object.defineProperty(window, 'innerWidth', innerWidthDesc);
      if (innerHeightDesc) Object.defineProperty(window, 'innerHeight', innerHeightDesc);
      if (visibilityDesc) Object.defineProperty(document, 'visibilityState', visibilityDesc);
      if (tauriDesc) Object.defineProperty(window, '__TAURI_INTERNALS__', tauriDesc);
      else delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    }
  });

  test('background motionAnimate settles immediately while viewport is frozen and resumes on restore', async () => {
    installFakeWaapi();
    document.documentElement.removeAttribute('data-instant-motion');
    document.documentElement.setAttribute('data-reduced-motion', 'false');
    await new Promise((resolveWait) => setTimeout(resolveWait, 40));
    await nextFrame();
    await nextFrame();

    const el = document.createElement('div');
    document.body.appendChild(el);
    try {
      setHostWindowMinimized(true);
      animations = [];
      const frozenHandle = motionAnimate(
        el,
        { opacity: [0, 1] },
        { spring: 'soft', settle: 'keep' },
      );
      expect(animations.length).toBe(0);
      expect(frozenHandle.completed()).toBe(true);
      expect(el.style.opacity).toBe('1');

      setHostWindowMinimized(false);
      animations = [];
      motionAnimate(el, { opacity: [0, 1] }, { spring: 'soft', settle: 'keep' });
      expect(animations.length).toBe(1);
      await finishAllAnimations();
    } finally {
      el.remove();
    }
  });

  test('useInspectorNarrow ignores Tauri desktop iconic 160x28 matchMedia change and re-syncs on restore', () => {
    const originalMatchMedia = window.matchMedia;
    const innerWidthDesc = Object.getOwnPropertyDescriptor(window, 'innerWidth');
    const innerHeightDesc = Object.getOwnPropertyDescriptor(window, 'innerHeight');
    const visibilityDesc = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    const tauriDesc = Object.getOwnPropertyDescriptor(window, '__TAURI_INTERNALS__');

    let currentWidth = 1440;
    let currentHeight = 900;
    let currentMatches = false;
    const listeners = new Set<(event: MediaQueryListEvent) => void>();

    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      get: () => currentWidth,
    });
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      get: () => currentHeight,
    });
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible' as DocumentVisibilityState,
    });
    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      configurable: true,
      value: {},
    });
    window.matchMedia = ((query: string) =>
      ({
        media: query,
        get matches() {
          return currentMatches;
        },
        addEventListener: (_type: string, fn: (event: MediaQueryListEvent) => void) => {
          listeners.add(fn);
        },
        removeEventListener: (_type: string, fn: (event: MediaQueryListEvent) => void) => {
          listeners.delete(fn);
        },
      }) as unknown as MediaQueryList) as typeof window.matchMedia;

    const emitChange = (nextMatches: boolean): void => {
      currentMatches = nextMatches;
      for (const listener of listeners) {
        listener({ matches: nextMatches } as MediaQueryListEvent);
      }
      flushSolid();
    };

    try {
      const Probe = () => {
        const narrow = useInspectorNarrow();
        return <div data-inspector-narrow={narrow() ? 'true' : 'false'} />;
      };
      const { container } = render(() => <Probe />);
      flushSolid();
      const probe = container.querySelector('[data-inspector-narrow]');
      expect(probe?.getAttribute('data-inspector-narrow')).toBe('false');

      // Iconic minimize rect with visibilityState still 'visible': must NOT flip narrow.
      currentWidth = 160;
      currentHeight = 28;
      window.dispatchEvent(new Event('resize'));
      emitChange(true);
      expect(isViewportFrozen()).toBe(true);
      expect(probe?.getAttribute('data-inspector-narrow')).toBe('false');

      // Restoring to a genuinely narrow desktop window (900x600) re-syncs once.
      currentWidth = 900;
      currentHeight = 600;
      currentMatches = true;
      window.dispatchEvent(new Event('resize'));
      flushSolid();
      expect(isViewportFrozen()).toBe(false);
      expect(probe?.getAttribute('data-inspector-narrow')).toBe('true');
    } finally {
      window.matchMedia = originalMatchMedia;
      if (innerWidthDesc) Object.defineProperty(window, 'innerWidth', innerWidthDesc);
      if (innerHeightDesc) Object.defineProperty(window, 'innerHeight', innerHeightDesc);
      if (visibilityDesc) Object.defineProperty(document, 'visibilityState', visibilityDesc);
      if (tauriDesc) Object.defineProperty(window, '__TAURI_INTERNALS__', tauriDesc);
      else delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    }
  });

  test('flexPresence ResizeObserver ignores minimized/iconic widths so lastOpenSize stays intact', async () => {
    installFakeWaapi();
    installFakeResizeObserver();
    document.documentElement.removeAttribute('data-instant-motion');
    document.documentElement.setAttribute('data-reduced-motion', 'false');
    await new Promise((resolveWait) => setTimeout(resolveWait, 40));
    await nextFrame();
    await nextFrame();

    let reportedWidth = 620;
    const rect = (width: number): DOMRect =>
      ({
        x: 0,
        y: 0,
        width,
        height: 600,
        top: 0,
        left: 0,
        right: width,
        bottom: 600,
        toJSON: () => ({}),
      }) as DOMRect;
    HTMLElement.prototype.getBoundingClientRect = () => rect(reportedWidth);

    const registry = createRightPaneRegistry([
      {
        kind: 'browser',
        label: 'Browser',
        allowMultiple: true,
        component: () => <div>Browser</div>,
      },
    ]);
    const onePane = [
      { id: 'pane-a', activeTabId: 'ta', tabs: [{ id: 'ta', kind: 'browser' as const }] },
    ];
    const [panes, setPanes] = createSolidSignal<readonly (typeof onePane)[number][]>(onePane);

    const { container } = render(() => (
      <div style={{ display: 'flex', 'flex-direction': 'row' }}>
        <div data-canvas="true" style={{ 'flex-grow': '1' }} />
        <RightSplitHost
          panes={panes()}
          registry={registry}
          containerFlexGrow={0.5}
          onSelectTab={() => {}}
          onCloseTab={() => {}}
          onSpawnTab={() => {}}
        />
      </div>
    ));
    flushSolid();
    await finishAllAnimations();
    await flushMicrotasks();
    flushSolid();

    const host = container.querySelector<HTMLElement>('[data-right-split-host="true"]');
    expect(host).not.toBeNull();
    if (!host) return;
    const ro = observerFor(host);

    // Record true open width (620px), then minimize and fire a crushed ResizeObserver width (120px).
    ro.trigger();
    setHostWindowMinimized(true);
    reportedWidth = 120;
    ro.trigger();

    // Restore back to normal (window is back at 620px when restore fires) and close:
    // exit MUST still start from 620px, not the minimized 120px width.
    reportedWidth = 620;
    setHostWindowMinimized(false);
    animations = [];
    setPanes([]);
    flushSolid();
    await flushMicrotasks();
    flushSolid();

    const exitAnim = animations.find((a) => a.el === host && a.name === 'flexBasis');
    expect(exitAnim?.frames).toEqual(['620px', '0px']);
  });

  test('isViewportFrozen is a pure read and only resize/visibility/host events notify listeners', () => {
    const innerWidthDesc = Object.getOwnPropertyDescriptor(window, 'innerWidth');
    const innerHeightDesc = Object.getOwnPropertyDescriptor(window, 'innerHeight');
    const visibilityDesc = Object.getOwnPropertyDescriptor(document, 'visibilityState');

    let currentWidth = 1440;
    const currentHeight = 900;
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      get: () => currentWidth,
    });
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      get: () => currentHeight,
    });
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible' as DocumentVisibilityState,
    });

    const freezeEvents: boolean[] = [];
    let restoreCalls = 0;
    const offFreeze = subscribeViewportFreeze((next) => freezeEvents.push(next));
    const offRestore = subscribeViewportRestore(() => {
      restoreCalls += 1;
    });

    try {
      // Collapsed width without dispatching resize: pure read returns true without notifying or mutating attr.
      currentWidth = 0;
      expect(isViewportFrozen()).toBe(true);
      expect(freezeEvents).toEqual([]);
      expect(restoreCalls).toBe(0);
      expect(document.documentElement.getAttribute('data-viewport-frozen')).toBeNull();

      // Explicit resize transition commits frozen state and notifies once.
      window.dispatchEvent(new Event('resize'));
      expect(freezeEvents).toEqual([true]);
      expect(document.documentElement.getAttribute('data-viewport-frozen')).toBe('true');

      // Restoring width without resize still does not notify until resize fires.
      currentWidth = 1440;
      expect(isViewportFrozen()).toBe(false);
      expect(restoreCalls).toBe(0);

      window.dispatchEvent(new Event('resize'));
      expect(freezeEvents).toEqual([true, false]);
      expect(restoreCalls).toBe(1);
      expect(document.documentElement.getAttribute('data-viewport-frozen')).toBeNull();
    } finally {
      offFreeze();
      offRestore();
      if (innerWidthDesc) Object.defineProperty(window, 'innerWidth', innerWidthDesc);
      if (innerHeightDesc) Object.defineProperty(window, 'innerHeight', innerHeightDesc);
      if (visibilityDesc) Object.defineProperty(document, 'visibilityState', visibilityDesc);
    }
  });

  test('recoverIfNotMinimized does not unfreeze on Tauri IPC error', async () => {
    const innerWidthDesc = Object.getOwnPropertyDescriptor(window, 'innerWidth');
    const innerHeightDesc = Object.getOwnPropertyDescriptor(window, 'innerHeight');
    const visibilityDesc = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    const tauriDesc = Object.getOwnPropertyDescriptor(window, '__TAURI_INTERNALS__');

    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      get: () => 1440,
    });
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      get: () => 900,
    });
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible' as DocumentVisibilityState,
    });
    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      configurable: true,
      value: {},
    });

    try {
      setHostWindowMinimized(true);
      expect(isViewportFrozen()).toBe(true);

      // Focus triggers `recoverIfNotMinimized`; `@tauri-apps/api/window` rejects without a real host.
      window.dispatchEvent(new Event('focus'));
      await flushMicrotasks();
      await new Promise((resolveWait) => setTimeout(resolveWait, 20));
      await flushMicrotasks();

      // Must remain frozen instead of falsely unfreezing on IPC error.
      expect(isViewportFrozen()).toBe(true);
      expect(document.documentElement.getAttribute('data-viewport-frozen')).toBe('true');
    } finally {
      if (innerWidthDesc) Object.defineProperty(window, 'innerWidth', innerWidthDesc);
      if (innerHeightDesc) Object.defineProperty(window, 'innerHeight', innerHeightDesc);
      if (visibilityDesc) Object.defineProperty(document, 'visibilityState', visibilityDesc);
      if (tauriDesc) Object.defineProperty(window, '__TAURI_INTERNALS__', tauriDesc);
      else delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    }
  });
});
