import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, render } from '@solidjs/testing-library';
import { createSignal as createSolidSignal, flush as flushSolid } from 'solid-js';
import { observeTimelineElementRect } from '../src/components/chat/Timeline';
import { FloatingScrollbar } from '../src/components/primitives/FloatingScrollbar';
import { createSyncedSignal } from '../src/lib/sync-signal';
import { MiddleTruncate } from '../src/primitives/controls/MiddleTruncate';
import { SmartScrollArea } from '../src/primitives/controls/SmartScrollArea';
import { trackLayoutMotion } from '../src/primitives/motion';
import { SecondaryDrawerHost } from '../src/primitives/rail/SecondaryDrawerHost';
import { RightSplitHost } from '../src/primitives/split-pane/RightSplitHost';
import { createDrawerRegistry, createRightPaneRegistry } from '../src/registries';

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
  for (const anim of animations.filter((entry) => !entry.cancelled && entry.onfinish)) {
    anim.finishNow();
  }
  await flushMicrotasks();
}

afterEach(() => {
  cleanup();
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
    const css = readFileSync(resolve(import.meta.dir, '../src/styles/index.css'), 'utf8');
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

describe('host cold-mount / keep-alive behavior', () => {
  test('SecondaryDrawerHost defers cold drawer body mount until layout motion settles', async () => {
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
        width: 264,
        height: 640,
        top: 0,
        left: 0,
        right: 264,
        bottom: 640,
        toJSON: () => ({}),
      }) as DOMRect;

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
      <SecondaryDrawerHost
        open={open()}
        activeDrawerId="threads"
        registry={registry}
        onClose={() => {}}
      />
    ));
    flushSolid();
    setOpen(true);
    flushSolid();
    await flushMicrotasks();
    flushSolid();
    expect(mounts).toBe(0);
    expect(view.container.querySelector('[data-drawer-body="threads"]')).toBeNull();

    await finishAllAnimations();
    await nextFrame();
    await flushMicrotasks();
    flushSolid();
    expect(mounts).toBe(1);
    expect(view.container.querySelector('[data-drawer-body="threads"]')).not.toBeNull();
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
});
