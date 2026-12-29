import type { JSX } from '@solidjs/web';
import { Dynamic } from '@solidjs/web';
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  onCleanup,
  Show,
} from 'solid-js';
import { cn } from '../../lib/cn';
import { GitBranch } from '../icon';
import { GlassPopover } from '../overlay/GlassPopover';

export interface CommitGraphItem {
  readonly id: string;
  readonly shortId: string;
  readonly title: string;
  readonly author: string;
  readonly timeLabel: string;
  readonly parents?: readonly string[];
  readonly refs?: readonly string[];
  readonly badge?: string;
  readonly tone?: 'neutral' | 'accent' | 'info' | 'success' | 'warning' | 'error';
  /** Optional preferred lane index (0 = primary accent, 1 = blue/green branch/worktree lane). */
  readonly laneHint?: number;
  /** Optional diff summary stats shown in inline two-line commit rows. */
  readonly filesChanged?: number;
  readonly additions?: number;
  readonly deletions?: number;
}

export interface CommitGraphProps {
  readonly title?: string;
  readonly subtitle?: string;
  readonly statusLabel?: string;
  readonly statusTone?: 'neutral' | 'info' | 'success' | 'warning' | 'error';
  readonly items: readonly CommitGraphItem[];
  /** Compact mode for narrow inspector cards (hides author column, tighter vertical rhythm). */
  readonly compact?: boolean;
  /** Visual variant: `'inline'` renders a borderless Apple-style chat card with two-line commit rows. */
  readonly variant?: 'default' | 'inline';
  /** Optional right-aligned header action (e.g. `Open Git` pill in inline chat blocks). */
  readonly headerAction?: JSX.Element;
  readonly onSelectCommit?: (id: string) => void;
  /** Inline rows only: put the short id at the end of the second line instead of after the refs. */
  readonly shaAtEnd?: boolean;
  /**
   * Inline rows only: one line per commit (subject and age) with no branch tag, short id or author
   * line, on shorter rows. The hover card still lists them.
   */
  readonly oneLineRows?: boolean;
  readonly footer?: JSX.Element;
  readonly class?: string;
}

interface PositionedNode {
  readonly item: CommitGraphItem;
  readonly row: number;
  readonly lane: number;
  readonly colorIndex: number;
}

interface GraphEdge {
  readonly fromLane: number;
  readonly fromRow: number;
  readonly toLane: number;
  readonly toRow: number;
  readonly colorIndex: number;
}

interface HoveredCommit {
  readonly item: CommitGraphItem;
  readonly colorIndex: number;
  readonly anchor: HTMLElement;
}

/** Hover-intent delays for the commit hover card. */
const HOVER_OPEN_MS = 320;
const HOVER_CLOSE_MS = 110;

const ROW_HEIGHT = 30;
const INLINE_ROW_HEIGHT = 48;
/** Inline rows with `oneLineRows`: subject and age only. */
const INLINE_ONE_LINE_ROW_HEIGHT = 32;
const LANE_SPACING = 14;
const LEFT_PAD = 10;
const MAX_LANES = 5;
const REMOTE_REF_PREFIXES = ['origin/', 'upstream/'] as const;

/** Longest branch tag the inline rows show before cutting it with "…". */
const INLINE_REF_MAX_CHARS = 8;

/**
 * Inline rows show the last part of a branch name (`feat/composer-redesign` → `composer…`),
 * up to {@link INLINE_REF_MAX_CHARS} characters. The full name stays in the tag's title.
 */
export function inlineRefLabel(refName: string): string {
  const parts = refName.split('/').filter(Boolean);
  const last = parts[parts.length - 1] ?? refName;
  return last.length > INLINE_REF_MAX_CHARS ? `${last.slice(0, INLINE_REF_MAX_CHARS)}…` : last;
}

function visibleCommitRefs(
  refs: readonly string[] | undefined,
  compact: boolean | undefined,
): readonly string[] {
  if (!refs || refs.length === 0) return [];
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of refs) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    unique.push(trimmed);
  }
  const deduped = unique.filter((refName) => {
    for (const prefix of REMOTE_REF_PREFIXES) {
      if (refName.startsWith(prefix) && seen.has(refName.slice(prefix.length))) {
        return false;
      }
    }
    return true;
  });
  return deduped.slice(0, compact ? 1 : 2);
}

