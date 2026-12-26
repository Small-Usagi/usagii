import type { JSX } from '@solidjs/web';
import { type Accessor, createEffect, createSignal, Show } from 'solid-js';
import { DashedOutline } from '../display/DashedOutline';

/** One step of a file drag over the window; `x`/`y` are CSS pixels in the viewport. */
export type FileDragEvent =
  | { readonly kind: 'over'; readonly x: number; readonly y: number }
  | {
      readonly kind: 'drop';
      readonly x: number;
      readonly y: number;
      /** Absolute paths of the dropped files and folders. */
      readonly paths: readonly string[];
    }
  | { readonly kind: 'leave' };

/** Subscribes to file drags over the window; returns the unsubscribe. */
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
 * - Call it from a component body; it unsubscribes with the component.
 * - Domain-free: it hands over paths and never reads files.
 * @consumers `Composer`, `SideChatPane`
 */
export function createFileDropTarget(options: FileDropTargetOptions): Accessor<boolean> {
  const [over, setOver] = createSignal(false);
  const inside = (x: number, y: number): boolean => {
    const hit = document.elementFromPoint(x, y);
    return hit !== null && options.zone()?.contains(hit) === true;
  };
  createEffect(
    () => options.source(),
    (source) =>
      source?.((event) => {
        if (event.kind === 'leave') {
          setOver(false);
          return;
        }
        const hit = inside(event.x, event.y);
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
