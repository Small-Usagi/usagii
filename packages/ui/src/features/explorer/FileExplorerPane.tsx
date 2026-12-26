import type { JSX } from '@solidjs/web';
import type {
  ExplorerEntry,
  ExternalAppCategory,
  ExternalAppEntry,
  ExternalAppId,
} from '@usagii/shared';
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  flush,
  onCleanup,
  Show,
  untrack,
} from 'solid-js';
import { isMarkdownFilePath } from '../../lib/syntax-theme';
import type { WorkspaceSession } from '../../lib/workspace-session';
import { PierreFileView } from '../../primitives/code';
import { Button } from '../../primitives/controls/Button';
import { IconButton } from '../../primitives/controls/IconButton';
import { SegmentedControl } from '../../primitives/controls/SegmentedControl';
import { SmartScrollArea } from '../../primitives/controls/SmartScrollArea';
import { SplitMenuButton, type SplitMenuItem } from '../../primitives/controls/SplitMenuButton';
import { UnstyledButton } from '../../primitives/controls/UnstyledButton';
import { UnstyledInput } from '../../primitives/controls/UnstyledInput';
import { EmptyState } from '../../primitives/display';
import { Badge } from '../../primitives/display/Badge';
import {
  ArrowUp,
  ChevronRight,
  Code,
  Copy,
  ExternalLink,
  FileText,
  FileTypeIcon,
  Folder,
  FolderTypeIcon,
  GitBranch,
  History,
  ListCollapse,
  Search,
  Terminal,
  TextWrap,
  X,
} from '../../primitives/icon';
import { MarkdownStream } from '../../primitives/markdown';
import { isReducedMotion, motionAnimate, ShimmerText } from '../../primitives/motion';
import { toast } from '../../primitives/overlay/GlassToastHost';
import { usePrimitiveTranslate } from '../../primitives/shared';
import { createVirtualizer } from '../../primitives/virtual';
import {
  deriveFlatTreeRows,
  type ExplorerDirFetcher,
  type ExplorerFlatRow,
  type FlatTreeNode,
  getDirectoryCacheForSession,
  normalizeDirPath,
} from './directory-cache';

const EXPLORER_ROW_HEIGHT = 26;
const EXPLORER_OVERSCAN = 12;
/** How long after a folder opens its rows still enter animated (covers a lazy children load). */
const ENTER_WINDOW_MS = 1500;
/** Revealed rows stagger by index up to this many steps, so a long folder never waits long. */
const ENTER_STAGGER_CAP = 10;
/** Folder toggle glide: the accordion's open / close timings (seconds) on expo-out. */
const FLIP_OPEN_S = 0.48;
const FLIP_CLOSE_S = 0.36;
const FLIP_EASE = [0.16, 1, 0.3, 1] as const;

/** How many rows below `folderIndex` belong to that folder (deeper rows, up to the next sibling). */
function countDescendantRows(rows: readonly ExplorerFlatRow[], folderIndex: number): number {
  const folder = rows[folderIndex];
  if (folder?.rowKind !== 'node') return 0;
  let count = 0;
  for (let i = folderIndex + 1; i < rows.length; i += 1) {
    const row = rows[i];
    const depth = row?.rowKind === 'node' ? row.node.depth : row?.depth;
    if (depth === undefined || depth <= folder.node.depth) break;
    count += 1;
  }
  return count;
}
const HOVER_PREFETCH_INTENT_MS = 50;
const IDLE_WARM_BATCH = 6;
const INITIAL_SEARCH_BATCH = 50;
const INITIAL_LINE_BATCH = 400;
const FALLBACK_VIEWPORT_HEIGHT = 600;

/** Props for {@link FileExplorerPane}. */
export interface FileExplorerPaneProps {
  readonly session: WorkspaceSession;
  /**
   * - `'sidebar'`: Left-docked file tree only (clicking a file notifies `onSelectFile` to open preview on the right).
   * - `'preview'`: Right-pane file preview with joined `Open | v` SplitMenuButton (falls back to tree if no file selected).
   * - `'combined'`: Both tree and preview (default for standalone mounts and tests).
   */
  readonly mode?: 'combined' | 'sidebar' | 'preview';
  readonly onSelectFile?: (relPath: string) => void;
  readonly onOpenGit?: () => void;
  readonly onOpenHistory?: (relPath: string) => void;
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function appCategoryIcon(category: ExternalAppCategory): () => JSX.Element {
  if (category === 'explorer') {
    return () => <Folder class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
  }
  if (category === 'terminal') {
    return () => <Terminal class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
  }
  return () => <Code class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
}

function copyTextToClipboard(text: string): void {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(text).catch(() => undefined);
  }
}

function joinAbsolutePath(root: string, relPath: string): string {
  const usesBackslash = root.includes('\\') && !root.startsWith('/');
  const sep = usesBackslash ? '\\' : '/';
  const trimmedRoot = root.replace(/[\\/]+$/, '');
  const normalizedRel = relPath.replaceAll(usesBackslash ? '/' : '\\', sep).replace(/^[\\/]+/, '');
  return normalizedRel ? `${trimmedRoot}${sep}${normalizedRel}` : trimmedRoot;
}

function scheduleIdleTask(cb: () => void): () => void {
  if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
    const id = (
      window as Window & {
        requestIdleCallback: (fn: () => void, opts?: { timeout: number }) => number;
        cancelIdleCallback: (handle: number) => void;
      }
    ).requestIdleCallback(cb, { timeout: 250 });
    return () => {
      (window as Window & { cancelIdleCallback: (handle: number) => void }).cancelIdleCallback(id);
    };
  }
  const timer = setTimeout(cb, 16);
  return () => clearTimeout(timer);
}