function layoutCommitGraph(items: readonly CommitGraphItem[]): {
  readonly nodes: PositionedNode[];
  readonly edges: GraphEdge[];
  readonly laneCount: number;
} {
  const indexById = new Map<string, number>();
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (item) indexById.set(item.id, i);
  }

  const activeLanes: Array<string | null> = [];
  const laneByRow = new Map<number, number>();
  const nodes: PositionedNode[] = [];
  let maxLane = 0;

  for (let row = 0; row < items.length; row += 1) {
    const item = items[row];
    if (!item) continue;

    let lane = activeLanes.indexOf(item.id);
    if (lane === -1 && item.laneHint !== undefined) {
      const hinted = Math.min(MAX_LANES - 1, Math.max(0, Math.round(item.laneHint)));
      while (activeLanes.length <= hinted) activeLanes.push(null);
      if (activeLanes[hinted] === null) {
        lane = hinted;
        activeLanes[lane] = item.id;
      }
    }
    if (lane === -1) {
      const free = activeLanes.indexOf(null);
      if (free !== -1) {
        lane = free;
        activeLanes[lane] = item.id;
      } else if (activeLanes.length < MAX_LANES) {
        lane = activeLanes.length;
        activeLanes.push(item.id);
      } else {
        lane = MAX_LANES - 1;
        activeLanes[lane] = item.id;
      }
    }

    if (lane > maxLane) maxLane = lane;
    laneByRow.set(row, lane);
    nodes.push({ item, row, lane, colorIndex: lane % 4 });

    // Collapse any duplicate lanes waiting on this same commit.
    for (let l = 0; l < activeLanes.length; l += 1) {
      if (l !== lane && activeLanes[l] === item.id) {
        activeLanes[l] = null;
      }
    }

    const parents = (item.parents ?? []).filter((pid) => indexById.has(pid));
    if (parents.length === 0) {
      activeLanes[lane] = null;
    } else {
      const firstParent = parents[0];
      if (firstParent !== undefined) {
        const parentRow = indexById.get(firstParent);
        const parentItem = parentRow !== undefined ? items[parentRow] : undefined;
        if (
          item.laneHint !== undefined &&
          item.laneHint > 0 &&
          lane > 0 &&
          parentItem !== undefined &&
          parentItem.laneHint === undefined &&
          activeLanes[0] === null &&
          !activeLanes.includes(firstParent)
        ) {
          activeLanes[0] = firstParent;
          activeLanes[lane] = null;
        } else {
          activeLanes[lane] = firstParent;
        }
      }
      for (let p = 1; p < parents.length; p += 1) {
        const parentId = parents[p];
        if (!parentId || activeLanes.includes(parentId)) continue;
        const free = activeLanes.indexOf(null);
        if (free !== -1) {
          activeLanes[free] = parentId;
        } else if (activeLanes.length < MAX_LANES) {
          activeLanes.push(parentId);
        }
      }
    }
  }

  const edges: GraphEdge[] = [];
  for (const node of nodes) {
    const parents = node.item.parents ?? [];
    for (let p = 0; p < parents.length; p += 1) {
      const parentId = parents[p];
      if (!parentId) continue;
      const targetRow = indexById.get(parentId);
      if (targetRow === undefined) continue;
      const targetLane = laneByRow.get(targetRow) ?? node.lane;
      edges.push({
        fromLane: node.lane,
        fromRow: node.row,
        toLane: targetLane,
        toRow: targetRow,
        colorIndex: p === 0 ? node.colorIndex : targetLane % 4,
      });
    }
  }

  return { nodes, edges, laneCount: maxLane + 1 };
}

function laneX(lane: number): number {
  return LEFT_PAD + lane * LANE_SPACING;
}

function rowY(row: number, rowHeight: number): number {
  return row * rowHeight + rowHeight / 2;
}

function edgePath(edge: GraphEdge, rowHeight: number): string {
  const x1 = laneX(edge.fromLane);
  const y1 = rowY(edge.fromRow, rowHeight);
  const x2 = laneX(edge.toLane);
  const y2 = rowY(edge.toRow, rowHeight);
  if (x1 === x2) {
    return `M ${x1} ${y1} L ${x2} ${y2}`;
  }
  const midY = y1 + Math.min(rowHeight, (y2 - y1) * 0.5);
  return `M ${x1} ${y1} C ${x1} ${midY} ${x2} ${midY} ${x2} ${y2}`;
}

