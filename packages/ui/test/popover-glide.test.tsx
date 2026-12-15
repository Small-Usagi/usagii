import './setup-dom';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { cleanup, render } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
import {
  notifyNativeSurfaceMoved,
  registerSurfaceBounds,
  resetOverlayBoundsRegistry,
} from '../src/primitives/overlay/OverlayBoundsRegistry';
import { PopoverPortal } from '../src/primitives/overlay/PopoverPortal';

interface FakeAnimation {
  readonly el: HTMLElement;
  readonly name: string;
  readonly frames: readonly string[];
  cancelled: boolean;
}

let animations: FakeAnimation[] = [];
let restore: (() => void) | undefined;

function installFakeWaapi(): void {
  animations = [];
  const { EventTarget: eventTarget } = globalThis;
  restore = () => {
    globalThis.EventTarget = eventTarget;
  };
  // Motion detects DOM subjects against the realm that owns their EventTarget.
  globalThis.EventTarget = Object.getPrototypeOf(Node.prototype).constructor;
  Object.defineProperty(HTMLElement.prototype, 'animate', {
    configurable: true,
    writable: true,
    value(this: HTMLElement, keyframes: Record<string, unknown>) {
      const name = Object.keys(keyframes).find((k) => k !== 'offset' && k !== 'easing') ?? '';
      const anim = {
        el: this,
        name,
        frames: (keyframes[name] as unknown[]).map(String),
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
      };
      animations.push(anim);
      return anim;
    },
  });
}

function fakeRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

/** Anchors live under an app root, as in the app, so every anchor shares the `document.body` portal. */
function appRoot(): HTMLElement {
  const existing = document.getElementById('root');
  if (existing) return existing;
  const root = document.createElement('div');
  root.id = 'root';
  document.body.appendChild(root);
  return root;
}

function makeAnchor(top: number): HTMLElement {
  const anchor = document.createElement('button');
  anchor.getBoundingClientRect = () => fakeRect(600, top, 100, 20);
  appRoot().appendChild(anchor);
  return anchor;
}

function renderShared(glide: boolean): {
  panel: HTMLElement;
  setAnchor: (el: HTMLElement) => void;
  setOpen: (open: boolean) => void;
} {
  const first = makeAnchor(300);
  const [anchor, setAnchor] = createSignal<HTMLElement>(first);
  const [open, setOpen] = createSignal(true);
  const [panel, setPanel] = createSignal<HTMLElement>();
  render(() => (
    <PopoverPortal
      open={open()}
      anchorEl={() => anchor()}
      panelEl={panel}
      placement="left"
      glide={glide}
    >
      <div
        ref={(el) => {
          el.getBoundingClientRect = () => fakeRect(0, 0, 200, 80);
          setPanel(el);
        }}
      />
    </PopoverPortal>
  ));
  flush();
  const el = panel();
  if (!el) throw new Error('panel not mounted');
  return { panel: el, setAnchor: (next) => setAnchor(next), setOpen };
}

const glides = (): FakeAnimation[] =>
  animations.filter((a) => a.name === 'translate' && !a.cancelled);

describe('PopoverPortal glide', () => {
  beforeEach(installFakeWaapi);
  afterEach(() => {
    cleanup();
    restore?.();
    restore = undefined;
    Object.defineProperty(HTMLElement.prototype, 'animate', {
      value: undefined,
      writable: true,
      configurable: true,
    });
    document.documentElement.removeAttribute('data-instant-motion');
    document.getElementById('root')?.remove();
    resetOverlayBoundsRegistry();
  });

  test('the first placement does not glide', () => {
    const { panel } = renderShared(true);
    // top = anchor centre (310) - panel height / 2 (40)
    expect(panel.style.top).toBe('270px');
    expect(glides()).toHaveLength(0);
  });

  test('moving to another anchor while open glides from the old spot', () => {
    const { panel, setAnchor } = renderShared(true);
    setAnchor(makeAnchor(360));
    flush();
    // New resting spot is set at once; the glide starts 60px above it and settles at zero.
    expect(panel.style.top).toBe('330px');
    const [glide] = glides();
    expect(glide?.el).toBe(panel);
    expect(glide?.frames).toEqual(['0px -60px', '0px 0px']);
  });

  test('without glide the card jumps to the next anchor', () => {
    const { panel, setAnchor } = renderShared(false);
    setAnchor(makeAnchor(360));
    flush();
    expect(panel.style.top).toBe('330px');
    expect(glides()).toHaveLength(0);
  });

  test('reduced or instant motion snaps instead of gliding', () => {
    document.documentElement.setAttribute('data-instant-motion', 'true');
    const { panel, setAnchor } = renderShared(true);
    setAnchor(makeAnchor(360));
    flush();
    expect(panel.style.top).toBe('330px');
    expect(glides()).toHaveLength(0);
  });

  test('no glide when its path crosses a native view', () => {
    const { panel, setAnchor } = renderShared(true);
    const dispose = registerSurfaceBounds('glide-native', () => fakeRect(0, 0, 1000, 1000));
    try {
      setAnchor(makeAnchor(360));
      flush();
      expect(panel.style.top).toBe('330px');
      expect(glides()).toHaveLength(0);
    } finally {
      dispose();
    }
  });

  test('no glide when only the overshoot past the path would touch a native view', () => {
    const { panel, setAnchor } = renderShared(true);
    const left = Number.parseFloat(panel.style.left);
    // The move goes 270px -> 330px; a view starting 2px past the far end is clear of the plain path.
    const dispose = registerSurfaceBounds('glide-overshoot', () =>
      fakeRect(left - 50, 332, 300, 100),
    );
    try {
      setAnchor(makeAnchor(360));
      flush();
      expect(glides()).toHaveLength(0);
    } finally {
      dispose();
    }
  });

  test('a native view that moves during a glide ends it at once', () => {
    const { panel, setAnchor } = renderShared(true);
    setAnchor(makeAnchor(360));
    flush();
    expect(glides()).toHaveLength(1);
    notifyNativeSurfaceMoved();
    expect(glides()).toHaveLength(0);
    expect(panel.style.getPropertyValue('translate')).toBe('');
    expect(panel.style.top).toBe('330px');
  });
});
