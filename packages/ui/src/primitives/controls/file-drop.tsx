import type { JSX } from '@solidjs/web';
import { type Accessor, createEffect, createSignal, Show } from 'solid-js';
import { ownerWindowOf } from '../../lib/own-window';
import { DashedOutline } from '../display/DashedOutline';

/** Where a drag is: `x`/`y` are CSS pixels in the viewport of `view`, the main window when absent. */
interface FileDragPoint {
  readonly x: number;
  readonly y: number;
  readonly view?: Window;
}

/** One step of a file drag over one of the app's windows. */
export type FileDragEvent =
  | ({ readonly kind: 'over' } & FileDragPoint)
  | ({
      readonly kind: 'drop';
      /** Absolute paths of the dropped files and folders. */
      readonly paths: readonly string[];
    } & FileDragPoint)
  | { readonly kind: 'leave' };

/** Subscribes to file drags over the app's windows; returns the unsubscribe. */
export type FileDragSource = (listener: (event: FileDragEvent) => void) => () => void;

export interface FileDropTargetOptions {
  /** Absent outside the desktop app: nothing can be dropped then. */
  readonly source: Accessor<FileDragSource | undefined>;
  /** The area that takes the drop. */
  readonly zone: () => Element | null | undefined;
  readonly onDrop: (paths: readonly string[]) => void;
}

/**
 * Takes files dragged from the OS onto one area; returns whether a drag is over it.
 *
 * @primitive createFileDropTarget
 * @invariants
 * - The topmost element under the pointer must be inside `zone`, so nothing drops through an open modal or
 *   into the pane next to it.
 * - Only drags over the window the zone is drawn in count, also after its pane moved to another window.
 * - Call it from a component body; it unsubscribes with the component.
 * - Domain-free: it hands over paths and never reads files.
 * @consumers `Composer`, `SideChatPane`
 */
export function createFileDropTarget(options: FileDropTargetOptions): Accessor<boolean> {
  const [over, setOver] = createSignal(false);
  const inside = ({ x, y, view = window }: FileDragPoint): boolean => {
    const zone = options.zone();
    if (!zone || ownerWindowOf(zone) !== view) return false;
    const hit = view.document.elementFromPoint(x, y);
    return hit !== null && zone.contains(hit);
  };
  createEffect(
    () => options.source(),
    (source) =>
      source?.((event) => {
        if (event.kind === 'leave') {
          setOver(false);
          return;
        }
        const hit = inside(event);
        setOver(hit && event.kind === 'over');
        if (hit && event.kind === 'drop' && event.paths.length > 0) options.onDrop(event.paths);
      }),
  );
  return over;
}

/**
 * The "let go here" cover for a box that takes dropped files; its parent is `position: relative`.
 *
 * @primitive FileDropHint
 * @invariants
 * - Never takes the pointer, so the element under a drag stays the zone's own.
 * @consumers `Composer`, `SideChatPane`
 */
export function FileDropHint(props: {
  readonly show: boolean;
  readonly label: string;
}): JSX.Element {
  return (
    <Show when={props.show}>
      <div class="ura-file-drop-hint" role="status">
        <DashedOutline />
        {props.label}
      </div>
    </Show>
  );
}