/**
 * @primitive CommitGraph
 * @invariants
 * - Domain-free multi-lane Bezier SVG commit graph display primitive with branch ref pills,
 *   short monospace IDs, author/time metadata, optional status header, and optional footer slot.
 * - Uses only Warm Usagi CSS variables (`--ura-*`) for lane strokes, nodes, and badges; zero raw
 *   color/px literals in JSX and zero imports from `features/*`, `adapters/*`, or domain schemas.
 * - Caps visible parallel lanes at 5 (`MAX_LANES = 5`) so wide branch topologies never crush
 *   commit subject readability; collapses remote-tracking refs (`origin/*`, `upstream/*`) when the
 *   matching local branch ref is already on the same commit, and caps visible ref pills to `1` in
 *   compact mode (`2` in full mode) while the hover card lists every ref in full.
 * - Hovering or focusing a row opens one shared commit hover card (`<GlassPopover role="tooltip" placement="left" />`,
 *   linked through the row's `aria-describedby`) after a short delay. It sits left of the row, takes the right
 *   side when the left is cramped, and drops below the row when neither side fits. Moving to another row while it
 *   is open glides the card there (`glide`) instead of jumping. Rows carry no native `title`.
 * - Rows are buttons only when `onSelectCommit` is provided. Without it, rows that have a commit still
 *   take keyboard focus (`tabindex="0"`), so the hover card can be reached without a pointer.
 * - Optional per-item `laneHint` (clamped to `0..MAX_LANES - 1`) claims that lane when it is free
 *   (`1` = the blue `--ura-status-info-fg` worktree lane); when a hinted commit's first parent is
 *   unhinted and lane 0 is free, the parent continues on lane 0 so the branch visibly merges back.
 * @consumers `ProjectTimeline`, `InspectorContent`, `ChatInlineBlocks` (`git-graph` inline block).
 */