/**
 * @feature FileExplorerPane
 * @invariants
 * - Feature consumer mounted in `<SecondaryDrawerHost />` (`mode="sidebar"`) and `<RightSplitHost />` (`mode="preview"` / `'combined'`).
 * - Renders a single flat visible-row model (`FlatTreeNode[]`) virtualized via `createVirtualizer` (`estimateSize: 26`, `overscan: 12`) inside `<SmartScrollArea />` with `contain: layout paint style;` on `.ura-explorer-viewport` so tree updates never reflow `Timeline.tsx`.
 * - Shares a per-session reactive `DirectoryCacheStore` (`EXTERNAL_STORE_SIGNAL` + `syncFlush()`) that never evicts collapsed branches, deduplicates concurrent listings via `inFlight`, hydrates depth-2 lookahead children in one IPC round-trip, and speculatively prefetches on hover (`50ms` intent), keyboard focus, and idle callbacks.
 * - Supports full tree keyboard navigation (`ArrowUp` / `ArrowDown` / `ArrowRight` / `ArrowLeft` / `Enter`) with `virtualizer.scrollToIndex` and workspace generation guards against stale async completions.
 * - Exactly one mounted tree row is the Tab stop: the remembered row while mounted, else the first mounted node.
 * - Revalidates a cached worktree (root + expanded folders, rows kept visible) whenever it becomes active or the pane mounts, and forwards `session.onExplorerDirChanged` watcher pushes to `DirectoryCacheStore.invalidateDir`.
 * - Speculative listings (hover, focus, idle warming, revalidation) never publish the session error banner.
 * @consumers `<SecondaryDrawerHost />`, `<RightSplitHost />`, `RightPaneRegistry`, `AppShell.tsx`
 */
