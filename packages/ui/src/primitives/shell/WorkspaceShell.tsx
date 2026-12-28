import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, flush, onCleanup, Show, untrack } from 'solid-js';
import { cn } from '../../lib/cn';
import { canAnimate, type MotionHandle, motionAnimate } from '../motion/animate';
import {
  anchorContent,
  LAYOUT_ENTERING_ATTR,
  LAYOUT_GROWER_ATTR,
  leaseStyles,
  pinRemainder,
} from '../motion/presence';

/** Props for {@link WorkspaceShell}. */
export interface WorkspaceShellProps {
  readonly rail: JSX.Element;
  readonly drawer?: JSX.Element;
  /** Current resting pixel width of the left drawer (`0` when closed) for `--ura-sidebar-reveal`. */
  readonly drawerRevealPx?: number;
  readonly topBar?: JSX.Element;
  readonly main: JSX.Element;
  readonly rightSplit?: JSX.Element;
  readonly mainOverlays?: JSX.Element;
  readonly overlays?: JSX.Element;
  readonly canvasClass?: string;
  readonly stageRef?: (el: HTMLDivElement) => void;
  readonly mainClass?: string;
  readonly mainStyle?: JSX.CSSProperties;
  readonly mainDataChatPane?: boolean;
  /**
   * Focus the right split (expanded): the left drawer is pushed out and Main Chat narrows to
   * `--ura-chat-compact-width` but stays visible. Animated as one push from the split.
   */
  readonly splitFocused?: boolean;
  /** Whether a docked right split is currently open; lets split-focus release pins immediately on mid-unexpand close. */
  readonly splitOpen?: boolean;
  /** True while a split divider drag is active; sets `data-resizing="true"` on the stage row to disable layout transitions. */
  readonly resizing?: boolean;
}

/** Registered `<length>` on the canvas: how far a focusing right split has pushed the columns to its left. */
const PUSH_VAR = '--ura-shell-push';

function cssPx(el: HTMLElement, name: string, fallback: number): number {
  const value = Number.parseFloat(getComputedStyle(el).getPropertyValue(name));
  return Number.isFinite(value) ? value : fallback;
}

/**
 * Focusing the right split is a *push* from the split: it grows by `push`; Main Chat first keeps its width and
 * shoves the left drawer out (`drawer = max(0, D - push)`), then narrows to its compact width: the canvas is
 * pinned to `D + W - push` (W = canvas border-box width beside the drawer), ending at C. Paired `pane` springs
 * animate the non-inherited `--ura-shell-push` directly on `drawer`, `canvas` and the sibling `rightSplit`
 * (no inherited var propagation into `<Timeline />`). Main Chat's content reflows like a resize (it stays
 * visible at the end, so pinning it would only defer the jump); the drawer's content rides its right edge out.
 * Un-focusing while the split itself is closing (host `data-pane-count="0"`) skips the push entirely — the
 * host's exit slide owns the width, and only a pre-expansion drawer slides back in on its own.
 */
