import { type Accessor, createEffect, createSignal } from 'solid-js';

/**
 * Pointer dragging for the sessions pane: sessions, projects and project groups.
 *
 * It uses pointer events, not HTML5 drag and drop, because the desktop shell (Tauri with its
 * default `dragDropEnabled`) swallows HTML5 drops on Windows.
 *
 * The pane marks its parts with data attributes, and this module reads only those:
 * - `data-sb-drag="thread|project|group"` + `data-sb-id` + `data-sb-label` on what can be picked up,
 *   and on a session `data-sb-home` (its project id, or empty for none);
 * - `data-sb-folder="<id>"` + `data-sb-folder-project` on a folder of sessions inside a project;
 * - `data-sb-project="<id>"` on a project block, with `data-sb-container` (its group id, or empty at
 *   the top level) and `data-sb-index` (its place in that list);
 * - `data-sb-group="<id>"` on a group block, with `data-sb-count` (its number of projects);
 * - `data-sb-entry` + `data-sb-index` on every top-level block (groups and loose projects);
 * - `data-sb-head` on the header row of a project or group block (the before/after midline);
 * - `data-sb-loose` on the section of sessions that belong to no project;
 * - `data-sb-root` + `data-sb-count` on the top-level list.
 * The drop marker is `data-drop="before|after|into"` on the block it points at.
 */

export type SidebarDragKind = 'thread' | 'project' | 'group';

export interface SidebarDragItem {
  readonly kind: SidebarDragKind;
  readonly id: string;
  /**
   * For a session: the project it belongs to (`''` for none), read from `data-sb-home`. A session
   * moves only inside its own project (between its folders and the project's top level), so drops
   * on another project, another project's folder, or the loose section are refused. Undefined
   * (no attribute) keeps the old behaviour for callers that don't say.
   */
  readonly home?: string;
}

export type SidebarDropTarget =
  /** A session dropped on a project: it joins that project. */
  | { readonly kind: 'project'; readonly projectId: string }
  /** A session dropped on a folder inside a project: it joins that project and folder. */
  | { readonly kind: 'folder'; readonly projectId: string; readonly folderId: string }
  /** A session dropped on the loose section: it leaves its project. */
  | { readonly kind: 'loose' }
  /** A project or group dropped at a place (index as the list is before the move). */
  | { readonly kind: 'slot'; readonly groupId: string | null; readonly index: number };

export interface SidebarDropResolution {
  readonly target: SidebarDropTarget;
  /** The block that shows the marker, and where on it. */
  readonly marker: HTMLElement | null;
  readonly position: 'before' | 'after' | 'into';
}

const numberAttr = (el: Element, name: string): number => {
  const value = Number(el.getAttribute(name));
  return Number.isFinite(value) ? value : 0;
};

function beforeOrAfter(block: HTMLElement, y: number): 'before' | 'after' {
  const head = block.querySelector<HTMLElement>('[data-sb-head]') ?? block;
  const rect = head.getBoundingClientRect();
  return y < rect.top + rect.height / 2 ? 'before' : 'after';
}

function topLevelEnd(root: HTMLElement | null): SidebarDropResolution | null {
  if (!root) return null;
  const entries = [...root.querySelectorAll<HTMLElement>('[data-sb-entry]')].filter(
    (el) => el.closest('[data-sb-root]') === root,
  );
  return {
    target: { kind: 'slot', groupId: null, index: numberAttr(root, 'data-sb-count') },
    marker: entries.at(-1) ?? null,
    position: 'after',
  };
}

/**
 * Works out where a dragged item would land when the pointer is over `el` at height `y`.
 * Returns null where it can't land (on itself, or a group inside a group).
 */