export function FileExplorerPane(props: FileExplorerPaneProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [filterText, setFilterText] = createSignal('');
  const [searchLimit, setSearchLimit] = createSignal(INITIAL_SEARCH_BATCH);
  const [lineLimit, setLineLimit] = createSignal(INITIAL_LINE_BATCH);
  const [wrapLines, setWrapLines] = createSignal(true);
  const [markdownViewMode, setMarkdownViewMode] = createSignal<'preview' | 'raw'>('preview');

  createEffect(
    () => props.session.previewFile()?.relPath ?? null,
    () => {
      setMarkdownViewMode('preview');
      setLineLimit(INITIAL_LINE_BATCH);
    },
  );
  const [focusedPath, setFocusedPath] = createSignal<string | null>(null);
  const [scrollEl, setScrollEl] = createSignal<HTMLElement | undefined>(undefined);

  const mode = () => props.mode ?? 'combined';
  const cache = createMemo(() => getDirectoryCacheForSession(props.session));
  /** The virtual track, for measuring rows around a folder toggle (FLIP). */
  let trackEl: HTMLDivElement | undefined;
  /** When each folder was last opened (performance.now()), to tell revealed rows from scrolled ones. */
  const openedAt = new Map<string, number>();

  const treeMode = (): boolean =>
    typeof props.session.listExplorerDirWithLookahead === 'function' ||
    typeof props.session.listExplorerDir === 'function';

  const fetchDirectory: ExplorerDirFetcher = async (dirPath, depth, options) => {
    if (props.session.listExplorerDirWithLookahead) {
      return await props.session.listExplorerDirWithLookahead(
        dirPath,
        depth,
        options?.speculative ? { speculative: true } : undefined,
      );
    }
    if (props.session.listExplorerDir) {
      const entries = await props.session.listExplorerDir(dirPath);
      return entries ? { entries } : null;
    }
    return null;
  };

  let hoverTimer: ReturnType<typeof setTimeout> | undefined;
  let cancelIdleWarm: (() => void) | undefined;

  const clearHoverTimer = (): void => {
    if (hoverTimer !== undefined) {
      clearTimeout(hoverTimer);
      hoverTimer = undefined;
    }
  };

  const clearIdleWarm = (): void => {
    cancelIdleWarm?.();
    cancelIdleWarm = undefined;
  };

  onCleanup(() => {
    clearHoverTimer();
    clearIdleWarm();
  });

  const scheduleWarmSubdirs = (root: string): void => {
    if (!root || !treeMode()) return;
    clearIdleWarm();
    const store = cache();
    cancelIdleWarm = scheduleIdleTask(() => {
      cancelIdleWarm = undefined;
      if (props.session.activeWorktreePath() !== root) return;
      const targets = store.uncachedSubdirs(root).slice(0, IDLE_WARM_BATCH);
      for (const sub of targets) {
        void store.prefetchDir(root, sub, fetchDirectory);
      }
    });
  };

  createEffect(
    () => undefined,
    () => {
      void props.session.loadExternalApps?.();
    },
  );

  const parentRelPath = (): string => {
    const current = props.session.explorerRelPath();
    if (!current) return '';
    const idx = current.lastIndexOf('/');
    return idx > 0 ? current.slice(0, idx) : '';
  };

  const gitFlagByPath = createMemo(() => {
    const map = new Map<string, string>();
    for (const entry of props.session.gitStatus?.()?.entries ?? []) {
      const code =
        entry.worktreeStatus !== ' ' && entry.worktreeStatus !== ''
          ? entry.worktreeStatus
          : entry.indexStatus;
      const key = entry.path.replaceAll('\\', '/');
      if (code === '?' || code === 'A') map.set(key, 'A');
      else if (code === 'D') map.set(key, 'D');
      else map.set(key, 'M');
    }
    return map;
  });

  /** Folders that hold a changed file somewhere below them, for the small dot on their row. */
  const changedDirs = createMemo(() => {
    const set = new Set<string>();
    for (const path of gitFlagByPath().keys()) {
      const parts = path.split('/');
      parts.pop();
      for (let i = 1; i <= parts.length; i += 1) set.add(parts.slice(0, i).join('/'));
    }
    return set;
  });

  // Load root directory when the active worktree changes; bump generation on the previous root
  // so stale in-flight completions are discarded cleanly. A root that is already cached (the
  // worktree became active again, or the pane remounted) keeps its rows visible and revalidates
  // the root and every expanded folder, since files may have changed while nobody watched.
  let previousRoot: string | null = null;
  createEffect(
    () => [props.session.activeWorktreePath(), cache()] as const,
    ([root, store]) => {
      clearHoverTimer();
      clearIdleWarm();
      if (previousRoot && previousRoot !== root) {
        store.bumpGeneration(previousRoot);
      }
      previousRoot = root;
      if (!root || !treeMode()) return;
      const load = store.hasCached(root, '')
        ? store.revalidate(root, fetchDirectory)
        : store.fetchDir(root, '', fetchDirectory, { depth: 2 });
      void load.then(() => {
        if (props.session.activeWorktreePath() === root) {
          scheduleWarmSubdirs(root);
        }
      });
    },
  );

  // Engine watcher pushes (`explorer.dir.changed`) refresh only the affected cached folder.
  createEffect(
    () => [props.session.onExplorerDirChanged, cache()] as const,
    ([subscribe, store]) => {
      if (!subscribe) return undefined;
      return subscribe((rootPath, relPath) => {
        const active = props.session.activeWorktreePath() === rootPath && treeMode();
        void store.invalidateDir(rootPath, relPath, active ? fetchDirectory : undefined);
      });
    },
  );

  // Opening a file (from chat, the kit or a search) opens the folders above it in the tree.
  createEffect(
    () => [props.session.activeWorktreePath(), props.session.previewFile()?.relPath] as const,
    ([root, rawRel]) => {
      if (!root || !rawRel || !treeMode()) return;
      const rel = normalizeDirPath(rawRel);
      const parts = rel.split('/');
      parts.pop();
      const ancestors = parts.map((_, i) => parts.slice(0, i + 1).join('/'));
      if (ancestors.length === 0) return;
      cache().expandChain(root, ancestors, fetchDirectory);
    },
  );

  const treeSnapshot = createMemo(() => {
    const root = props.session.activeWorktreePath();
    if (!root || !treeMode()) return null;
    return cache().snapshot(root);
  });

  const flatTree = createMemo<{
    readonly nodes: readonly FlatTreeNode[];
    readonly rows: readonly ExplorerFlatRow[];
  }>(() => {
    const snap = treeSnapshot();
    if (snap) {
      return deriveFlatTreeRows(snap, gitFlagByPath(), changedDirs());
    }
    const legacyEntries = props.session.explorerEntries();
    const nodes: FlatTreeNode[] = legacyEntries.map((entry) => {
      const path = normalizeDirPath(entry.relPath);
      const flag = entry.isDir ? undefined : gitFlagByPath().get(path);
      return {
        path,
        name: entry.name,
        kind: entry.isDir ? 'dir' : 'file',
        depth: 0,
        isExpanded: false,
        isLoading: false,
        hasChildren: entry.isDir,
        ...(flag ? { gitStatus: flag } : {}),
        sizeBytes: entry.sizeBytes,
        parentPath: '',
        ...(entry.isDir && changedDirs().has(path) ? { hasChangedDescendant: true } : {}),
      };
    });
    const rows: ExplorerFlatRow[] =
      nodes.length > 0
        ? nodes.map((node) => ({ rowKind: 'node', key: `node:${node.path}`, node }))
        : [{ rowKind: 'empty', key: 'empty:', dirPath: '', depth: 0 }];
    return { nodes, rows };
  });

  const expandedCount = createMemo(() => treeSnapshot()?.expandedPaths.size ?? 0);

  const virtualizer = createVirtualizer<HTMLElement, HTMLElement>({
    get count() {
      return flatTree().rows.length;
    },
    getScrollElement: () => scrollEl() ?? null,
    estimateSize: () => EXPLORER_ROW_HEIGHT,
    overscan: EXPLORER_OVERSCAN,
    initialRect: { width: 280, height: FALLBACK_VIEWPORT_HEIGHT },
    getItemKey: (index) => flatTree().rows[index]?.key ?? index,
    observeElementRect: (instance, cb) => {
      const element = instance.scrollElement;
      if (!element) return;
      const report = (): void => {
        cb({
          width: element.clientWidth > 0 ? element.clientWidth : 280,
          height: element.clientHeight > 0 ? element.clientHeight : FALLBACK_VIEWPORT_HEIGHT,
        });
      };
      report();
      if (typeof ResizeObserver === 'function') {
        const observer = new ResizeObserver(report);
        observer.observe(element);
        return () => observer.disconnect();
      }
      return undefined;
    },
  });

  /**
   * The tree's single Tab stop: the remembered row while it is mounted, otherwise the first
   * mounted node row (the remembered one may be collapsed away, virtualized out, or belong to
   * another worktree).
   */
  const tabStopPath = createMemo((): string | null => {
    const remembered = focusedPath();
    const rows = flatTree().rows;
    let first: string | null = null;
    for (const item of virtualizer.getVirtualItems()) {
      const row = rows[item.index];
      if (row?.rowKind !== 'node') continue;
      if (first === null) first = row.node.path;
      if (row.node.path === remembered) return remembered;
    }
    return first;
  });

  const toggleDir = (relPath: string): void => {
    const root = props.session.activeWorktreePath();
    if (!treeMode() || !root) {
      setSearchLimit(INITIAL_SEARCH_BATCH);
      void props.session.openExplorerDir(relPath);
      return;
    }
    const store = cache();
    const dirPath = normalizeDirPath(relPath);
    const wasExpanded = store.snapshot(root).expandedPaths.has(dirPath);
    const folderKey = (): string | undefined =>
      flatTree().rows.find((r) => r.rowKind === 'node' && r.node.path === dirPath)?.key;
    clearGhosts();
    const key = folderKey();
    const before = measureRows();
    if (!wasExpanded) {
      // Opening: rows below glide down (FLIP) and the revealed children drop in (enteringIndex).
      openedAt.set(dirPath, performance.now());
      store.toggleDir(root, relPath, fetchDirectory);
      flush();
      playFlip(before, key, null);
      scheduleWarmSubdirs(root);
      return;
    }
    // Closing, the opening in reverse: the children that were on screen stay behind as stand-ins in
    // a box that shrinks from the bottom while the rows below glide up into the space.
    openedAt.delete(dirPath);
    const rows = flatTree().rows;
    const folderIndex = rows.findIndex((r) => r.rowKind === 'node' && r.node.path === dirPath);
    const removedPx =
      folderIndex < 0 ? 0 : countDescendantRows(rows, folderIndex) * EXPLORER_ROW_HEIGHT;
    const stand = isReducedMotion() ? [] : captureChildren(folderIndex, removedPx);
    store.toggleDir(root, relPath, fetchDirectory);
    flush();
    playFlip(before, key, { removedPx, stand });
  };

  /** Removes the stand-ins of a close still playing (a new toggle starts from the live layout). */
  const clearGhosts = (): void => {
    for (const box of trackEl?.querySelectorAll('[data-explorer-ghosts]') ?? []) box.remove();
  };

  /** Copies of the closing folder's mounted children, with where each was on screen. */
  const captureChildren = (
    folderIndex: number,
    removedPx: number,
  ): readonly { readonly el: HTMLElement; readonly top: number }[] => {
    if (!trackEl || folderIndex < 0 || removedPx <= 0) return [];
    const last = folderIndex + removedPx / EXPLORER_ROW_HEIGHT;
    const out: { el: HTMLElement; top: number }[] = [];
    for (const el of trackEl.querySelectorAll<HTMLElement>('[data-row-key]')) {
      const index = Number(el.dataset.index);
      if (index <= folderIndex || index > last) continue;
      const copy = el.cloneNode(true) as HTMLElement;
      // A still picture: no row identity, no entrance replay, nothing to focus or announce.
      for (const attr of ['data-row-key', 'data-index', 'data-row-y', 'data-entering']) {
        copy.removeAttribute(attr);
      }
      for (const focusable of copy.querySelectorAll('[tabindex]')) {
        focusable.setAttribute('tabindex', '-1');
      }
      out.push({ el: copy, top: el.getBoundingClientRect().top });
    }
    return out;
  };

  /** Each mounted row's on-screen top, by row key, including any glide still in flight. */
  const measureRows = (): Map<string, number> => {
    const tops = new Map<string, number>();
    if (!trackEl) return tops;
    for (const el of trackEl.querySelectorAll<HTMLElement>('[data-row-key]')) {
      const key = el.dataset.rowKey;
      if (key) tops.set(key, el.getBoundingClientRect().top);
    }
    return tops;
  };

  /**
   * FLIP after a folder toggle: every mounted row animates `translate` from where it was on screen
   * to its new place. New places come from the track's position plus the row's own offset, so a
   * glide still running is ignored and the scroll snapping up (a shorter list at the bottom) is
   * included. When closing, the rows below the folder move as one block, starting where the
   * visible part of the folder ended (the screen's bottom edge for a folder taller than the
   * screen), and a clipped box holding stand-ins of the children shrinks in step with them, so the
   * children disappear from the bottom up and no gap or overlap ever shows. When opening, the
   * revealed children keep their CSS entrance.
   */
  const playFlip = (
    before: Map<string, number>,
    folderKey: string | undefined,
    close: {
      readonly removedPx: number;
      readonly stand: readonly { readonly el: HTMLElement; readonly top: number }[];
    } | null,
  ): void => {
    if (!trackEl || before.size === 0) return;
    const track = trackEl;
    const trackTop = track.getBoundingClientRect().top;
    const rowsNow = [...track.querySelectorAll<HTMLElement>('[data-row-key]')];
    const rowY = (el: HTMLElement): number => Number(el.dataset.rowY ?? 0);
    const folderEl = rowsNow.find((el) => el.dataset.rowKey === folderKey);
    const folderBefore = folderKey === undefined ? undefined : before.get(folderKey);
    const folderShift =
      folderEl && folderBefore !== undefined ? folderBefore - (trackTop + rowY(folderEl)) : 0;
    const folderIndex = folderEl ? Number(folderEl.dataset.index) : -1;
    const motion = {
      duration: close ? FLIP_CLOSE_S : FLIP_OPEN_S,
      ease: FLIP_EASE,
    };

    // The gap the closing folder leaves on screen: its children's height, down to the screen edge.
    let gapPx = 0;
    if (close && folderEl && folderBefore !== undefined) {
      const viewportBottom =
        scrollEl()?.getBoundingClientRect().bottom ?? trackTop + FALLBACK_VIEWPORT_HEIGHT;
      const childrenTop = folderBefore + EXPLORER_ROW_HEIGHT;
      gapPx = Math.max(0, Math.min(close.removedPx, viewportBottom - childrenTop));
    }

    for (const el of rowsNow) {
      const index = Number(el.dataset.index);
      const old = before.get(el.dataset.rowKey ?? '');
      let dy: number | null = null;
      if (close && folderIndex >= 0 && index > folderIndex) {
        dy = folderShift + gapPx;
      } else if (old !== undefined) {
        dy = old - (trackTop + rowY(el));
      } else if (close) {
        dy = folderShift;
      }
      if (dy === null || Math.abs(dy) < 0.5) continue;
      void motionAnimate(el, { translate: [`0 ${dy}px`, '0 0'] }, motion);
    }

    if (!close || !folderEl || folderBefore === undefined || gapPx < 0.5) return;
    if (close.stand.length === 0) return;
    // The stand-ins' box sits under the folder and rides with it; its height closes from the gap
    // to 0 on the same curve as the block below, whose top edge it always meets.
    const childrenTop = folderBefore + EXPLORER_ROW_HEIGHT;
    const box = document.createElement('div');
    box.className = 'ura-explorer-ghosts';
    box.setAttribute('data-explorer-ghosts', 'true');
    box.setAttribute('aria-hidden', 'true');
    box.inert = true;
    box.style.setProperty('--ura-explorer-row-y', `${rowY(folderEl) + EXPLORER_ROW_HEIGHT}px`);
    box.style.height = `${gapPx}px`;
    for (const { el, top } of close.stand) {
      el.style.setProperty('--ura-explorer-row-y', `${top - childrenTop}px`);
      box.append(el);
    }
    track.append(box);
    const shrink = motionAnimate(
      box,
      { height: [`${gapPx}px`, '0px'], translate: [`0 ${folderShift}px`, '0 0'] },
      motion,
    );
    void shrink.finished.then(() => box.remove());
  };

  /**
   * Stagger index for a row that is mounting because a folder above it was just opened (its
   * children arriving now or after a lazy load), or null for rows that only scrolled into view.
   */
  const enteringIndex = (row: ExplorerFlatRow | undefined, index: number): number | null => {
    if (!row || openedAt.size === 0) return null;
    const parent = row.rowKind === 'node' ? row.node.parentPath : row.dirPath;
    const now = performance.now();
    for (let path = parent; ; ) {
      const at = openedAt.get(path);
      if (at !== undefined && now - at < ENTER_WINDOW_MS) {
        const folderIndex = flatTree().rows.findIndex(
          (r) => r.rowKind === 'node' && r.node.path === path,
        );
        return Math.min(ENTER_STAGGER_CAP, Math.max(0, index - folderIndex - 1));
      }
      if (path === '') return null;
      const cut = path.lastIndexOf('/');
      path = cut < 0 ? '' : path.slice(0, cut);
    }
  };

  const openFile = (relPath: string): void => {
    setLineLimit(INITIAL_LINE_BATCH);
    void props.session.openExplorerFile(relPath);
    props.onSelectFile?.(relPath);
  };

  const focusRowAtIndex = (rowIndex: number): void => {
    const row = flatTree().rows[rowIndex];
    if (row?.rowKind !== 'node') return;
    setFocusedPath(row.node.path);
    virtualizer.scrollToIndex(rowIndex, { align: 'auto' });
    const container = scrollEl();
    if (!container) return;
    const focusEl = (): void => {
      const path = row.node.path;
      const escaped =
        typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
          ? CSS.escape(path)
          : path.replace(/["\\]/g, '\\$&');
      const target = container.querySelector<HTMLElement>(`[data-explorer-entry="${escaped}"]`);
      target?.focus();
    };
    focusEl();
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(focusEl);
    }
  };

  const findAdjacentNodeRowIndex = (fromIndex: number, step: 1 | -1): number => {
    const rows = flatTree().rows;
    for (let i = fromIndex + step; i >= 0 && i < rows.length; i += step) {
      if (rows[i]?.rowKind === 'node') return i;
    }
    return -1;
  };

  const handleRowKeyDown = (event: KeyboardEvent, rowIndex: number, node: FlatTreeNode): void => {
    const root = props.session.activeWorktreePath();
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      const next = findAdjacentNodeRowIndex(rowIndex, 1);
      if (next >= 0) focusRowAtIndex(next);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      const prev = findAdjacentNodeRowIndex(rowIndex, -1);
      if (prev >= 0) focusRowAtIndex(prev);
      return;
    }
    if (event.key === 'ArrowRight' && node.kind === 'dir' && treeMode() && root) {
      event.preventDefault();
      if (!node.isExpanded) {
        cache().expandDir(root, node.path, fetchDirectory);
        scheduleWarmSubdirs(root);
      } else {
        const next = findAdjacentNodeRowIndex(rowIndex, 1);
        const nextRow = next >= 0 ? flatTree().rows[next] : undefined;
        if (nextRow?.rowKind === 'node' && nextRow.node.depth === node.depth + 1) {
          focusRowAtIndex(next);
        }
      }
      return;
    }
    if (event.key === 'ArrowLeft' && treeMode() && root) {
      event.preventDefault();
      if (node.kind === 'dir' && node.isExpanded) {
        cache().collapseDir(root, node.path);
      } else if (node.parentPath) {
        const parentIdx = flatTree().rows.findIndex(
          (r) => r.rowKind === 'node' && r.node.path === node.parentPath,
        );
        if (parentIdx >= 0) focusRowAtIndex(parentIdx);
      }
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (node.kind === 'dir') toggleDir(node.path);
      else openFile(node.path);
    }
  };

  const handleDirHoverStart = (node: FlatTreeNode): void => {
    const root = props.session.activeWorktreePath();
    if (!root || !treeMode() || node.kind !== 'dir' || node.isExpanded) return;
    const store = cache();
    if (store.hasCached(root, node.path) || store.isInFlight(root, node.path)) return;
    clearHoverTimer();
    hoverTimer = setTimeout(() => {
      hoverTimer = undefined;
      if (props.session.activeWorktreePath() !== root) return;
      void store.prefetchDir(root, node.path, fetchDirectory);
    }, HOVER_PREFETCH_INTENT_MS);
  };

  const handleDirFocusPrefetch = (node: FlatTreeNode): void => {
    setFocusedPath(node.path);
    const root = props.session.activeWorktreePath();
    if (!root || !treeMode() || node.kind !== 'dir' || node.isExpanded) return;
    void cache().prefetchDir(root, node.path, fetchDirectory);
  };

  const matches = createMemo((): readonly ExplorerEntry[] => {
    const query = filterText().trim().toLowerCase();
    if (!query) return [];
    const root = props.session.activeWorktreePath();
    const all =
      treeMode() && root ? cache().allCachedEntries(root) : props.session.explorerEntries();
    const out: ExplorerEntry[] = [];
    for (const entry of all) {
      if (!entry.name.toLowerCase().includes(query)) continue;
      out.push(entry);
    }
    return out;
  });

  const detectedApps = (): readonly ExternalAppEntry[] => props.session.externalApps?.() ?? [];
  const defaultAppId = (): ExternalAppId | null => props.session.defaultExternalAppId?.() ?? null;
  const defaultApp = (): ExternalAppEntry | undefined =>
    detectedApps().find((a) => a.id === defaultAppId()) ?? detectedApps()[0];
  /** The host's own file manager (File Explorer / Finder / Files), only when it was detected. */
  const fileManagerApp = (): ExternalAppEntry | undefined =>
    detectedApps().find((a) => a.id === 'file-explorer');

  const openExternalWithFeedback = async (
    relPath?: string,
    appId?: ExternalAppId,
  ): Promise<void> => {
    if (!props.session.openExternal) return;
    const opened = await props.session.openExternal(relPath, appId);
    if (!opened) {
      toast.error(t('git.explorer.openFailed'));
    }
  };

  const buildOpenMenuItems = (): readonly SplitMenuItem[] => {
    const apps = detectedApps();
    const defId = defaultAppId();
    const items: SplitMenuItem[] = [];

    const ides = apps.filter((a) => a.category === 'ide');
    for (const app of ides) {
      items.push({
        id: `app:${app.id}`,
        label: app.id === defId ? t('git.explorer.openInApp', { app: app.label }) : app.label,
        section: t('git.explorer.sectionIdes'),
        icon: appCategoryIcon(app.category),
        isDefault: app.id === defId,
      });
    }

    const explorersAndTerms = apps.filter(
      (a) => a.category === 'explorer' || a.category === 'terminal',
    );
    for (const app of explorersAndTerms) {
      items.push({
        id: `app:${app.id}`,
        label: t('git.explorer.openInApp', { app: app.label }),
        section: t('git.explorer.sectionExplorersTerminals'),
        icon: appCategoryIcon(app.category),
        isDefault: !ides.length && app.id === defId,
      });
    }

    items.push(
      {
        id: 'copy-abs',
        label: t('git.explorer.copyAbsPath'),
        section: t('git.explorer.sectionFile'),
        icon: () => <Copy class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />,
      },
      {
        id: 'copy-rel',
        label: t('git.explorer.copyRelPath'),
        section: t('git.explorer.sectionFile'),
        icon: () => <Copy class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />,
      },
      {
        id: 'toggle-wrap',
        label: t('git.explorer.wrapLines'),
        section: t('git.explorer.sectionView'),
        checked: wrapLines(),
        icon: () => <FileText class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />,
      },
    );

    return items;
  };

  const handleOpenMenuSelect = (relPath: string, itemId: string): void => {
    if (itemId.startsWith('app:')) {
      const appId = itemId.slice(4) as ExternalAppId;
      void openExternalWithFeedback(relPath, appId);
      return;
    }
    if (itemId === 'copy-abs') {
      const root = props.session.activeWorktreePath() ?? '';
      copyTextToClipboard(joinAbsolutePath(root, relPath));
      return;
    }
    if (itemId === 'copy-rel') {
      copyTextToClipboard(relPath);
      return;
    }
    if (itemId === 'toggle-wrap') {
      setWrapLines((prev) => !prev);
    }
  };

  const renderNodeRow = (
    nodeAccessor: () => FlatTreeNode,
    rowIndex: () => number,
    showParent = false,
  ): JSX.Element => {
    const isDir = () => nodeAccessor().kind === 'dir';
    const canNest = () => isDir() && treeMode() && !showParent;
    const isOpen = () => canNest() && nodeAccessor().isExpanded;
    const selected = () =>
      !isDir() &&
      normalizeDirPath(props.session.previewFile()?.relPath ?? '') === nodeAccessor().path;
    const isTabStop = () => tabStopPath() === nodeAccessor().path;
    const tooltipPath = (): string => {
      const root = props.session.activeWorktreePath() ?? '';
      return root ? joinAbsolutePath(root, nodeAccessor().path) : nodeAccessor().path;
    };

    return (
      <UnstyledButton
        variant="tree-row"
        role={showParent ? undefined : 'treeitem'}
        aria-level={showParent ? undefined : nodeAccessor().depth + 1}
        tabindex={showParent ? 0 : isTabStop() ? 0 : -1}
        data-explorer-entry={nodeAccessor().path}
        data-kind={nodeAccessor().kind}
        data-git={nodeAccessor().gitStatus}
        data-tooltip-single-line="true"
        aria-expanded={canNest() ? (isOpen() ? 'true' : 'false') : undefined}
        aria-pressed={isDir() ? undefined : selected() ? 'true' : 'false'}
        title={
          isDir() ? tooltipPath() : `${tooltipPath()} · ${formatByteSize(nodeAccessor().sizeBytes)}`
        }
        style={{
          '--ura-explorer-depth': String(showParent ? 0 : nodeAccessor().depth),
        }}
        onPointerEnter={() => handleDirHoverStart(nodeAccessor())}
        onPointerLeave={clearHoverTimer}
        onFocus={() => handleDirFocusPrefetch(nodeAccessor())}
        onKeyDown={
          showParent ? undefined : (event) => handleRowKeyDown(event, rowIndex(), nodeAccessor())
        }
        onClick={() => {
          const current = nodeAccessor();
          setFocusedPath(current.path);
          if (current.kind === 'dir') {
            if (showParent) {
              setFilterText('');
              const root = props.session.activeWorktreePath();
              if (treeMode() && root) {
                const parts = current.path.split('/');
                const chain = parts.map((_, i) => parts.slice(0, i + 1).join('/'));
                cache().expandChain(root, chain, fetchDirectory);
                scheduleWarmSubdirs(root);
                return;
              }
            }
            toggleDir(current.path);
          } else {
            openFile(current.path);
          }
        }}
      >
        <span class="ura-explorer-swap" data-nest={canNest() ? 'true' : undefined}>
          <Show when={isDir()} fallback={<FileTypeIcon path={nodeAccessor().name} />}>
            <span class="ura-explorer-swap-rest">
              <FolderTypeIcon path={nodeAccessor().name} open={isOpen()} />
            </span>
            <Show when={canNest()}>
              <span
                class="ura-explorer-swap-hover ura-explorer-chevron"
                data-open={isOpen() ? 'true' : undefined}
              >
                <ChevronRight class="size-3 shrink-0" aria-hidden="true" />
              </span>
            </Show>
          </Show>
        </span>
        <span class="ura-explorer-name">{nodeAccessor().name}</span>
        <Show when={showParent && nodeAccessor().parentPath}>
          {(dir) => <span class="ura-explorer-parent">{dir()}</span>}
        </Show>
        <Show when={nodeAccessor().gitStatus}>
          {(code) => (
            <span class="ura-explorer-flag font-code" data-git={code()}>
              {code()}
            </span>
          )}
        </Show>
        <Show when={isDir() && nodeAccessor().hasChangedDescendant}>
          <span class="ura-explorer-dot" aria-hidden="true" />
        </Show>
      </UnstyledButton>
    );
  };

  const renderToolbar = (): JSX.Element => (
    <div class="ura-explorer-toolbar shrink-0">
      <div class="ura-cmp-filter ura-explorer-filter">
        <Search class="ura-cmp-icon-sm" aria-hidden="true" />
        <UnstyledInput
          variant="filter-search"
          id={`explorer-filter-${mode()}`}
          type="search"
          aria-label={t('git.tabs.explorer')}
          placeholder={t('git.explorer.searchPlaceholder')}
          value={filterText()}
          onInput={(event) => {
            setFilterText(event.currentTarget.value);
            setSearchLimit(INITIAL_SEARCH_BATCH);
          }}
        />
        <Show when={filterText()}>
          <UnstyledButton
            variant="filter-clear"
            aria-label={t('git.explorer.clearFilter')}
            onClick={() => setFilterText('')}
          >
            <X class="ura-cmp-icon-sm" aria-hidden="true" />
          </UnstyledButton>
        </Show>
      </div>
      <Show when={!treeMode() && props.session.explorerRelPath().length > 0}>
        <IconButton
          ariaLabel={t('git.explorer.up')}
          dataTooltip={t('git.explorer.up')}
          size="xs"
          radius="row"
          icon={<ArrowUp class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
          onClick={() => {
            setSearchLimit(INITIAL_SEARCH_BATCH);
            void props.session.openExplorerDir(parentRelPath());
          }}
        />
      </Show>
      {/* In the sidebar, Collapse folders and Open in file manager sit in the drawer header
          (`ExplorerHeaderActions`), so the search row keeps only the search. */}
      <Show when={mode() !== 'sidebar' && treeMode() && expandedCount() > 0}>
        <IconButton
          ariaLabel={t('git.explorer.collapseAll')}
          dataTooltip={t('git.explorer.collapseAll')}
          size="xs"
          radius="row"
          icon={<ListCollapse class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
          onClick={() => {
            const root = props.session.activeWorktreePath();
            if (root) cache().collapseAll(root);
          }}
        />
      </Show>
      <Show
        when={mode() !== 'sidebar' && props.session.openExternal ? fileManagerApp() : undefined}
      >
        {(app) => (
          <IconButton
            ariaLabel={t('git.explorer.openInApp', { app: app().label })}
            dataTooltip={t('git.explorer.openInApp', { app: app().label })}
            size="xs"
            radius="row"
            icon={<ExternalLink class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
            onClick={() => {
              void openExternalWithFeedback(
                treeMode() ? undefined : props.session.explorerRelPath() || undefined,
                'file-explorer',
              );
            }}
          />
        )}
      </Show>
      <Show when={mode() !== 'sidebar' ? props.onOpenGit : undefined}>
        {(onOpenGit) => (
          <IconButton
            ariaLabel={t('shell.view.git')}
            dataTooltip={t('shell.view.git')}
            size="xs"
            radius="row"
            icon={<GitBranch class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
            onClick={() => onOpenGit()()}
          />
        )}
      </Show>
    </div>
  );

  const renderTreeBody = (): JSX.Element => (
    <Show
      when={filterText().trim()}
      fallback={
        <div
          role="tree"
          aria-label={t('git.tabs.explorer')}
          class="ura-explorer-virtual-track"
          ref={(el) => {
            trackEl = el;
          }}
          style={{ '--ura-explorer-track-h': `${virtualizer.getTotalSize()}px` }}
        >
          {/* Keyed by row key (the virtualizer's getItemKey), not by the item objects it rebuilds on
              every change: a row stays the same element, so it glides to its new offset and its
              chevron turns, instead of being re-created in place. */}
          <For each={virtualizer.getVirtualItems()} keyed={(item) => item.key}>
            {(virtualRow) => {
              const row = () => flatTree().rows[virtualRow().index];
              // Decided once, when the row mounts: revealed by a folder that just opened, or not.
              const enter = untrack(() => enteringIndex(row(), virtualRow().index));
              return (
                <Show when={row()}>
                  {(resolved) => (
                    <div
                      role="presentation"
                      data-index={virtualRow().index}
                      data-row-key={String(virtualRow().key)}
                      data-row-y={String(virtualRow().start)}
                      data-entering={enter !== null ? 'true' : undefined}
                      class="ura-explorer-virtual-row"
                      style={{
                        '--ura-explorer-row-y': `${virtualRow().start}px`,
                        // Read only while data-entering is set.
                        '--ura-explorer-enter-i': String(enter ?? 0),
                      }}
                      onAnimationEnd={(ev) => {
                        // Once in, never again: a later DOM move must not replay the entrance.
                        if (ev.target === ev.currentTarget) {
                          ev.currentTarget.removeAttribute('data-entering');
                        }
                      }}
                    >
                      <Show when={resolved().rowKind === 'node'}>
                        {renderNodeRow(
                          () => (resolved() as Extract<ExplorerFlatRow, { rowKind: 'node' }>).node,
                          () => virtualRow().index,
                        )}
                      </Show>
                      <Show when={resolved().rowKind === 'loading'}>
                        <span
                          class="ura-explorer-note block"
                          style={{
                            '--ura-explorer-depth': String(
                              (resolved() as Extract<ExplorerFlatRow, { rowKind: 'loading' }>)
                                .depth,
                            ),
                          }}
                        >
                          <ShimmerText active>{t('git.explorer.loadingFolder')}</ShimmerText>
                        </span>
                      </Show>
                      <Show when={resolved().rowKind === 'error'}>
                        {(() => {
                          const errRow = resolved() as Extract<
                            ExplorerFlatRow,
                            { rowKind: 'error' }
                          >;
                          return (
                            <div class="flex items-center gap-2 px-2 h-full">
                              <span class="ura-explorer-note p-0">
                                {t('git.explorer.folderFailed')}
                              </span>
                              <Show when={treeMode()}>
                                <UnstyledButton
                                  variant="tree-row"
                                  classList={{ 'ura-explorer-more': true }}
                                  onClick={() => {
                                    const root = props.session.activeWorktreePath();
                                    if (root) {
                                      void cache().fetchDir(root, errRow.dirPath, fetchDirectory, {
                                        depth: 2,
                                        force: true,
                                      });
                                    }
                                  }}
                                >
                                  {t('git.explorer.retryFolder')}
                                </UnstyledButton>
                              </Show>
                            </div>
                          );
                        })()}
                      </Show>
                      <Show when={resolved().rowKind === 'empty'}>
                        <span class="ura-explorer-note block">{t('git.explorer.empty')}</span>
                      </Show>
                    </div>
                  )}
                </Show>
              );
            }}
          </For>
        </div>
      }
    >
      <Show
        when={matches().length > 0}
        fallback={<p class="ura-explorer-note">{t('git.explorer.noMatches')}</p>}
      >
        <ul class="ura-explorer-list" data-depth={0}>
          <For each={matches().slice(0, searchLimit())}>
            {(entry, idx) => {
              const path = normalizeDirPath(entry.relPath);
              const parentIdx = path.lastIndexOf('/');
              const node: FlatTreeNode = {
                path,
                name: entry.name,
                kind: entry.isDir ? 'dir' : 'file',
                depth: 0,
                isExpanded: false,
                isLoading: false,
                hasChildren: entry.isDir,
                gitStatus: entry.isDir ? undefined : gitFlagByPath().get(path),
                sizeBytes: entry.sizeBytes,
                parentPath: parentIdx > 0 ? path.slice(0, parentIdx) : '',
                hasChangedDescendant: entry.isDir && changedDirs().has(path),
              };
              return <li class="ura-explorer-item">{renderNodeRow(() => node, idx, true)}</li>;
            }}
          </For>
          <Show when={matches().length > searchLimit()}>
            <li class="ura-explorer-item">
              <UnstyledButton
                variant="tree-row"
                classList={{ 'ura-explorer-more': true }}
                onClick={() => setSearchLimit((prev) => prev + INITIAL_SEARCH_BATCH)}
              >
                <span class="ura-explorer-chevron" />
                {t('git.explorer.loadMoreEntries', {
                  count: Math.min(INITIAL_SEARCH_BATCH, matches().length - searchLimit()),
                  remaining: matches().length - searchLimit(),
                })}
              </UnstyledButton>
            </li>
          </Show>
        </ul>
      </Show>
    </Show>
  );

  const renderTree = (): JSX.Element => (
    <div class="ura-explorer-tree flex-1 min-h-0 flex flex-col">
      {renderToolbar()}
      <Show when={!treeMode() && props.session.explorerRelPath()}>
        {(path) => <span class="ura-explorer-crumb font-code shrink-0">{path()}</span>}
      </Show>
      <SmartScrollArea
        class="flex-1 min-h-0"
        viewportRef={setScrollEl}
        watch={() => `${flatTree().rows.length}:${filterText()}:${searchLimit()}`}
      >
        {renderTreeBody()}
      </SmartScrollArea>
    </div>
  );

  const renderPreview = (): JSX.Element => (
    <Show
      when={props.session.previewFile()}
      fallback={
        <Show when={mode() === 'preview'} fallback={null}>
          <div class="flex flex-col flex-1 min-h-0 gap-3 p-3">
            <p class="m-0 text-caption text-fg-muted shrink-0">
              {t('git.explorer.selectToPreview')}
            </p>
            {renderTree()}
          </div>
        </Show>
      }
    >
      {(file) => {
        const lines = createMemo(() => file().content.split('\n'));
        const visibleLines = createMemo(() => lines().slice(0, lineLimit()));
        const visibleContent = createMemo(() => visibleLines().join('\n'));
        const isMarkdown = createMemo(() => !file().isBinary && isMarkdownFilePath(file().relPath));
        const showMarkdownPreview = createMemo(
          () => isMarkdown() && markdownViewMode() === 'preview',
        );
        const path = () => file().relPath.replaceAll('\\', '/');
        const dirPart = () => {
          const idx = path().lastIndexOf('/');
          return idx > 0 ? path().slice(0, idx + 1) : '';
        };
        const namePart = () => path().slice(dirPart().length);
        const primaryLabel = () => {
          const def = defaultApp();
          return def
            ? t('git.explorer.openInApp', { app: def.label })
            : t('git.explorer.openInDesktopApp');
        };
        const primaryIcon = () => {
          const def = defaultApp();
          return def
            ? appCategoryIcon(def.category)
            : () => <ExternalLink class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
        };
        return (
          <div data-explorer-preview={file().relPath} class="ura-explorer-preview">
            <div class="ura-explorer-preview-head">
              <div class="ura-explorer-preview-title">
                <FileTypeIcon path={namePart()} />
                <span class="ura-explorer-path font-code" title={file().relPath}>
                  <span class="ura-explorer-path-dir">{dirPart()}</span>
                  <span class="ura-explorer-path-name">{namePart()}</span>
                </span>
                <Show when={!file().isBinary}>
                  <span class="ura-explorer-meta font-ui tabular-nums">
                    {t('git.explorer.lineCount', { count: lines().length })}
                  </span>
                </Show>
                <Show when={file().truncated}>
                  <Badge tone="warning">{t('git.explorer.truncated')}</Badge>
                </Show>
              </div>
              <div class="ura-explorer-preview-actions">
                <Show when={isMarkdown()}>
                  <SegmentedControl<'preview' | 'raw'>
                    ariaLabel="Markdown view mode"
                    compact
                    options={[
                      { value: 'preview', label: 'Preview' },
                      { value: 'raw', label: 'Raw' },
                    ]}
                    value={markdownViewMode()}
                    onChange={(next) => setMarkdownViewMode(next)}
                  />
                </Show>
                <Show when={!file().isBinary && !showMarkdownPreview()}>
                  <IconButton
                    ariaLabel={t('git.explorer.wrapLines')}
                    dataTooltip={t('git.explorer.wrapLines')}
                    size="xs"
                    radius="row"
                    active={wrapLines()}
                    icon={<TextWrap class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
                    onClick={() => setWrapLines((prev) => !prev)}
                  />
                </Show>
                <IconButton
                  ariaLabel={t('git.explorer.blame')}
                  dataTooltip={t('git.explorer.blame')}
                  size="xs"
                  radius="row"
                  icon={<History class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
                  onClick={() => {
                    void props.session.loadBlame(file().relPath);
                    props.onOpenHistory?.(file().relPath);
                  }}
                />
                <SplitMenuButton
                  label={primaryLabel()}
                  textLabel={t('git.explorer.open')}
                  icon={primaryIcon()}
                  onClick={() => {
                    // Open exactly the app the label shows (the session may remember a
                    // different IDE than the engine's default).
                    void openExternalWithFeedback(file().relPath, defaultApp()?.id);
                  }}
                  menuLabel={t('git.explorer.chooseDesktopApp')}
                  items={buildOpenMenuItems()}
                  onSelect={(id) => handleOpenMenuSelect(file().relPath, id)}
                />
              </div>
            </div>

            <SmartScrollArea
              class="flex-1 min-h-0"
              watch={() => `${file().relPath}:${lineLimit()}:${markdownViewMode()}`}
            >
              <Show
                when={!file().isBinary}
                fallback={
                  <p class="ura-explorer-note ura-explorer-binary">
                    {t('git.explorer.binaryFile')}
                  </p>
                }
              >
                <Show
                  when={showMarkdownPreview()}
                  fallback={
                    <>
                      <PierreFileView
                        name={file().relPath}
                        contents={visibleContent()}
                        wrap={wrapLines()}
                      />
                      <Show when={lines().length > visibleLines().length}>
                        <div class="ura-explorer-more-lines">
                          <Button
                            size="xs"
                            variant="secondary"
                            onClick={() => setLineLimit((prev) => prev + INITIAL_LINE_BATCH)}
                          >
                            {t('git.explorer.loadMoreLines', {
                              count: Math.min(
                                INITIAL_LINE_BATCH,
                                lines().length - visibleLines().length,
                              ),
                              remaining: lines().length - visibleLines().length,
                            })}
                          </Button>
                        </div>
                      </Show>
                    </>
                  }
                >
                  <div class="ura-explorer-markdown" data-explorer-markdown-preview="true">
                    <MarkdownStream content={file().content} isStreaming={false} />
                  </div>
                </Show>
              </Show>
            </SmartScrollArea>
          </div>
        );
      }}
    </Show>
  );

  return (
    <div
      data-file-explorer-pane="true"
      data-explorer-mode={mode()}
      class="ura-explorer h-full flex-1 min-h-0 flex flex-col"
    >
      <Show
        when={props.session.activeWorktreePath()}
        fallback={
          <EmptyState
            icon={<Folder class="stroke-icon w-5 h-5" />}
            title={t('explorer.emptyTitle')}
            description={t('git.project.empty')}
          />
        }
      >
        <Show
          when={mode() === 'preview'}
          fallback={
            <Show
              when={mode() === 'combined'}
              fallback={
                <div
                  class={
                    mode() === 'sidebar'
                      ? 'flex-1 min-h-0 flex flex-col px-3 pb-3'
                      : 'flex-1 min-h-0 flex flex-col p-2'
                  }
                >
                  {renderTree()}
                </div>
              }
            >
              <div class="flex-1 min-h-0 flex flex-col gap-3 p-2">
                {renderTree()}
                {renderPreview()}
              </div>
            </Show>
          }
        >
          {renderPreview()}
        </Show>
      </Show>
    </div>
  );
}