function createSplitFocus(
  focused: () => boolean,
  splitOpen: () => boolean | undefined,
  els: () => { canvas?: HTMLElement; drawer?: HTMLElement },
): () => boolean {
  const [settled, setSettled] = createSignal(untrack(focused));
  let cleanup: (() => void) | undefined;
  let generation = 0;
  let lastD = 0;
  let lastW = 0;

  const run = (
    canvas: HTMLElement,
    drawer: HTMLElement,
    from: number,
    to: number,
    onDone: () => void,
  ): void => {
    const token = ++generation;
    const D = lastD;
    const W = lastW;
    const animateDrawer = D > 0;
    const unDrawer = animateDrawer ? anchorContent(drawer, 'width', 'end') : undefined;
    if (animateDrawer) {
      drawer.style.flex = `0 0 max(0px, calc(${D}px - var(${PUSH_VAR})))`;
    }
    // min/max instead of `flex`: Solid owns the Main Card's inline flex-grow (the chat/split ratio).
    const canvasWidth = `max(0px, calc(${D + W}px - var(${PUSH_VAR})))`;
    // Leased: a pane reveal may pin the same column at the same time; the last owner restores it.
    const unCanvas = leaseStyles(canvas, { 'min-width': canvasWidth, 'max-width': canvasWidth });
    // The sibling right split must take exactly the rest of the stage, whatever its (changing) inline flex-grow says.
    const unSplit = pinRemainder(canvas, canvasWidth);
    const splitSibling = canvas.parentElement
      ? [...canvas.parentElement.children].find(
          (child): child is HTMLElement =>
            child !== canvas &&
            child instanceof HTMLElement &&
            child.matches('[data-right-split-host="true"]'),
        )
      : undefined;
    // `--ura-shell-push` is non-inherited, so every column that reads it animates its own copy in lockstep.
    const targets: HTMLElement[] = [
      ...(animateDrawer ? [drawer] : []),
      canvas,
      ...(splitSibling ? [splitSibling] : []),
    ];
    for (const node of targets) node.style.setProperty(PUSH_VAR, `${from}px`);
    const handles = targets.map((node) =>
      motionAnimate(
        node,
        { [PUSH_VAR]: [`${from}px`, `${to}px`] },
        { spring: 'pane', layout: true, settle: 'keep' },
      ),
    );
    cleanup = () => {
      for (const handle of handles) handle.stop();
      unSplit();
      unCanvas();
      if (animateDrawer) {
        unDrawer?.();
        drawer.style.removeProperty('flex');
      }
      for (const node of targets) node.style.removeProperty(PUSH_VAR);
    };
    void Promise.all(handles.map((handle) => handle.finished)).then(() => {
      if (token !== generation) return;
      onDone();
      flush();
      cleanup?.();
      cleanup = undefined;
    });
  };

  const restoreDrawerOnly = (drawer: HTMLElement, fromD: number, toD: number): void => {
    const drawerToken = generation;
    const unDrawer = anchorContent(drawer, 'width', 'end');
    drawer.style.flex = `0 0 ${fromD}px`;
    const handle = motionAnimate(
      drawer,
      { flexBasis: [`${fromD}px`, `${toD}px`] },
      { spring: 'pane', layout: true, settle: 'keep' },
    );
    cleanup = () => {
      handle.stop();
      unDrawer();
      drawer.style.removeProperty('flex');
    };
    void handle.finished.then(() => {
      if (drawerToken !== generation) return;
      unDrawer();
      drawer.style.removeProperty('flex');
      cleanup = undefined;
    });
  };

  // Memo: react to the boolean actually flipping, not to every dependency of the accessor changing
  // (opening/closing panes re-evaluates it and would otherwise replay the un-focus push).
  const isFocusedMemo = createMemo(focused);
  (() => {
    let _ran = false;
    // W is the canvas's border-box width beside the drawer (Main Chat + the canvas's 1px borders), so the
    // pinned canvas starts at exactly its resting width and ends at the `.ura-main-compact` width.
    const measure = (): { D: number; W: number } | undefined => {
      const { canvas, drawer } = els();
      if (!canvas || !drawer) return undefined;
      const D = drawer.getBoundingClientRect().width;
      return { D, W: Math.max(0, canvas.getBoundingClientRect().width - D) };
    };
    // Read the resting widths while computing: by the apply phase the split host already has its expanded
    // styles, and a push measured from those starts and ends with a visible jump.
    const change = () => {
      const isFocused = isFocusedMemo();
      return { isFocused, resting: isFocused && !cleanup ? measure() : undefined };
    };
    createEffect(change, (v) => {
      if (!_ran) {
        _ran = true;
        return;
      }
      (({ isFocused, resting }) => {
        const { canvas, drawer } = els();
        const interruptedAt = cleanup && canvas ? cssPx(canvas, PUSH_VAR, 0) : null;
        generation += 1;
        cleanup?.();
        cleanup = undefined;
        if (!canvas || !drawer || !canAnimate(canvas)) {
          setSettled(isFocused);
          return;
        }
        const compact = cssPx(canvas, '--ura-chat-compact-width', 360);
        const remember = (widths: { D: number; W: number } | undefined): void => {
          if (!widths) return;
          lastD = widths.D;
          lastW = widths.W;
        };
        if (isFocused) {
          if (interruptedAt === null) remember(resting ?? measure());
          const to = lastD + Math.max(0, lastW - compact);
          // Settle into the compact class in the same frame the inline pins are removed: no jump.
          run(canvas, drawer, interruptedAt ?? 0, to, () => setSettled(true));
          return;
        }
        setSettled(false);
        // Measure resting widths once the columns are laid out again (a microtask still lands before paint).
        // Only the latest transition may run: a deferred restore from an earlier toggle must not start too,
        // or two runs overlap and the first one's pins are orphaned on the drawer and Main Chat.
        const token = generation;
        queueMicrotask(() => {
          if (token !== generation || isFocusedMemo()) return;
          if (interruptedAt === null) remember(measure());
          const splitHost = canvas.parentElement
            ? [...canvas.parentElement.children].find(
                (child): child is HTMLElement =>
                  child !== canvas &&
                  child instanceof HTMLElement &&
                  child.matches('[data-right-split-host="true"]'),
              )
            : undefined;
          if (
            splitOpen() === false ||
            !splitHost ||
            splitHost.getAttribute('data-pane-count') === '0'
          ) {
            // The split is closing (or gone) together with the un-focus: its own exit slide owns the
            // width now. Running the push would pin the host via `pinRemainder` and freeze that slide,
            // and pinning the canvas would squeeze Main Chat on frame 1 of the exit. Only restore a
            // drawer that was open before expanding, sliding it in on its own (`setSettled(false)`
            // above already unhid its slot, so `lastD` is its real width when it was open).
            const D = lastD;
            if (D > 0) {
              const startD = interruptedAt !== null ? Math.max(0, D - interruptedAt) : 0;
              if (startD < D - 0.5) restoreDrawerOnly(drawer, startD, D);
            }
            return;
          }
          const from = interruptedAt ?? lastD + Math.max(0, lastW - compact);
          if (from <= 0) return;
          run(canvas, drawer, from, 0, () => {});
        });
      })(v);
    });
  })();
  // Closing the split while an un-expand push is already running leaves `splitFocused` unchanged
  // (false -> false). Cancel the push immediately so `pinRemainder` never freezes the host's exit slide.
  const splitOpenMemo = createMemo(() => splitOpen());
  (() => {
    let _ran = false;
    createEffect(splitOpenMemo, (open) => {
      if (!_ran) {
        _ran = true;
        return;
      }
      if (open !== false || !cleanup) return;
      const { drawer } = els();
      const currentDrawerW = lastD > 0 && drawer ? drawer.getBoundingClientRect().width : 0;
      generation += 1;
      cleanup();
      cleanup = undefined;
      if (lastD > 0 && drawer && currentDrawerW < lastD - 0.5 && canAnimate(drawer)) {
        restoreDrawerOnly(drawer, currentDrawerW, lastD);
      }
    });
  })();
  onCleanup(() => {
    generation += 1;
    cleanup?.();
    cleanup = undefined;
  });
  return settled;
}
/**
 * @primitive WorkspaceShell
 * @invariants
 * - Full-width recessed outer frame (`[data-workspace-shell]`, `bg-bg-surface`, `flex-col`) with an optional flush `topBar` spanning the top of the window above both the `56px` left `<ActivityRail />` and the stage row (`pr-2 pb-2` outer inset).
 * - Inside `stageRef`, the elevated flat workspace canvas card (`[data-workspace-canvas]`, `--ura-bg-canvas`, `1px` `border-edge-container`, `16px` corners via `canvasClass` default `.ura-workspace-canvas` / `--ura-chat-corner`, zero radial gradients) rounds off directly underneath `topBar` and holds the left drawer slot and `<main>` (the sidebar toggle lives in `topBar`, `<ShellTitleBar />` `leading`, at a fixed position); the optional `rightSplit` (`<RightSplitHost />`) mounts as its sibling card group, so all workspace panes stay strictly underneath the frameless window controls. The canvas publishes the resting non-inherited `--ura-sidebar-reveal` beside `mainStyle`.
 * - Global overlay slots (`<ModalHost />`, `<GlassToastHost />`) mount at the shell root.
 * - `splitFocused` (expanded split) is a push from the split: the canvas shoves the left drawer out (drawer stays
 *   mounted, then hidden), then the canvas (not `<main>`) narrows to `--ura-chat-compact-width` (`.ura-main-compact`)
 *   and Main Chat stays visible, filling it (`flex-1 min-w-0`, `data-main-compact="true"`). Paired `pane`
 *   springs (measured before the expanded styles apply, so neither end jumps) animate the non-inherited `--ura-shell-push` directly on `drawer`, `canvas` and `rightSplit`
 *   without propagating it into `<Timeline />` (skipping `drawer` pins/animation when `lastD <= 0`, so opening
 *   the left drawer while expanded lets `<SecondaryDrawerHost />` slide in unclipped). Settle calls `flush()`
 *   before releasing inline width pins so `.ura-main-compact` is in the DOM before pins clear. Passing
 *   `splitOpen` lets closing a split mid-unexpand cancel the push immediately (releasing `pinRemainder` on
 *   the exiting host while smoothly resuming any partially restored drawer). Reversals resume at the
 *   rendered push; interruption and disposal release the width pins and close the matching layout-motion event.
 * - `[data-workspace-canvas]` carries `LAYOUT_GROWER_ATTR` so `pinRemainder` and reveal companions still
 *   find it while `.ura-main-compact` temporarily sets `flex-grow: 0`.
 * - `mainStyle` (Solid-owned chat/split `flex-grow`) applies to the canvas; the sibling `rightSplit` takes the rest of `stageRef`. Competing canvas `flexGrow` share springs are tracked and cancelled when focusing, resizing, entering, toggling ownership, or disposing.
 * - Zero imports from `features/*`, `adapters/*`, or domain schemas.
 * @consumers Root app layout (`AppShell.tsx`)
 */