export function resolveSidebarDrop(
  item: SidebarDragItem,
  el: Element | null,
  y: number,
  pane: HTMLElement | null,
): SidebarDropResolution | null {
  if (!el || (pane && !pane.contains(el))) return null;
  const root = pane?.querySelector<HTMLElement>('[data-sb-root]') ?? null;
  const loose = el.closest<HTMLElement>('[data-sb-loose]');

  if (item.kind === 'thread') {
    // Sessions move like files in folders, inside their own project only.
    const ownProject = (projectId: string): boolean =>
      item.home === undefined || item.home === projectId;
    const folder = el.closest<HTMLElement>('[data-sb-folder]');
    if (folder) {
      const folderId = folder.getAttribute('data-sb-folder') ?? '';
      const projectId = folder.getAttribute('data-sb-folder-project') ?? '';
      if (!ownProject(projectId)) return null;
      return { target: { kind: 'folder', projectId, folderId }, marker: folder, position: 'into' };
    }
    const project = el.closest<HTMLElement>('[data-sb-project]');
    if (project) {
      const projectId = project.getAttribute('data-sb-project') ?? '';
      if (!ownProject(projectId)) return null;
      return { target: { kind: 'project', projectId }, marker: project, position: 'into' };
    }
    if (loose && ownProject(''))
      return { target: { kind: 'loose' }, marker: loose, position: 'into' };
    return null;
  }

  if (item.kind === 'project') {
    const project = el.closest<HTMLElement>('[data-sb-project]');
    if (project) {
      if (project.getAttribute('data-sb-project') === item.id) return null;
      const position = beforeOrAfter(project, y);
      const index = numberAttr(project, 'data-sb-index') + (position === 'after' ? 1 : 0);
      const groupId = project.getAttribute('data-sb-container') || null;
      return { target: { kind: 'slot', groupId, index }, marker: project, position };
    }
    const group = el.closest<HTMLElement>('[data-sb-group]');
    if (group) {
      const groupId = group.getAttribute('data-sb-group') ?? '';
      const index = numberAttr(group, 'data-sb-count');
      return { target: { kind: 'slot', groupId, index }, marker: group, position: 'into' };
    }
    if (loose || el.closest('[data-sb-root]') === root || el === pane) return topLevelEnd(root);
    return null;
  }

  // A group moves among the top-level blocks only.
  const entry = el.closest<HTMLElement>('[data-sb-entry]');
  if (entry) {
    if (entry.getAttribute('data-sb-group') === item.id) return null;
    const position = beforeOrAfter(entry, y);
    const index = numberAttr(entry, 'data-sb-index') + (position === 'after' ? 1 : 0);
    return { target: { kind: 'slot', groupId: null, index }, marker: entry, position };
  }
  if (loose || el === root || el === pane) return topLevelEnd(root);
  return null;
}

export interface SidebarDragOptions {
  readonly onDrop: (item: SidebarDragItem, target: SidebarDropTarget) => void;
  /** The scrolling list, auto-scrolled when the pointer nears its top or bottom edge. */
  readonly scrollEl?: () => HTMLElement | undefined;
}

export interface SidebarDrag {
  /** Ref for the pane element that holds every draggable part. */
  readonly ref: (el: HTMLElement) => void;
  /** What is being dragged now, if anything. */
  readonly dragging: Accessor<SidebarDragItem | null>;
}

const MOUSE_SLOP_PX = 4;
const TOUCH_SLOP_PX = 8;
const TOUCH_HOLD_MS = 350;
const EDGE_PX = 28;
const EDGE_SPEED_PX = 10;

/**
 * Pointer drag controller for the sessions pane (see the module comment for the DOM it reads).
 * A mouse or pen drag starts after a few pixels of movement; a touch drag starts after a short hold,
 * so a plain swipe still scrolls. Escape cancels, and the click that ends a drag is swallowed.
 */