export function CommitGraph(props: CommitGraphProps): JSX.Element {
  const isInline = () => props.variant === 'inline';
  const oneLine = () => isInline() && props.oneLineRows === true;
  const rowHeight = () =>
    oneLine() ? INLINE_ONE_LINE_ROW_HEIGHT : isInline() ? INLINE_ROW_HEIGHT : ROW_HEIGHT;
  const layout = createMemo(() => layoutCommitGraph(props.items));
  const svgWidth = () => LEFT_PAD * 2 + Math.max(0, layout().laneCount - 1) * LANE_SPACING;
  const svgHeight = () => Math.max(rowHeight(), layout().nodes.length * rowHeight());
  const inlineSubtitle = () =>
    props.subtitle ?? `${props.items.length} ${props.items.length === 1 ? 'commit' : 'commits'}`;

  /** The row the hover card describes; one card is shared by every row. */
  const [hovered, setHovered] = createSignal<HoveredCommit | null>(null);
  const [shownCommit, setShownCommit] = createSignal<HoveredCommit | null>(null);
  const hoverCardId = `ura-cg-hover-${createUniqueId()}`;
  let openTimer: ReturnType<typeof setTimeout> | undefined;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  const clearTimers = (): void => {
    if (openTimer !== undefined) clearTimeout(openTimer);
    if (closeTimer !== undefined) clearTimeout(closeTimer);
    openTimer = undefined;
    closeTimer = undefined;
  };
  onCleanup(clearTimers);
  createEffect(hovered, (target) => {
    if (target) setShownCommit(target);
  });
  let cardRef: HTMLDivElement | undefined;
  /** The row element for a commit id; rows are rebuilt when `items` change. */
  const rowFor = (id: string): HTMLElement | undefined =>
    Array.from(cardRef?.querySelectorAll<HTMLElement>('[data-commit-id]') ?? [])
      .find((wrap) => wrap.getAttribute('data-commit-id') === id)
      ?.querySelector<HTMLElement>('.ura-cg-row') ?? undefined;
  /**
   * The card reads its commit from the current graph by id, so new `items` (a fetch, a new
   * commit) update what it shows instead of leaving an old snapshot. It closes when the commit
   * is no longer in the graph.
   */
  const liveShown = createMemo((): HoveredCommit | null => {
    const shown = shownCommit();
    if (!shown) return null;
    const node = layout().nodes.find((candidate) => candidate.item.id === shown.item.id);
    return node ? { item: node.item, colorIndex: node.colorIndex, anchor: shown.anchor } : null;
  });
  /** The row the card sits beside, found again when the old row element was replaced. */
  const liveAnchor = (): HTMLElement | undefined => {
    const shown = liveShown();
    if (!shown) return undefined;
    return shown.anchor.isConnected ? shown.anchor : (rowFor(shown.item.id) ?? shown.anchor);
  };
  /** Opens after a short pause, or at once when the card is already showing another row. */
  const hoverRow = (node: PositionedNode, anchor: HTMLElement): void => {
    clearTimers();
    // A row with no commit (uncommitted changes) has nothing to add beyond its own label.
    if (!node.item.shortId) {
      setHovered(null);
      return;
    }
    const target = { item: node.item, colorIndex: node.colorIndex, anchor };
    if (hovered()) {
      setHovered(target);
      return;
    }
    openTimer = setTimeout(() => {
      openTimer = undefined;
      setHovered(target);
    }, HOVER_OPEN_MS);
  };
  const leaveRow = (): void => {
    clearTimers();
    closeTimer = setTimeout(() => {
      closeTimer = undefined;
      setHovered(null);
    }, HOVER_CLOSE_MS);
  };
  const closeCard = (): void => {
    clearTimers();
    setHovered(null);
  };
  createEffect(
    () => {
      const open = hovered();
      return open !== null && !layout().nodes.some((node) => node.item.id === open.item.id);
    },
    (gone) => {
      if (gone) closeCard();
    },
  );

  return (
    <div
      ref={cardRef}
      class={cn('ura-cg-card', props.class)}
      data-compact={props.compact ? 'true' : 'false'}
      data-variant={props.variant ?? 'default'}
      data-one-line={oneLine() ? 'true' : undefined}
    >
      <Show when={props.title || props.statusLabel || props.headerAction}>
        <div class="ura-cg-header">
          <div class="ura-cg-title-group">
            <Show when={isInline()}>
              <span class="ura-cg-icon-well" aria-hidden="true">
                <GitBranch class="w-4 h-4 stroke-icon" />
              </span>
            </Show>
            <div class="ura-cg-title-stack">
              <Show when={props.title}>
                {(title) => <span class="ura-cg-title">{title()}</span>}
              </Show>
              <Show when={isInline() ? inlineSubtitle() : props.subtitle}>
                {(sub) => <span class="ura-cg-subtitle">{sub()}</span>}
              </Show>
            </div>
          </div>
          <Show when={props.statusLabel || props.headerAction}>
            <div class="ura-cg-header-action">
              <Show when={props.statusLabel}>
                {(status) => (
                  <span class="ura-cg-status" data-tone={props.statusTone ?? 'success'}>
                    <span class="ura-cg-status-dot" aria-hidden="true" />
                    <span>{status()}</span>
                  </span>
                )}
              </Show>
              {props.headerAction}
            </div>
          </Show>
        </div>
      </Show>

      <div class="ura-cg-body" style={{ '--ura-cg-gutter': `${svgWidth() + 10}px` }}>
        <svg
          class="ura-cg-svg"
          width={svgWidth()}
          height={svgHeight()}
          viewBox={`0 0 ${svgWidth()} ${svgHeight()}`}
          fill="none"
          aria-hidden="true"
        >
          <For each={layout().edges}>
            {(edge) => (
              <path
                d={edgePath(edge, rowHeight())}
                class="ura-cg-edge"
                data-lane-color={edge.colorIndex}
                stroke-width={isInline() ? '1.75' : '1.5'}
                stroke-linecap="round"
              />
            )}
          </For>
          <For each={layout().nodes}>
            {(node) => (
              <>
                <Show when={isInline() && node.row === 0}>
                  <circle
                    cx={laneX(node.lane)}
                    cy={rowY(node.row, rowHeight())}
                    r={7.5}
                    class="ura-cg-node-halo"
                    data-lane-color={node.colorIndex}
                  />
                </Show>
                <circle
                  cx={laneX(node.lane)}
                  cy={rowY(node.row, rowHeight())}
                  r={node.row === 0 ? 4 : 3.25}
                  class="ura-cg-node"
                  data-lane-color={node.colorIndex}
                />
              </>
            )}
          </For>
        </svg>

        <ol class="ura-cg-list">
          <For each={layout().nodes}>
            {(node) => {
              const refs = createMemo(() => visibleCommitRefs(node.item.refs, props.compact));
              const hasDiffStats = () =>
                node.item.filesChanged !== undefined ||
                node.item.additions !== undefined ||
                node.item.deletions !== undefined;
              /** False for a one-line row (uncommitted changes), so its label centres on the dot. */
              const hasBottomLine = () =>
                !oneLine() &&
                (refs().length > 0 ||
                  Boolean(node.item.badge) ||
                  Boolean(node.item.shortId) ||
                  Boolean(node.item.author) ||
                  hasDiffStats());
              return (
                <li
                  class="ura-cg-row-wrap"
                  data-commit-id={node.item.id}
                  data-lane={String(node.lane)}
                >
                  <Dynamic
                    component={props.onSelectCommit ? 'button' : 'div'}
                    type={props.onSelectCommit ? 'button' : undefined}
                    tabindex={!props.onSelectCommit && node.item.shortId ? 0 : undefined}
                    class="ura-cg-row"
                    aria-describedby={hovered()?.item.id === node.item.id ? hoverCardId : undefined}
                    onPointerEnter={(event: PointerEvent) =>
                      hoverRow(node, event.currentTarget as HTMLElement)
                    }
                    onPointerLeave={leaveRow}
                    onFocus={(event: FocusEvent) =>
                      hoverRow(node, event.currentTarget as HTMLElement)
                    }
                    onBlur={leaveRow}
                    onClick={() => {
                      closeCard();
                      props.onSelectCommit?.(node.item.id);
                    }}
                  >
                    <Show
                      when={isInline()}
                      fallback={
                        <>
                          <span class="ura-cg-row-left">
                            <span class="ura-cg-subject" data-tone={node.item.tone}>
                              {node.item.title}
                            </span>
                            <Show when={refs().length > 0}>
                              <For each={refs()}>
                                {(refName) => (
                                  <span
                                    class="ura-cg-ref"
                                    data-lane-color={
                                      refName === 'main' || refName === 'master'
                                        ? 'main'
                                        : node.colorIndex
                                    }
                                  >
                                    {refName}
                                  </span>
                                )}
                              </For>
                            </Show>
                            <Show when={node.item.badge}>
                              {(badge) => <span class="ura-cg-badge">{badge()}</span>}
                            </Show>
                          </span>
                          <span class="ura-cg-meta">
                            <span class="ura-cg-sha">{node.item.shortId}</span>
                            <Show when={!props.compact}>
                              <span class="ura-cg-author">{node.item.author}</span>
                            </Show>
                            <Show when={node.item.timeLabel}>
                              {(time) => <span class="ura-cg-time">{time()}</span>}
                            </Show>
                          </span>
                        </>
                      }
                    >
                      <span class="ura-cg-inline-content">
                        <span class="ura-cg-inline-top">
                          <span class="ura-cg-subject" data-tone={node.item.tone}>
                            {node.item.title}
                          </span>
                          <Show when={node.item.timeLabel}>
                            {(time) => <span class="ura-cg-time">{time()}</span>}
                          </Show>
                        </span>
                        <Show when={hasBottomLine()}>
                          <span class="ura-cg-inline-bottom">
                            <span class="ura-cg-inline-refs">
                              <For each={refs()}>
                                {(refName) => (
                                  <span class="ura-cg-ref" data-lane-color={node.colorIndex}>
                                    {inlineRefLabel(refName)}
                                  </span>
                                )}
                              </For>
                              <Show when={node.item.badge}>
                                {(badge) => <span class="ura-cg-badge">{badge()}</span>}
                              </Show>
                              <Show when={!props.shaAtEnd}>
                                <span class="ura-cg-sha">{node.item.shortId}</span>
                              </Show>
                            </span>
                            <span class="ura-cg-inline-stats">
                              <Show when={props.shaAtEnd && !hasDiffStats()}>
                                <span class="ura-cg-sha">{node.item.shortId}</span>
                              </Show>
                              <Show when={!props.shaAtEnd || hasDiffStats()} fallback={null}>
                                <Show
                                  when={hasDiffStats()}
                                  fallback={
                                    <Show when={node.item.author}>
                                      {(author) => <span class="ura-cg-author">{author()}</span>}
                                    </Show>
                                  }
                                >
                                  <Show when={node.item.filesChanged !== undefined}>
                                    <span class="ura-cg-files">
                                      {`${node.item.filesChanged} ${node.item.filesChanged === 1 ? 'file' : 'files'}`}
                                    </span>
                                  </Show>
                                  <Show when={node.item.additions !== undefined}>
                                    <span class="ura-cg-stat-add">{`+${node.item.additions}`}</span>
                                  </Show>
                                  <Show when={node.item.deletions !== undefined}>
                                    <span class="ura-cg-stat-del">{`−${node.item.deletions}`}</span>
                                  </Show>
                                </Show>
                              </Show>
                            </span>
                          </span>
                        </Show>
                      </span>
                    </Show>
                  </Dynamic>
                </li>
              );
            }}
          </For>
        </ol>
      </div>

      <Show when={props.footer}>
        <div class="ura-cg-footer">{props.footer}</div>
      </Show>

      <GlassPopover
        open={hovered() !== null}
        onClose={closeCard}
        id={hoverCardId}
        role="tooltip"
        ariaLabel="Commit details"
        placement="left"
        align="start"
        padding="compact"
        glide
        anchorEl={liveAnchor}
        sideBoundaryEl={() =>
          liveAnchor()?.closest<HTMLElement>('.ura-inspector-pane') ?? undefined
        }
        onPointerEnter={clearTimers}
        onPointerLeave={leaveRow}
      >
        <Show when={liveShown()}>
          {(shown) => (
            <div
              class="ura-cg-hover"
              style={{ '--ura-cg-hover-lane': laneColorVar(shown().colorIndex, isInline()) }}
            >
              <p class="ura-cg-hover-title">{shown().item.title}</p>
              <div class="ura-cg-hover-head">
                <span class="ura-cg-hover-sha">
                  <span class="ura-cg-hover-dot" aria-hidden="true" />
                  {shown().item.shortId}
                </span>
                <Show when={shown().item.timeLabel}>
                  {(time) => <span class="ura-cg-hover-time">{time()}</span>}
                </Show>
              </div>
              <Show when={(shown().item.refs ?? []).length > 0}>
                <div class="ura-cg-hover-refs">
                  <For each={shown().item.refs ?? []}>
                    {(refName) => <span class="ura-cg-hover-ref">{refName}</span>}
                  </For>
                </div>
              </Show>
              <Show
                when={
                  shown().item.author ||
                  shown().item.filesChanged !== undefined ||
                  shown().item.additions !== undefined ||
                  shown().item.deletions !== undefined
                }
              >
                <div class="ura-cg-hover-foot">
                  <Show when={shown().item.author}>
                    {(author) => (
                      <span class="ura-cg-hover-author">
                        <span class="ura-cg-hover-avatar" aria-hidden="true">
                          {author().trim().charAt(0).toUpperCase()}
                        </span>
                        <span class="ura-cg-hover-author-name">{author()}</span>
                      </span>
                    )}
                  </Show>
                  <span class="ura-cg-hover-stats">
                    <Show when={shown().item.filesChanged !== undefined}>
                      <span>
                        {`${shown().item.filesChanged} ${shown().item.filesChanged === 1 ? 'file' : 'files'}`}
                      </span>
                    </Show>
                    <Show when={shown().item.additions !== undefined}>
                      <span class="ura-cg-stat-add">{`+${shown().item.additions}`}</span>
                    </Show>
                    <Show when={shown().item.deletions !== undefined}>
                      <span class="ura-cg-stat-del">{`−${shown().item.deletions}`}</span>
                    </Show>
                  </span>
                </div>
              </Show>
            </div>
          )}
        </Show>
      </GlassPopover>
    </div>
  );
}

/** The colour of a lane, as the graph draws it, for the hover card's accent bar and ref pills. */
function laneColorVar(colorIndex: number, inline: boolean): string {
  if (colorIndex === 0) return 'var(--ura-accent-solid)';
  if (colorIndex === 1)
    return inline ? 'var(--ura-status-success-fg)' : 'var(--ura-status-info-fg)';
  if (colorIndex === 2) return 'var(--ura-status-success-fg)';
  return 'var(--ura-fg-muted)';
}
