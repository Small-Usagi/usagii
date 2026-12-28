import type { JSX } from '@solidjs/web';
import type { ThreadAttentionSummary, ThreadListItem, ThreadReviewStatus } from '@usagii/shared';
import { For, Match, Show, Switch } from 'solid-js';
import { cn } from '../../../lib/cn';
import { focusField } from '../../../lib/focus-field';
import { DisclosurePill } from '../../../primitives/controls';
import {
  AlertCircle,
  Archive,
  ArchiveRestore,
  Bot,
  CircleCheck,
  Copy,
  Ellipsis,
  Folder,
  FolderOpen,
  GitBranch,
  GitWorktree,
  MarkDone,
  MarkNotDone,
  Paperclip,
  Pencil,
  Pin,
  ProjectFolder,
  Trash2,
} from '../../../primitives/icon';
import {
  ContextMenu,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
} from '../../../primitives/overlay';
import { UNIVERSAL_BARE_INPUT_CLASS, usePrimitiveTranslate } from '../../../primitives/shared';

function formatShortRelativeTime(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const ms = ts < 1e12 ? ts * 1000 : ts;
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return 'now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d`;
  return `${Math.floor(diffDay / 7)}w`;
}

export interface ThreadRowProps {
  readonly item: ThreadListItem;
  readonly title: string;
  /** The branch the session works on, under its name; null shows the last reply's start there. */
  readonly branch: string | null;
  /** True when the session runs in its own git worktree (shows the worktree icon before the branch). */
  readonly worktree: boolean;
  /** The session's project name, shown as a small line above the title (the By date view). */
  readonly project?: string;
  /** False leaves the row out of drag and drop (the By date view, which has no folders). */
  readonly draggable?: boolean;
  /**
   * The project the session belongs to (null: none). Set on the row as `data-sb-home`, so a drag
   * can only drop it inside its own project.
   */
  readonly homeProjectId?: string | null;
  /** Folders of its own project the session can move to from its menu. */
  readonly moveTargets?: readonly ThreadMoveTarget[];
  /** Moves the session to a project (null: out of any project), and into a folder there if given. */
  readonly onMove?: (projectId: string | null, folderId?: string | null) => void;
  readonly status: ThreadReviewStatus;
  /** Pending approval or question summary shown in the hover preview popover when status is `needs_input`. */
  readonly attention?: ThreadAttentionSummary;
  /** ID of the open attention tooltip popover when it describes this row. */
  readonly attentionDescribedBy?: string;
  readonly onAttentionHoverStart?: (anchorEl: HTMLElement) => void;
  readonly onAttentionHoverEnd?: () => void;
  readonly selected: boolean;
  /** True when this session is open in another visible docked pane (secondary visual indicator). */
  readonly secondaryOpen?: boolean;
  /** Pointer-down handler for dragging this session into a workspace pane via WorkspaceDragController. */
  readonly onSessionPointerDown?: (sessionId: string, event: PointerEvent) => void;
  readonly menuOpen: boolean;
  readonly renaming: boolean;
  readonly renameDraft: string;
  readonly onSelect: () => void;
  readonly onToggleMenu: () => void;
  readonly onCloseMenu: () => void;
  readonly onPinToggle: () => void;
  readonly onArchiveToggle: () => void;
  /** Marked as done in this sidebar (listed under Done). */
  readonly done?: boolean;
  /** Shows "Attach session as context" first in the menu when given (another session is open). */
  readonly onAttach?: () => void;
  /** Shows "Mark as done" / "Mark as not done" in the menu when given. */
  readonly onDoneToggle?: () => void;
  /** Shows the destructive "Delete session" item, last in the menu, when given. */
  readonly onDelete?: () => void;
  readonly onStartRename: () => void;
  readonly onRenameDraftChange: (value: string) => void;
  readonly onCommitRename: () => void;
  readonly onCancelRename: () => void;
  /**
   * How many subagents the session spawned. Above 0 (with `onToggleSubagents`) it shows a
   * disclosure pill (chevron, robot, count) in place of the age; the host renders the nested rows
   * after this row.
   */
  readonly subagentCount?: number;
  readonly subagentsExpanded?: boolean;
  readonly onToggleSubagents?: () => void;
  /** Id of the nested subagent list, for the pill's `aria-controls`. */
  readonly subagentsRegionId?: string;
}

