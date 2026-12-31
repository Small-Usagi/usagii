import { type JSX, registerDelegatedRoot, unregisterDelegatedRoot } from '@solidjs/web';
import { createContext, createEffect, onCleanup, useContext } from 'solid-js';
import { trackSeparateWindow } from '../../lib/own-window';
import { linkDomClasses, mirrorDocument } from './document-mirror';

const OwnerDocumentContext = createContext<Document | null>(null);

/** The document of the window a component is drawn in, before any of its elements exist. */
export function useOwnerDocument(): Document {
  return useContext(OwnerDocumentContext) ?? document;
}

/** Marks empty strip space that moves the window when dragged; only the marked element itself counts. */
const DRAG_REGION_ATTR = 'data-window-drag-region';

/** Props for {@link DetachedWindowHost}. */
export interface DetachedWindowHostProps {
  /** A same-origin window this page opened. */
  readonly window: Window;
  readonly title: string;
  /** Styles are in place: the window can be shown. */
  readonly onReady: () => void;
  /** The window went away without being asked to. */
  readonly onLost: () => void;
  readonly onStartDrag: () => void;
  readonly onToggleMaximize: () => void;
  readonly children: JSX.Element;
}

/**
 * @primitive DetachedWindowHost
 * @invariants
 * - Draws its children into another window from this page: same JavaScript, contexts and stores, only the DOM is there.
 * - The other window follows this page's styles and theme attributes for as long as it is open.
 * - Solid's delegated events, `instanceof` checks and clipboard access work there as they do here.
 * - Never opens or closes the window; the owner of `window` does.
 * @consumers `components/shell/DetachedPanes.tsx`
 */
export function DetachedWindowHost(props: DetachedWindowHostProps): null {
  // One host draws one window for its whole life.
  const target = props.window;
  const doc = target.document;
  linkDomClasses(target);
  const mirror = mirrorDocument(doc);
  const stopTracking = trackSeparateWindow(target);

  // The page's own root id, so its height and font rules (and popover mounting) work the same here.
  const root = (
    <div id="root" class="flex flex-col min-h-0 bg-bg-surface font-ui text-fg-primary">
      <OwnerDocumentContext value={doc}>{props.children}</OwnerDocumentContext>
    </div>
  ) as HTMLElement;
  // Placed right away, so the children's own effects already find themselves in the other window.
  doc.body.append(root);
  registerDelegatedRoot(root);

  createEffect(
    () => props.title,
    (title) => {
      doc.title = title;
    },
  );

  let live = true;
  void mirror.ready.then(() => {
    if (live) props.onReady();
  });
  const onPageHide = (): void => {
    if (live) props.onLost();
  };
  const onMouseDown = (event: MouseEvent): void => {
    const pressed = event.target;
    if (event.button !== 0 || !(pressed instanceof Element)) return;
    if (!pressed.hasAttribute(DRAG_REGION_ATTR)) return;
    event.preventDefault();
    if (event.detail === 2) props.onToggleMaximize();
    else if (event.detail === 1) props.onStartDrag();
  };
  target.addEventListener('pagehide', onPageHide);
  doc.addEventListener('mousedown', onMouseDown);

  onCleanup(() => {
    live = false;
    target.removeEventListener('pagehide', onPageHide);
    doc.removeEventListener('mousedown', onMouseDown);
    unregisterDelegatedRoot(root);
    stopTracking();
    mirror.stop();
    root.remove();
  });
  return null;
}
