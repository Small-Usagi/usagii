import type { JSX } from '@solidjs/web';
import type { ThreadListItem, ThreadReviewStatus } from '@usagii/shared';
import { For, Show } from 'solid-js';
import { cn } from '../../../lib/cn';
import {
  Archive,
  Copy,
  Ellipsis,
  Folder,
  FolderOpen,
  GitBranch,
  GitWorktree,
  Pencil,
  Pin,
} from '../../../primitives/icon';
import { GlassPopover } from '../../../primitives/overlay';
import { UNIVERSAL_BARE_INPUT_CLASS, usePrimitiveTranslate } from '../../primitives/shared';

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
  /** The branch the session works on; the second line of the row. Null keeps the row on one line. */
  readonly branch: string | null;
  /** True when the session runs in its own git worktree (shows the worktree icon before the branch). */
  readonly worktree: boolean;
  /** Projects the session can move to from its menu; `null` is "out of any project". */
  readonly moveTargets?: readonly ThreadMoveTarget[];
  readonly onMove?: (projectId: string | null) => void;
  readonly status: ThreadReviewStatus;
  readonly selected: boolean;
  readonly menuOpen: boolean;
  readonly renaming: boolean;
  readonly renameDraft: string;
  readonly onSelect: () => void;
  readonly onToggleMenu: () => void;
  readonly onCloseMenu: () => void;
  readonly onPinToggle: () => void;
  readonly onArchiveToggle: () => void;
  readonly onStartRename: () => void;
  readonly onRenameDraftChange: (value: string) => void;
  readonly onCommitRename: () => void;
  readonly onCancelRename: () => void;
}

/** A place a session can be moved to from its ••• menu. */
export interface ThreadMoveTarget {
  readonly projectId: string | null;
  readonly label: string;
}

/**
 * Single thread list item: the session name, and under it the branch (with the worktree icon for a
 * worktree session), plus inline rename, running/age indicator and context menu. The row is a drag
 * source for the sessions pane (`data-sb-drag="thread"`).
 */
export function ThreadRow(props: ThreadRowProps): JSX.Element {
  const t = usePrimitiveTranslate();
  let menuAnchorEl: HTMLButtonElement | undefined;

  const isRunning = () => props.item.activeTurnId !== null || props.status === 'running';
  const relativeAge = () => formatShortRelativeTime(props.item.updatedAt);

  return (
    // A list item holding two sibling buttons (open thread, ••• menu): an ARIA option may not
    // contain interactive content, so the row is a plain <li>, not role="option".
    <li
      data-flip-item
      data-sb-drag="thread"
      data-sb-id={props.item.threadId}
      data-sb-label={props.title}
      data-two-line={props.branch ? 'true' : undefined}
      data-status={props.status}
      data-menu-open={props.menuOpen ? 'true' : undefined}
      class={cn('ura-thread-row', {
        'is-selected': props.selected,
      })}
    >
      <Show
        when={props.renaming}
        fallback={
          <button
            type="button"
            aria-current={props.selected ? 'true' : undefined}
            onClick={() => props.onSelect()}
            class="ura-thread-row-main"
          >
            <span class="ura-thread-row-text">
              <span
                class={cn('ura-thread-row-title truncate', {
                  'text-fg-primary font-heading': props.selected,
                  'text-fg-secondary font-label': !props.selected,
                })}
              >
                {props.title}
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
            </span>
          </button>
        }
      >
        <div class="ura-thread-row-rename">
          <input
            type="text"
            value={props.renameDraft}
            aria-label={t('chat.threads.rename')}
            autofocus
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
        <span class="ura-thread-trail-slot">
          <Show
            when={isRunning()}
            fallback={
              <Show when={relativeAge().length > 0}>
                <span class="ura-thread-age" aria-hidden="true">
                  {relativeAge()}
                </span>
              </Show>
            }
          >
            <span
              class="ura-thread-running-indicator"
              role="img"
              aria-label={t('chat.threads.runningBadge')}
              title={t('chat.threads.runningBadge')}
            >
              <span class="ura-thread-running-spinner" aria-hidden="true" />
            </span>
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
        <GlassPopover
          open={props.menuOpen}
          onClose={() => props.onCloseMenu()}
          role="menu"
          ariaLabel={t('chat.threads.more')}
          placement="down"
          align="end"
          shadow
          anchorEl={() => menuAnchorEl}
          class="ura-thread-menu p-1 flex flex-col gap-1"
        >
          <button
            type="button"
            role="menuitem"
            onClick={(ev) => {
              ev.stopPropagation();
              props.onCloseMenu();
              props.onPinToggle();
            }}
            class="ura-thread-menu-item"
          >
            <Pin class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{props.item.pinned ? t('chat.threads.unpin') : t('chat.threads.pin')}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={(ev) => {
              ev.stopPropagation();
              props.onCloseMenu();
              props.onArchiveToggle();
            }}
            class="ura-thread-menu-item"
          >
            <Archive class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
            <span>
              {props.item.archived ? t('chat.threads.unarchive') : t('chat.threads.archive')}
            </span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={(ev) => {
              ev.stopPropagation();
              props.onCloseMenu();
              props.onStartRename();
            }}
            class="ura-thread-menu-item"
          >
            <Pencil class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{t('chat.threads.renameLocal')}</span>
          </button>
          <Show when={(props.moveTargets?.length ?? 0) > 0}>
            <hr class="ura-thread-menu-sep" />
            <For each={props.moveTargets}>
              {(target) => (
                <button
                  type="button"
                  role="menuitem"
                  onClick={(ev) => {
                    ev.stopPropagation();
                    props.onCloseMenu();
                    props.onMove?.(target.projectId);
                  }}
                  class="ura-thread-menu-item"
                >
                  <Show
                    when={target.projectId !== null}
                    fallback={
                      <FolderOpen class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
                    }
                  >
                    <Folder class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
                  </Show>
                  <span class="truncate">{target.label}</span>
                </button>
              )}
            </For>
            <hr class="ura-thread-menu-sep" />
          </Show>
          <button
            type="button"
            role="menuitem"
            onClick={(ev) => {
              ev.stopPropagation();
              props.onCloseMenu();
              if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
                void navigator.clipboard.writeText(props.item.threadId).catch(() => undefined);
              }
            }}
            class="ura-thread-menu-item"
          >
            <Copy class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{t('chat.threads.copyId')}</span>
          </button>
        </GlassPopover>
      </div>
    </li>
  );
}
