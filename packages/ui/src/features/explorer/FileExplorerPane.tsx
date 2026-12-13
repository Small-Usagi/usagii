import type { JSX } from '@solidjs/web';
import type {
  ExplorerEntry,
  ExternalAppCategory,
  ExternalAppEntry,
  ExternalAppId,
} from '@usagii/shared';
import { createEffect, createMemo, createSignal, For, Show, untrack } from 'solid-js';
import { Badge, Button } from '../../components/primitives';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import type { WorkspaceSession } from '../../lib/workspace-session';
import { IconButton } from '../../primitives/controls/IconButton';
import { SmartScrollArea } from '../../primitives/controls/SmartScrollArea';
import { SplitMenuButton, type SplitMenuItem } from '../../primitives/controls/SplitMenuButton';
import { UnstyledButton } from '../../primitives/controls/UnstyledButton';
import { UnstyledInput } from '../../primitives/controls/UnstyledInput';
import { EmptyState } from '../../primitives/display';
import {
  ArrowUp,
  ChevronRight,
  Code,
  Copy,
  ExternalLink,
  FileText,
  FileTypeIcon,
  Folder,
  FolderOpen,
  GitBranch,
  History,
  ListCollapse,
  Search,
  Terminal,
  TextWrap,
  X,
} from '../../primitives/icon';
import { Collapse, ShimmerText } from '../../primitives/motion';
import { toast } from '../../primitives/overlay/GlassToastHost';

const INITIAL_TREE_BATCH = 50;
const INITIAL_LINE_BATCH = 400;

/** One loaded folder of the tree. */
interface ExplorerDirState {
  readonly entries: readonly ExplorerEntry[];
  readonly loading: boolean;
  readonly failed: boolean;
}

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

/**
 * @primitive FileExplorerPane
 * @invariants
 * - Feature consumer mounted in `<SecondaryDrawerHost />` (`mode="sidebar"`) and `<RightSplitHost />` (`mode="preview"` / `'combined'`).
 * - Delegates scrolling to `<SmartScrollArea />` and external desktop-app launching to `<SplitMenuButton />` backed by dynamically probed host apps.
 * - Shows the worktree as a folder tree (folders open in place, indent guides) when the session offers `listExplorerDir`; otherwise one folder at a time, as before.
 * - Lazy-batches each folder's entries (`50`) and file preview lines (`400`) to prevent main-thread spikes on large repos or files.
 * - Tree rows and the filter are its own `.ura-explorer-*` markup; no inline styles.
 * @consumers `<SecondaryDrawerHost />`, `<RightSplitHost />`, `RightPaneRegistry`, `AppShell.tsx`
 */
