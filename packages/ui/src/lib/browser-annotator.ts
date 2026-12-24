import type {
  ActiveAnnotationMode,
  AnnotationLabels,
  AnnotationState,
  AnnotationTheme,
  BrowserAnnotationAttachment,
} from '@usagii/shared';
import { isReducedMotion } from '../primitives/motion';
import type { ChatSessionIpc, EngineLinkStatus } from './engine-ipc';
import { createSyncedSignal } from './sync-signal';

/** Engine link the controller needs; every method is optional so test doubles can omit it. */
export type BrowserAnnotatorPort = Pick<
  ChatSessionIpc,
  'setBrowserAnnotation' | 'subscribeBrowserAnnotations'
> & {
  subscribeEngineStatus?(listener: (status: EngineLinkStatus) => void): () => void;
};

export interface BrowserAnnotatorOptions {
  readonly port: BrowserAnnotatorPort;
  readonly theme: () => AnnotationTheme;
  readonly labels: () => AnnotationLabels;
  /** Key of the draft shown now; read when the tool is opened. */
  readonly draftKey?: () => string | undefined;
  /** `draftKey` is the draft that was open when the tool was opened on that tab. */
  readonly onCreated: (
    annotation: BrowserAnnotationAttachment,
    draftKey: string | undefined,
  ) => void;
}

/** What the browser panel tells the user: a note landed, or the tool could not start. */
export type AnnotationNotice = 'added' | 'unavailable';

type TabId = string | null | undefined;

export interface BrowserAnnotator {
  /** The tool in use on a tab; `undefined` when off. */
  readonly modeFor: (tabId: TabId) => ActiveAnnotationMode | undefined;
  readonly noticeFor: (tabId: TabId) => AnnotationNotice | undefined;
  /** Opens the tool palette on the tab's page, with the tool used last, or closes it. */
  readonly toggle: (tabId: TabId) => void;
  /** A new-session draft became a session: notes for it now go to that session. */
  readonly followDraft: (from: string, to: string) => void;
  readonly dispose: () => void;
}

/**
 * Mirrors the engine's annotation tool for the browser toolbar. The engine owns the state: the tool,
 * its pin and closing it are all changed on the page too, so nothing here changes before the engine
 * says so, and a lost engine clears it.
 */
export function createBrowserAnnotator(options: BrowserAnnotatorOptions): BrowserAnnotator {
  const { port } = options;
  const [tabs, setTabs] = createSyncedSignal<ReadonlyMap<string, AnnotationState>>(new Map());
  const [notices, setNotices] = createSyncedSignal<ReadonlyMap<string, AnnotationNotice>>(
    new Map(),
  );
  const pending = new Set<string>();
  const draftByTab = new Map<string, string>();
  let lastMode: ActiveAnnotationMode = 'element';
  let lastPinned = false;
  let disposed = false;

  const notify = (tabId: string, notice: AnnotationNotice | undefined): void => {
    setNotices((prev) => {
      const next = new Map(prev);
      if (notice) next.set(tabId, notice);
      else next.delete(tabId);
      return next;
    });
  };
  const apply = (state: AnnotationState): void => {
    if (disposed) return;
    if (state.mode !== 'off') {
      lastMode = state.mode;
      lastPinned = state.pinned;
    }
    setTabs((prev) => {
      const next = new Map(prev);
      if (state.mode === 'off') next.delete(state.tabId);
      else next.set(state.tabId, state);
      return next;
    });
    if (state.reason === 'failed' || state.reason === 'tab_unavailable') {
      notify(state.tabId, 'unavailable');
    }
  };

  const unsubscribe = port.subscribeBrowserAnnotations?.({
    onState: apply,
    onCreated: ({ tabId, annotation }) => {
      if (disposed) return;
      notify(tabId, 'added');
      options.onCreated(annotation, draftByTab.get(tabId));
    },
  });
  const unsubscribeStatus = port.subscribeEngineStatus?.((status) => {
    if (!disposed && status === 'reconnecting') setTabs(new Map());
  });

  const modeFor = (tabId: TabId): ActiveAnnotationMode | undefined => {
    const mode = tabId ? tabs().get(tabId)?.mode : undefined;
    return mode === 'off' ? undefined : mode;
  };

  return {
    modeFor,
    noticeFor: (tabId) => (tabId ? notices().get(tabId) : undefined),
    toggle: (tabId) => {
      if (!tabId || !port.setBrowserAnnotation || pending.has(tabId)) return;
      pending.add(tabId);
      notify(tabId, undefined);
      const mode = modeFor(tabId) ? 'off' : lastMode;
      if (mode !== 'off') {
        const key = options.draftKey?.();
        if (key === undefined) draftByTab.delete(tabId);
        else draftByTab.set(tabId, key);
      }
      port
        .setBrowserAnnotation({
          tabId,
          mode,
          pinned: mode !== 'off' && lastPinned,
          theme: options.theme(),
          labels: options.labels(),
        })
        .then(apply, () => {
          if (!disposed) notify(tabId, 'unavailable');
        })
        .finally(() => pending.delete(tabId));
    },
    followDraft: (from, to) => {
      for (const [tabId, key] of draftByTab) if (key === from) draftByTab.set(tabId, to);
    },
    dispose: () => {
      disposed = true;
      unsubscribe?.();
      unsubscribeStatus?.();
    },
  };
}

/** The app theme as plain values: the overlay lives in another document, where `--ura-*` is unset. */
export function readAnnotationTheme(root: HTMLElement): AnnotationTheme {
  const styles = getComputedStyle(root);
  const token = (name: string, fallback: string): string =>
    styles.getPropertyValue(`--ura-${name}`).trim() || fallback;
  return {
    accent: token('accent-solid', 'Highlight'),
    onAccent: token('accent-on-solid', 'HighlightText'),
    surface: token('bg-elevated', 'Canvas'),
    text: token('fg-primary', 'CanvasText'),
    mutedText: token('fg-muted', 'GrayText'),
    border: token('border-subtle', 'GrayText'),
    hover: token('element-fill-hover', 'transparent'),
    focusRing: token('safety-focus-ring', 'Highlight'),
    danger: token('safety-error-fg', 'CanvasText'),
    font: token('font-ui', 'system-ui, sans-serif'),
    reducedMotion: isReducedMotion(),
  };
}