/** A place a session can be moved to from its ••• menu. */
export interface ThreadMoveTarget {
  readonly projectId: string | null;
  readonly label: string;
  /** A folder inside `projectId` to move into; null moves out of the session's folder. */
  readonly folderId?: string | null;
}

/**
 * Single thread list item: the session name, and under it the branch (with the worktree icon for a
 * worktree session), plus inline rename, status/age indicator and context menu. The row is a drag
 * source for the sessions pane (`data-sb-drag="thread"`).
 */
export function ThreadRow(props: ThreadRowProps): JSX.Element {
  const t = usePrimitiveTranslate();
  let rowEl: HTMLLIElement | undefined;
  let menuAnchorEl: HTMLButtonElement | undefined;
  const closeMenu = (): void => props.onCloseMenu();
  const menuItem = (run: () => void) => () => {
    closeMenu();
    run();
  };

  const needsAttention = () => props.status === 'needs_input';
  const isRunning = () =>
    !needsAttention() && (props.item.activeTurnId !== null || props.status === 'running');
  const isError = () =>
    !needsAttention() &&
    !isRunning() &&
    (props.status === 'error' || props.status === 'needs_review');
  const isCompleted = () => !needsAttention() && !isRunning() && props.status === 'completed';
  const relativeAge = () => formatShortRelativeTime(props.item.updatedAt);
  const showsSubagents = () => (props.subagentCount ?? 0) > 0 && Boolean(props.onToggleSubagents);
  const triggerAttentionPreview = (): void => {
    if (needsAttention() && props.attention && rowEl) props.onAttentionHoverStart?.(rowEl);
  };

  return (
    // A list item holding two sibling buttons (open thread, ••• menu): an ARIA option may not
    // contain interactive content, so the row is a plain <li>, not role="option".
    <li
      ref={(el) => {
        rowEl = el;
      }}
      data-flip-item
      data-sb-drag={props.draggable === false ? undefined : 'thread'}
      data-sb-id={props.item.threadId}
      data-sb-home={props.homeProjectId === undefined ? undefined : (props.homeProjectId ?? '')}
      data-sb-label={props.title}
      data-two-line="true"
      data-three-line={props.project ? 'true' : undefined}
      data-status={props.status}
      data-menu-open={props.menuOpen ? 'true' : undefined}
      data-done={props.done ? 'true' : undefined}
      data-open-secondary={props.secondaryOpen ? 'true' : undefined}
      class={cn('ura-thread-row', {
        'is-selected': props.selected,
        'is-open-secondary': Boolean(props.secondaryOpen && !props.selected),
      })}
      onPointerEnter={() => triggerAttentionPreview()}
      onPointerLeave={() => {
        if (needsAttention()) props.onAttentionHoverEnd?.();
      }}
      onFocusIn={() => triggerAttentionPreview()}
      onFocusOut={(ev) => {
        if (needsAttention() && !ev.currentTarget.contains(ev.relatedTarget as Node | null)) {
          props.onAttentionHoverEnd?.();
        }
      }}
      onContextMenu={(ev) => {
        if (props.renaming) return;
        ev.preventDefault();
        if (!props.menuOpen) props.onToggleMenu();
      }}
    >
      <Show
        when={props.renaming}
        fallback={
          <button
            type="button"
            aria-current={props.selected ? 'true' : undefined}
            aria-describedby={props.attentionDescribedBy}
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              props.onSessionPointerDown?.(props.item.threadId, event);
            }}
            onClick={() => props.onSelect()}
            class="ura-thread-row-main"
          >
            <span class="ura-thread-row-text">
              <Show when={props.project}>
                {(project) => <span class="ura-thread-row-project truncate">{project()}</span>}
              </Show>
              <span
                class={cn('ura-thread-row-title font-label', {
                  'text-fg-primary': props.selected,
                  'text-fg-secondary': !props.selected,
                })}
              >
                <span class="truncate">{props.title}</span>
                <Show when={props.item.automated}>
                  <span class="ura-thread-row-auto" title={t('automation.badgeTitle')}>
                    {t('automation.badge')}
                  </span>
                </Show>
              </span>
              <Show when={props.branch}>
                {(branch) => (
                  <span class="ura-thread-row-meta">
                    <Show
                      when={props.worktree}
                      fallback={
                        <GitBranch class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />
                      }
                    >
                      <span
                        role="img"
                        aria-label={t('chat.threads.worktree')}
                        title={t('chat.threads.worktree')}
                        class="inline-flex shrink-0 text-status-info-fg"
                      >
                        <GitWorktree class="stroke-icon w-3 h-3" aria-hidden="true" />
                      </span>
                    </Show>
                    <span class="truncate">{branch()}</span>
                  </span>
                )}
              </Show>
              {/* Every row has a line under its name: the branch, or else the last reply's start. */}
              <Show when={!props.branch}>
                <span
                  class="ura-thread-row-meta ura-thread-row-preview"
                  data-empty={props.item.lastReply ? undefined : 'true'}
                >
                  <span class="ura-thread-row-preview-text">
                    {props.item.lastReply ?? t('chat.threads.noReplyYet')}
                  </span>
                </span>
              </Show>
            </span>
          </button>
        }
      >
        <div class="ura-thread-row-rename">
          <input
            type="text"
            value={props.renameDraft}
            aria-label={t('chat.threads.rename')}
            ref={focusField}
            onClick={(ev) => ev.stopPropagation()}
            onInput={(ev) => props.onRenameDraftChange(ev.currentTarget.value)}
            onBlur={() => props.onCommitRename()}
            onKeyDown={(ev) => {
              ev.stopPropagation();
              if (ev.key === 'Enter') {
                ev.preventDefault();
                props.onCommitRename();
              } else if (ev.key === 'Escape') {
                ev.preventDefault();
                props.onCancelRename();
              }
            }}
            class={`${UNIVERSAL_BARE_INPUT_CLASS} w-full text-caption text-fg-primary font-label`}
          />
        </div>
      </Show>
      <div class="ura-thread-row-trail">
        <Show when={showsSubagents()}>
          <DisclosurePill
            class="ura-thread-subagents-pill"
            expanded={props.subagentsExpanded ?? false}
            onToggle={() => props.onToggleSubagents?.()}
            controls={props.subagentsRegionId}
            label={t(
              props.subagentsExpanded ? 'chat.threads.subagentsHide' : 'chat.threads.subagentsShow',
              { count: String(props.subagentCount ?? 0) },
            )}
          >
            <Bot class="stroke-icon ura-disclosure-pill-icon" aria-hidden="true" />
            <span class="ura-disclosure-pill-count">{props.subagentCount}</span>
          </DisclosurePill>
        </Show>
        <span class="ura-thread-trail-slot">
          <Switch
            fallback={
              <Show when={relativeAge().length > 0 && !showsSubagents()}>
                <span class="ura-thread-age" aria-hidden="true">
                  {relativeAge()}
                </span>
              </Show>
            }
          >
            <Match when={needsAttention()}>
              <span
                class="ura-thread-status-indicator"
                data-status="needs_input"
                role="img"
                aria-label={t('chat.threads.status.attention')}
                title={t('chat.threads.status.attention')}
              >
                <span class="ura-thread-attention-pulse" aria-hidden="true" />
                <AlertCircle class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              </span>
            </Match>
            <Match when={isRunning()}>
              <span
                class="ura-thread-running-indicator"
                role="img"
                aria-label={t('chat.threads.runningBadge')}
                title={t('chat.threads.runningBadge')}
              >
                <span class="ura-thread-running-spinner" aria-hidden="true" />
              </span>
            </Match>
            <Match when={isError()}>
              <span
                class="ura-thread-status-indicator"
                data-status="error"
                role="img"
                aria-label={t('chat.threads.status.error')}
                title={t('chat.threads.status.error')}
              >
                <AlertCircle class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              </span>
            </Match>
            <Match when={isCompleted()}>
              <span
                class="ura-thread-status-indicator"
                data-status="completed"
                role="img"
                aria-label={t('chat.threads.status.completed')}
                title={t('chat.threads.status.completed')}
              >
                <CircleCheck class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              </span>
            </Match>
          </Switch>
          <Show when={props.item.archived}>
            <button
              type="button"
              aria-label={t('chat.threads.unarchive')}
              title={t('chat.threads.unarchive')}
              data-icon-size="14"
              data-sb-nodrag
              onClick={(ev) => {
                ev.stopPropagation();
                props.onArchiveToggle();
              }}
              class="ura-thread-more-btn ura-icon-pressable"
            >
              <ArchiveRestore class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            </button>
          </Show>
          <button
            ref={menuAnchorEl}
            type="button"
            aria-label={t('chat.threads.more')}
            aria-haspopup="menu"
            aria-expanded={props.menuOpen ? 'true' : 'false'}
            data-icon-size="14"
            onClick={(ev) => {
              ev.stopPropagation();
              props.onToggleMenu();
            }}
            data-sb-nodrag
            class="ura-thread-more-btn ura-icon-pressable"
          >
            <Ellipsis class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          </button>
        </span>
        <ContextMenu
          open={props.menuOpen}
          onClose={() => closeMenu()}
          ariaLabel={t('chat.threads.more')}
          anchorEl={() => menuAnchorEl}
        >
          <Show when={props.onAttach}>
            <ContextMenuItem
              icon={<Paperclip class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
              onSelect={menuItem(() => props.onAttach?.())}
            >
              {t('chat.threads.attachAsContext')}
            </ContextMenuItem>
            <ContextMenuSeparator />
          </Show>
          <ContextMenuItem
            icon={<Pin class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
            onSelect={menuItem(() => props.onPinToggle())}
          >
            {props.item.pinned ? t('chat.threads.unpin') : t('chat.threads.pin')}
          </ContextMenuItem>
          <ContextMenuItem
            icon={<Pencil class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
            onSelect={menuItem(() => props.onStartRename())}
          >
            {t('chat.threads.renameLocal')}
          </ContextMenuItem>
          <Show when={props.onDoneToggle}>
            <ContextMenuItem
              icon={
                props.done ? (
                  <MarkNotDone class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
                ) : (
                  <MarkDone class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
                )
              }
              onSelect={menuItem(() => props.onDoneToggle?.())}
            >
              {props.done ? t('chat.threads.markNotDone') : t('chat.threads.markDone')}
            </ContextMenuItem>
          </Show>
          <Show when={(props.moveTargets?.length ?? 0) > 0}>
            <ContextMenuSeparator />
            <ContextMenuSub
              menuOpen={props.menuOpen}
              label={t('chat.threads.moveTo')}
              icon={<Folder class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
            >
              <For each={props.moveTargets}>
                {(target) => (
                  <ContextMenuItem
                    icon={
                      typeof target.folderId === 'string' ? (
                        <ProjectFolder class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
                      ) : target.projectId !== null && target.folderId !== null ? (
                        <Folder class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
                      ) : (
                        <FolderOpen class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
                      )
                    }
                    onSelect={menuItem(() => props.onMove?.(target.projectId, target.folderId))}
                  >
                    {target.label}
                  </ContextMenuItem>
                )}
              </For>
            </ContextMenuSub>
          </Show>
          <ContextMenuSeparator />
          <ContextMenuItem
            icon={<Copy class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
            onSelect={menuItem(() => {
              if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
                void navigator.clipboard.writeText(props.item.threadId).catch(() => undefined);
              }
            })}
          >
            {t('chat.threads.copyId')}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem
            icon={
              props.item.archived ? (
                <ArchiveRestore class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
              ) : (
                <Archive class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
              )
            }
            onSelect={menuItem(() => props.onArchiveToggle())}
          >
            {props.item.archived ? t('chat.threads.unarchive') : t('chat.threads.archive')}
          </ContextMenuItem>
          <Show when={props.onDelete}>
            <ContextMenuItem
              danger
              icon={<Trash2 class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
              onSelect={menuItem(() => props.onDelete?.())}
            >
              {t('chat.threads.deleteSession')}
            </ContextMenuItem>
          </Show>
        </ContextMenu>
      </div>
    </li>
  );
}