export function WorkspaceShell(props: WorkspaceShellProps): JSX.Element {
  let canvasRef: HTMLDivElement | undefined;
  let drawerRef: HTMLDivElement | undefined;
  const [canvasEl, setCanvasEl] = createSignal<HTMLDivElement>();
  const focused = createSplitFocus(
    () => Boolean(props.splitFocused),
    () => props.splitOpen,
    () => ({ canvas: canvasRef, drawer: drawerRef }),
  );

  // Main Chat's flex-grow is Solid-owned; when it changes for a split open/close/split-column move, spring
  // it so the canvas shrinks or grows in step with the right split's host and columns.
  let previousCanvasGrow: number | undefined;
  let previousCanvasOwned = false;
  let canvasGrowHandle: MotionHandle | undefined;
  const cancelCanvasGrow = (): boolean => {
    const handle = canvasGrowHandle;
    canvasGrowHandle = undefined;
    if (!handle) return false;
    handle.stop();
    return true;
  };
  onCleanup(() => {
    cancelCanvasGrow();
  });
  createEffect(
    () => {
      const raw = props.mainStyle ? props.mainStyle['flex-grow'] : undefined;
      const numeric = typeof raw === 'number' ? raw : raw !== undefined ? Number(raw) : 1;
      const target = Number.isFinite(numeric) ? numeric : 1;
      const owned = raw !== undefined;
      if (focused() || props.resizing) return { el: canvasEl(), grow: undefined, target, owned };
      return { el: canvasEl(), grow: target, target, owned };
    },
    ({ el, grow, target, owned }) => {
      if (!el) return;
      if (grow === undefined) {
        const stopped = cancelCanvasGrow();
        previousCanvasGrow = undefined;
        if (owned) el.style.flexGrow = String(target);
        else if (stopped) el.style.removeProperty('flex-grow');
        return;
      }
      const previous = previousCanvasGrow;
      const wasOwned = previousCanvasOwned;
      previousCanvasGrow = grow;
      previousCanvasOwned = owned;
      if (previous === undefined || Math.abs(previous - grow) < 1e-4) return;
      // First split open / last close: the right host's reveal presence measures its target against
      // the canvas's final grow, so the canvas must jump there at once or the host slides short and snaps.
      if (wasOwned !== owned) {
        if (cancelCanvasGrow()) {
          if (owned) el.style.flexGrow = String(grow);
          else el.style.removeProperty('flex-grow');
        }
        return;
      }
      // A host that just remounted (reopening a two-pane split) reports its shares over several
      // updates; its slide owns the motion until it settles.
      if (el.parentElement?.querySelector(`[${LAYOUT_ENTERING_ATTR}]`)) {
        if (cancelCanvasGrow()) {
          if (owned) el.style.flexGrow = String(grow);
          else el.style.removeProperty('flex-grow');
        }
        return;
      }
      if (el.closest('[data-resizing="true"]')) {
        cancelCanvasGrow();
        if (owned) el.style.flexGrow = String(grow);
        return;
      }
      cancelCanvasGrow();
      let handle: MotionHandle | undefined;
      handle = motionAnimate(
        el,
        { flexGrow: [previous, grow] },
        {
          spring: 'pane',
          layout: true,
          settle: (node) => {
            if (canvasGrowHandle === handle) canvasGrowHandle = undefined;
            if (owned) node.style.flexGrow = String(grow);
            else node.style.removeProperty('flex-grow');
          },
        },
      );
      canvasGrowHandle = handle;
    },
  );

  return (
    <div
      data-workspace-shell="true"
      class="w-full h-full flex flex-col bg-bg-surface text-fg-primary font-ui overflow-hidden"
    >
      <Show when={props.topBar}>{(barSlot) => barSlot()}</Show>

      <div class="flex-1 min-h-0 flex pr-2 pb-2 overflow-hidden">
        {props.rail}

        <div
          ref={props.stageRef}
          data-resizing={props.resizing ? 'true' : undefined}
          class="relative flex-1 min-w-0 min-h-0 flex overflow-hidden"
        >
          <div
            ref={(el) => {
              canvasRef = el;
              setCanvasEl(el);
            }}
            data-workspace-canvas="true"
            {...{ [LAYOUT_GROWER_ATTR]: 'true' }}
            style={{
              ...props.mainStyle,
              '--ura-sidebar-reveal': `${focused() ? 0 : (props.drawerRevealPx ?? 0)}px`,
            }}
            class={cn(
              'relative flex-1 flex min-w-0 min-h-0 bg-bg-canvas border border-solid border-edge-container overflow-hidden',
              props.canvasClass ?? 'ura-workspace-canvas',
              focused() && 'ura-main-compact',
            )}
          >
            {/* Drawer slot stays mounted (state kept) while the split is focused; it is pushed out, then hidden. */}
            <div
              ref={drawerRef}
              data-shell-drawer-slot="true"
              class={cn('flex shrink-0 min-h-0', focused() && 'hidden')}
            >
              <Show when={props.drawer}>{(drawerSlot) => drawerSlot()}</Show>
            </div>

            <main
              data-chat-pane={props.mainDataChatPane ? 'true' : undefined}
              data-main-compact={focused() ? 'true' : undefined}
              // No `ura-main-compact` here: the canvas owns the compact width; main just fills it (inside its 1px border).
              class={cn(
                'relative flex-1 min-w-0 min-h-0 flex flex-col bg-bg-canvas overflow-hidden',
                props.mainClass,
              )}
            >
              {props.main}
              <Show when={props.mainOverlays}>{(slot) => slot()}</Show>
            </main>
          </div>

          <Show when={props.rightSplit}>{(rightSlot) => rightSlot()}</Show>
        </div>
      </div>

      <Show when={props.overlays}>{(overlaySlot) => overlaySlot()}</Show>
    </div>
  );
}