export function createSidebarDrag(options: SidebarDragOptions): SidebarDrag {
  const [paneEl, setPaneEl] = createSignal<HTMLElement | null>(null);
  const [dragging, setDragging] = createSignal<SidebarDragItem | null>(null);

  // Set in start() and cleared by finish(); lets a later effect run reset `dragging` after a
  // teardown ended a drag, since teardown itself must not write the signal.
  let dragShown = false;

  createEffect(paneEl, (pane) => {
    if (dragShown) {
      dragShown = false;
      setDragging(null);
    }
    if (!pane) return;
    let pending: {
      readonly source: HTMLElement;
      readonly item: SidebarDragItem;
      readonly label: string;
      readonly pointerType: string;
      readonly pointerId: number;
      readonly startX: number;
      readonly startY: number;
    } | null = null;
    let active = false;
    let ghost: HTMLElement | null = null;
    let marker: HTMLElement | null = null;
    let resolution: SidebarDropResolution | null = null;
    let holdTimer: ReturnType<typeof setTimeout> | undefined;
    let frame = 0;
    let lastX = 0;
    let lastY = 0;

    const clearMarker = (): void => {
      marker?.removeAttribute('data-drop');
      marker = null;
    };

    const retarget = (): void => {
      if (!pending) return;
      const hit =
        typeof document.elementFromPoint === 'function'
          ? document.elementFromPoint(lastX, lastY)
          : null;
      resolution = resolveSidebarDrop(pending.item, hit, lastY, pane);
      const next = resolution?.marker ?? null;
      if (next !== marker) clearMarker();
      marker = next;
      marker?.setAttribute('data-drop', resolution?.position ?? 'into');
    };

    const placeGhost = (): void => {
      if (ghost) ghost.style.transform = `translate3d(${lastX + 12}px, ${lastY + 10}px, 0)`;
    };

    const preventTouchScroll = (ev: TouchEvent): void => {
      if (active) ev.preventDefault();
    };

    const autoScroll = (): void => {
      frame = 0;
      if (!active) return;
      const list = options.scrollEl?.();
      if (list) {
        const rect = list.getBoundingClientRect();
        const step =
          lastY < rect.top + EDGE_PX
            ? -EDGE_SPEED_PX
            : lastY > rect.bottom - EDGE_PX
              ? EDGE_SPEED_PX
              : 0;
        if (step !== 0) {
          list.scrollTop += step;
          retarget();
        }
      }
      frame = requestAnimationFrame(autoScroll);
    };

    const start = (): void => {
      if (!pending || active) return;
      active = true;
      ghost = document.createElement('div');
      ghost.className = 'ura-sb-drag-ghost';
      ghost.setAttribute('data-kind', pending.item.kind);
      ghost.setAttribute('aria-hidden', 'true');
      ghost.textContent = pending.label;
      document.body.append(ghost);
      placeGhost();
      pending.source.setAttribute('data-drag-source', 'true');
      pane.setAttribute('data-dragging', pending.item.kind);
      dragShown = true;
      setDragging(pending.item);
      retarget();
      if (typeof requestAnimationFrame === 'function') frame = requestAnimationFrame(autoScroll);
    };

    // Swallows the click that the given pointer's release produces, so it does not open the
    // session or toggle the group under it. Nothing else is swallowed.
    const swallowReleaseClick = (pointerId: number | null): void => {
      const swallow = (ev: MouseEvent): void => {
        ev.preventDefault();
        ev.stopPropagation();
      };
      const arm = (): void => {
        document.addEventListener('click', swallow, { capture: true, once: true });
        setTimeout(() => document.removeEventListener('click', swallow, true), 0);
      };
      if (pointerId === null) {
        arm();
        return;
      }
      const onRelease = (ev: PointerEvent): void => {
        if (ev.pointerId !== pointerId) return;
        window.removeEventListener('pointerup', onRelease, true);
        window.removeEventListener('pointercancel', onRelease, true);
        if (ev.type === 'pointerup') arm();
      };
      window.addEventListener('pointerup', onRelease, true);
      window.addEventListener('pointercancel', onRelease, true);
    };

    /**
     * Ends the drag. `teardown` is set when the effect is disposed: the signal is then left for
     * the next effect run (or the owner's disposal) to clear. `heldPointer` is the pointer that is
     * still down after an Escape cancel; its later release click is swallowed.
     */
    const finish = (
      drop: boolean,
      how: { readonly teardown?: boolean; readonly heldPointer?: number } = {},
    ): void => {
      clearTimeout(holdTimer);
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('touchmove', preventTouchScroll);
      const wasActive = active;
      const item = pending?.item ?? null;
      const target = resolution?.target ?? null;
      pending?.source.removeAttribute('data-drag-source');
      pane.removeAttribute('data-dragging');
      clearMarker();
      ghost?.remove();
      ghost = null;
      pending = null;
      active = false;
      resolution = null;
      if (!how.teardown && dragShown) {
        dragShown = false;
        setDragging(null);
      }
      if (!wasActive || how.teardown) return;
      // The click that follows the pointerup would open the session or toggle the group.
      swallowReleaseClick(how.heldPointer ?? null);
      if (drop && item && target) options.onDrop(item, target);
    };

    function onMove(ev: PointerEvent): void {
      if (!pending || ev.pointerId !== pending.pointerId) return;
      lastX = ev.clientX;
      lastY = ev.clientY;
      if (!active) {
        const distance = Math.hypot(ev.clientX - pending.startX, ev.clientY - pending.startY);
        if (pending.pointerType === 'touch') {
          // Moving before the hold ends is a scroll, not a drag.
          if (distance > TOUCH_SLOP_PX) finish(false);
          return;
        }
        if (distance < MOUSE_SLOP_PX) return;
        start();
      }
      placeGhost();
      retarget();
    }

    function onUp(ev: PointerEvent): void {
      if (!pending || ev.pointerId !== pending.pointerId) return;
      if (active) {
        // The list may have scrolled under a still pointer: hit-test where it was released.
        lastX = ev.clientX;
        lastY = ev.clientY;
        retarget();
      }
      finish(true);
    }

    function onCancel(ev: PointerEvent): void {
      if (!pending || ev.pointerId !== pending.pointerId) return;
      finish(false);
    }

    function onKey(ev: KeyboardEvent): void {
      if (ev.key !== 'Escape' || !active) return;
      ev.preventDefault();
      ev.stopPropagation();
      finish(false, { heldPointer: pending?.pointerId });
    }

    const onDown = (ev: PointerEvent): void => {
      if (ev.button !== 0 || pending) return;
      const target = ev.target instanceof Element ? ev.target : null;
      if (!target || target.closest('input, textarea, [data-sb-nodrag]')) return;
      const source = target.closest<HTMLElement>('[data-sb-drag]');
      if (!source || !pane.contains(source)) return;
      const kind = source.getAttribute('data-sb-drag');
      const id = source.getAttribute('data-sb-id');
      if ((kind !== 'thread' && kind !== 'project' && kind !== 'group') || !id) return;
      pending = {
        source,
        item:
          kind === 'thread' && source.hasAttribute('data-sb-home')
            ? { kind, id, home: source.getAttribute('data-sb-home') ?? '' }
            : { kind, id },
        label: source.getAttribute('data-sb-label') ?? '',
        pointerType: ev.pointerType,
        pointerId: ev.pointerId,
        startX: ev.clientX,
        startY: ev.clientY,
      };
      lastX = ev.clientX;
      lastY = ev.clientY;
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
      window.addEventListener('keydown', onKey, true);
      if (ev.pointerType === 'touch') {
        window.addEventListener('touchmove', preventTouchScroll, { passive: false });
        holdTimer = setTimeout(start, TOUCH_HOLD_MS);
      }
    };

    pane.addEventListener('pointerdown', onDown);
    return () => {
      pane.removeEventListener('pointerdown', onDown);
      finish(false, { teardown: true });
    };
  });

  return {
    ref: (el) => {
      setPaneEl(el);
    },
    dragging,
  };
}