export function FileExplorerPane(props: FileExplorerPaneProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [filterText, setFilterText] = createSignal('');
  const [treeLimit, setTreeLimit] = createSignal(INITIAL_TREE_BATCH);
  const [lineLimit, setLineLimit] = createSignal(INITIAL_LINE_BATCH);
  const [wrapLines, setWrapLines] = createSignal(true);

  const mode = () => props.mode ?? 'combined';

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

  // ---- Folder tree ------------------------------------------------------------------------
  // With `listExplorerDir` the pane keeps its own map of loaded folders, so several can be
  // open at once. Without it (older sessions), the root is the session's current folder and a
  // folder click drills into it, as before.
  const treeMode = (): boolean => typeof props.session.listExplorerDir === 'function';
  const [dirs, setDirs] = createSignal<ReadonlyMap<string, ExplorerDirState>>(new Map());
  const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(new Set());
  const [limits, setLimits] = createSignal<ReadonlyMap<string, number>>(new Map());

  // Bumped whenever the worktree changes, so a listing that finishes for an earlier worktree
  // can't overwrite the new tree. Folders being listed are tracked per worktree for the same reason.
  let generation = 0;
  let inFlight = new Set<string>();
  // Folders picked from a search whose parent listing hasn't settled yet (see revealInParent).
  const awaitingReveal = new Set<string>();
  const parentOf = (rel: string): string => {
    const idx = rel.lastIndexOf('/');
    return idx > 0 ? rel.slice(0, idx) : '';
  };

  /** A folder still to load: never asked for, or its last listing failed (so reopening retries). */
  const needsLoad = (relPath: string): boolean => {
    if (inFlight.has(relPath)) return false;
    const state = untrack(dirs).get(relPath);
    return state === undefined || state.failed;
  };

  const loadDir = async (relPath: string): Promise<void> => {
    const list = props.session.listExplorerDir;
    if (!list || inFlight.has(relPath)) return;
    const startedIn = generation;
    const pending = inFlight;
    pending.add(relPath);
    setDirs((prev) =>
      new Map(prev).set(relPath, {
        entries: prev.get(relPath)?.entries ?? [],
        loading: true,
        failed: false,
      }),
    );
    const entries = await list(relPath);
    pending.delete(relPath);
    if (startedIn !== generation) return;
    setDirs((prev) =>
      new Map(prev).set(relPath, {
        entries: entries ?? prev.get(relPath)?.entries ?? [],
        loading: false,
        failed: entries === null,
      }),
    );
    // A folder waiting to be revealed in this one is placed against the listing that just landed.
    // Signal writes land at the next flush, so the fresh entries are passed in directly.
    if (entries) {
      for (const rel of [...awaitingReveal])
        if (parentOf(rel) === relPath) revealInParent(rel, entries);
    }
  };

  createEffect(
    () => props.session.activeWorktreePath(),
    (root) => {
      generation += 1;
      inFlight = new Set<string>();
      awaitingReveal.clear();
      setDirs(new Map());
      setExpanded(new Set<string>());
      setLimits(new Map());
      if (root && treeMode()) void loadDir('');
    },
  );

  // Opening a file (from chat, the kit or a search) opens the folders above it in the tree.
  createEffect(
    () => props.session.previewFile()?.relPath.replaceAll('\\', '/'),
    (rel) => {
      if (!rel || !treeMode()) return;
      const parts = rel.split('/');
      parts.pop();
      const ancestors = parts.map((_, i) => parts.slice(0, i + 1).join('/'));
      if (ancestors.length === 0) return;
      setExpanded((prev) => {
        const next = new Set(prev);
        for (const dir of ancestors) next.add(dir);
        return next;
      });
      for (const dir of ancestors) if (needsLoad(dir)) void loadDir(dir);
    },
  );

  const dirState = (dir: string): ExplorerDirState | undefined =>
    dir === '' && !treeMode()
      ? { entries: props.session.explorerEntries(), loading: false, failed: false }
      : dirs().get(dir);

  const toggleDir = (rel: string): void => {
    if (!treeMode()) {
      setTreeLimit(INITIAL_TREE_BATCH);
      void props.session.openExplorerDir(rel);
      return;
    }
    const open = untrack(expanded).has(rel);
    setExpanded((prev) => {
      const next = new Set(prev);
      if (open) next.delete(rel);
      else next.add(rel);
      return next;
    });
    // Reopening a folder lists it again, so files made outside the pane since show up. The old
    // entries stay on screen while the new listing loads.
    if (!open && !inFlight.has(rel)) void loadDir(rel);
  };

  /**
   * Raises a folder's shown-entry limit so its child `rel` is within it. While the parent is still
   * listing (or the child isn't in it yet), `rel` waits and is placed again when that listing lands,
   * since a refresh can move it past the limit worked out from the old entries.
   */
  const revealInParent = (rel: string, settled?: readonly ExplorerEntry[]): void => {
    const parentDir = parentOf(rel);
    const at = (settled ?? untrack(dirs).get(parentDir)?.entries)?.findIndex(
      (entry) => entry.relPath.replaceAll('\\', '/') === rel,
    );
    // A parent that is listing, or whose last listing failed and is about to be retried, may move
    // the child, so the reveal waits for that listing to land.
    const settledNow =
      at !== undefined && at >= 0 && !needsLoad(parentDir) && !inFlight.has(parentDir);
    if (settled || settledNow) awaitingReveal.delete(rel);
    else awaitingReveal.add(rel);
    if (at === undefined || at < 0) return;
    const needed = Math.ceil((at + 1) / INITIAL_TREE_BATCH) * INITIAL_TREE_BATCH;
    setLimits((prev) => {
      const current = prev.get(parentDir) ?? INITIAL_TREE_BATCH;
      return needed > current ? new Map(prev).set(parentDir, needed) : prev;
    });
  };

  const openFile = (relPath: string): void => {
    setLineLimit(INITIAL_LINE_BATCH);
    void props.session.openExplorerFile(relPath);
    props.onSelectFile?.(relPath);
  };

  const matches = createMemo((): readonly ExplorerEntry[] => {
    const query = filterText().trim().toLowerCase();
    if (!query) return [];
    const all = treeMode()
      ? [...dirs().values()].flatMap((dir) => dir.entries)
      : props.session.explorerEntries();
    const seen = new Set<string>();
    const out: ExplorerEntry[] = [];
    for (const entry of all) {
      if (seen.has(entry.relPath) || !entry.name.toLowerCase().includes(query)) continue;
      seen.add(entry.relPath);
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

  const TreeRow = (rowProps: {
    readonly entry: ExplorerEntry;
    readonly depth: number;
    readonly showParent?: boolean;
  }): JSX.Element => {
    const rel = rowProps.entry.relPath.replaceAll('\\', '/');
    const isDir = rowProps.entry.isDir;
    const canNest = () => isDir && treeMode() && !rowProps.showParent;
    const isOpen = () => canNest() && expanded().has(rel);
    const selected = () =>
      !isDir && props.session.previewFile()?.relPath === rowProps.entry.relPath;
    const flag = () => (isDir ? undefined : gitFlagByPath().get(rel));
    const parent = () => {
      const idx = rel.lastIndexOf('/');
      return idx > 0 ? rel.slice(0, idx) : '';
    };
    return (
      <li class="ura-explorer-item">
        <UnstyledButton
          variant="tree-row"
          data-explorer-entry={rowProps.entry.relPath}
          data-kind={isDir ? 'dir' : 'file'}
          data-git={flag()}
          aria-expanded={canNest() ? (isOpen() ? 'true' : 'false') : undefined}
          aria-pressed={isDir ? undefined : selected() ? 'true' : 'false'}
          title={
            isDir
              ? rowProps.entry.relPath
              : `${rowProps.entry.relPath} · ${formatByteSize(rowProps.entry.sizeBytes)}`
          }
          onClick={() => {
            if (isDir) {
              if (rowProps.showParent) {
                setFilterText('');
                if (treeMode()) {
                  // Open the folder and every folder above it, so the picked folder is in view.
                  const parts = rel.split('/');
                  const chain = parts.map((_, i) => parts.slice(0, i + 1).join('/'));
                  setExpanded((prev) => {
                    const next = new Set(prev);
                    for (const dir of chain) next.add(dir);
                    return next;
                  });
                  for (const dir of chain) revealInParent(dir);
                  for (const dir of chain) if (needsLoad(dir)) void loadDir(dir);
                  return;
                }
              }
              toggleDir(rel);
            } else {
              openFile(rowProps.entry.relPath);
            }
          }}
        >
          <span class="ura-explorer-swap" data-nest={isDir && canNest() ? 'true' : undefined}>
            <Show when={isDir} fallback={<FileTypeIcon path={rowProps.entry.name} />}>
              {/* A folder's icon turns into its open/close arrow while the row is hovered or focused. */}
              <span class="ura-explorer-swap-rest">
                <Show
                  when={isOpen()}
                  fallback={
                    <Folder
                      class="ura-explorer-folder-icon stroke-icon size-3.5 shrink-0"
                      aria-hidden="true"
                    />
                  }
                >
                  <FolderOpen
                    class="ura-explorer-folder-icon stroke-icon size-3.5 shrink-0"
                    aria-hidden="true"
                  />
                </Show>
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
          <span class="ura-explorer-name">{rowProps.entry.name}</span>
          <Show when={rowProps.showParent && parent()}>
            {(dir) => <span class="ura-explorer-parent">{dir()}</span>}
          </Show>
          <Show when={flag()}>
            {(code) => (
              <span class="ura-explorer-flag font-code" data-git={code()}>
                {code()}
              </span>
            )}
          </Show>
          <Show when={isDir && changedDirs().has(rel)}>
            <span class="ura-explorer-dot" aria-hidden="true" />
          </Show>
        </UnstyledButton>
        <Show when={canNest()}>
          <Collapse open={isOpen()} lazy>
            <TreeRows dir={rel} depth={rowProps.depth + 1} />
          </Collapse>
        </Show>
      </li>
    );
  };

  const TreeRows = (listProps: { readonly dir: string; readonly depth: number }): JSX.Element => {
    const state = () => dirState(listProps.dir);
    const limit = () =>
      listProps.dir === '' && !treeMode()
        ? treeLimit()
        : (limits().get(listProps.dir) ?? INITIAL_TREE_BATCH);
    const shown = () => (state()?.entries ?? []).slice(0, limit());
    const remaining = () => (state()?.entries.length ?? 0) - shown().length;
    return (
      <ul class="ura-explorer-list" data-depth={listProps.depth}>
        <For each={shown()}>{(entry) => <TreeRow entry={entry} depth={listProps.depth} />}</For>
        <Show when={state()?.loading && (state()?.entries.length ?? 0) === 0}>
          <li class="ura-explorer-note">
            <ShimmerText active>{t('git.explorer.loadingFolder')}</ShimmerText>
          </li>
        </Show>
        <Show when={state()?.failed}>
          <li class="ura-explorer-note">{t('git.explorer.folderFailed')}</li>
          <Show when={treeMode()}>
            <li class="ura-explorer-item">
              <UnstyledButton
                variant="tree-row"
                classList={{ 'ura-explorer-more': true }}
                onClick={() => void loadDir(listProps.dir)}
              >
                <span class="ura-explorer-chevron" />
                {t('git.explorer.retryFolder')}
              </UnstyledButton>
            </li>
          </Show>
        </Show>
        <Show
          when={
            state() !== undefined &&
            !state()?.loading &&
            !state()?.failed &&
            (state()?.entries.length ?? 0) === 0
          }
        >
          <li class="ura-explorer-note">{t('git.explorer.empty')}</li>
        </Show>
        <Show when={remaining() > 0}>
          <li class="ura-explorer-item">
            <UnstyledButton
              variant="tree-row"
              classList={{ 'ura-explorer-more': true }}
              onClick={() => {
                if (listProps.dir === '' && !treeMode()) {
                  setTreeLimit((prev) => prev + INITIAL_TREE_BATCH);
                  return;
                }
                setLimits((prev) => new Map(prev).set(listProps.dir, limit() + INITIAL_TREE_BATCH));
              }}
            >
              <span class="ura-explorer-chevron" />
              {t('git.explorer.loadMoreEntries', {
                count: Math.min(INITIAL_TREE_BATCH, remaining()),
                remaining: remaining(),
              })}
            </UnstyledButton>
          </li>
        </Show>
      </ul>
    );
  };

  const renderTree = (): JSX.Element => (
    <div class="ura-explorer-tree">
      <div class="ura-explorer-toolbar">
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
              setTreeLimit(INITIAL_TREE_BATCH);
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
              setTreeLimit(INITIAL_TREE_BATCH);
              void props.session.openExplorerDir(parentRelPath());
            }}
          />
        </Show>
        <Show when={treeMode() && expanded().size > 0}>
          <IconButton
            ariaLabel={t('git.explorer.collapseAll')}
            dataTooltip={t('git.explorer.collapseAll')}
            size="xs"
            radius="row"
            icon={<ListCollapse class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
            onClick={() => setExpanded(new Set<string>())}
          />
        </Show>
        <Show when={props.session.openExternal ? fileManagerApp() : undefined}>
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

      <Show when={!treeMode() && props.session.explorerRelPath()}>
        {(path) => <span class="ura-explorer-crumb font-code">{path()}</span>}
      </Show>

      <Show when={filterText().trim()} fallback={<TreeRows dir="" depth={0} />}>
        <Show
          when={matches().length > 0}
          fallback={<p class="ura-explorer-note">{t('git.explorer.noMatches')}</p>}
        >
          <ul class="ura-explorer-list" data-depth={0}>
            <For each={matches().slice(0, treeLimit())}>
              {(entry) => <TreeRow entry={entry} depth={0} showParent />}
            </For>
            <Show when={matches().length > treeLimit()}>
              <li class="ura-explorer-item">
                <UnstyledButton
                  variant="tree-row"
                  classList={{ 'ura-explorer-more': true }}
                  onClick={() => setTreeLimit((prev) => prev + INITIAL_TREE_BATCH)}
                >
                  <span class="ura-explorer-chevron" />
                  {t('git.explorer.loadMoreEntries', {
                    count: Math.min(INITIAL_TREE_BATCH, matches().length - treeLimit()),
                    remaining: matches().length - treeLimit(),
                  })}
                </UnstyledButton>
              </li>
            </Show>
          </ul>
        </Show>
      </Show>
    </div>
  );

  const renderPreview = (): JSX.Element => (
    <Show
      when={props.session.previewFile()}
      fallback={
        <Show when={mode() === 'preview'} fallback={null}>
          <div class="flex flex-col gap-3 p-3">
            <p class="m-0 text-caption text-fg-muted">{t('git.explorer.selectToPreview')}</p>
            {renderTree()}
          </div>
        </Show>
      }
    >
      {(file) => {
        const lines = createMemo(() => file().content.split('\n'));
        const visibleLines = createMemo(() => lines().slice(0, lineLimit()));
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
                  <span class="ura-explorer-meta font-code">
                    {t('git.explorer.lineCount', { count: lines().length })}
                  </span>
                </Show>
                <Show when={file().truncated}>
                  <Badge tone="warning">{t('git.explorer.truncated')}</Badge>
                </Show>
              </div>
              <div class="ura-explorer-preview-actions">
                <Show when={!file().isBinary}>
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
              watch={() => `${file().relPath}:${lineLimit()}`}
            >
              <Show
                when={!file().isBinary}
                fallback={
                  <p class="ura-explorer-note ura-explorer-binary">
                    {t('git.explorer.binaryFile')}
                  </p>
                }
              >
                <div class="ura-explorer-code font-code" data-wrap={wrapLines() ? 'true' : 'false'}>
                  <For each={visibleLines()}>
                    {(line, index) => (
                      <div class="ura-explorer-line">
                        <span class="ura-explorer-ln" aria-hidden="true">
                          {index() + 1}
                        </span>
                        <span class="ura-explorer-lc">{line || ' '}</span>
                      </div>
                    )}
                  </For>
                </div>
                <Show when={lines().length > visibleLines().length}>
                  <div class="ura-explorer-more-lines">
                    <Button
                      size="xs"
                      variant="secondary"
                      onClick={() => setLineLimit((prev) => prev + INITIAL_LINE_BATCH)}
                    >
                      {t('git.explorer.loadMoreLines', {
                        count: Math.min(INITIAL_LINE_BATCH, lines().length - visibleLines().length),
                        remaining: lines().length - visibleLines().length,
                      })}
                    </Button>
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
      class="ura-explorer flex-1 min-h-0 flex flex-col"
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
                <SmartScrollArea class="flex-1 min-h-0" viewportClass="p-2">
                  {renderTree()}
                </SmartScrollArea>
              }
            >
              <SmartScrollArea class="flex-1 min-h-0" viewportClass="p-2">
                <div class="flex flex-col gap-3">
                  {renderTree()}
                  {renderPreview()}
                </div>
              </SmartScrollArea>
            </Show>
          }
        >
          {renderPreview()}
        </Show>
      </Show>
    </div>
  );
}
