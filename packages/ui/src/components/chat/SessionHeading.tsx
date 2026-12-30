import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, flush, Show } from 'solid-js';
import type { ChatProject } from '../../lib/chat-project';
import type { ChatSession } from '../../lib/chat-session';
import { focusField } from '../../lib/focus-field';
import { reloadThreadDoneMap, threadDoneMap, toggleThreadDone } from '../../lib/thread-done';
import { setThreadTitleOverride } from '../../lib/thread-titles';
import type { WorkspaceSession } from '../../lib/workspace-session';
import { TitleInput } from '../../primitives/form';
import {
  Archive,
  ArchiveRestore,
  CircleCheck,
  Copy,
  Ellipsis,
  GitBranch,
  MarkDone,
  MarkNotDone,
  Pencil,
  Pin,
  Trash2,
} from '../../primitives/icon';
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from '../../primitives/overlay';
import { usePrimitiveTranslate } from '../../primitives/shared';
import { SessionBranchSwitcher } from './SessionBranchSwitcher';

export interface SessionHeadingProps {
  readonly session: ChatSession;
  readonly workspaceSession?: WorkspaceSession;
  /** Project and folder the open chat runs in; the side panels may be showing another one. */
  readonly chatHome?: ReturnType<ChatProject['home']>;
  readonly sessionTitle?: string;
  readonly onOpenGit?: () => void;
  readonly onDeleteThread?: (threadId: string, projectId: string | null, title: string) => void;
  readonly headerTrailing?: JSX.Element;
}

const MENU_ICON = 'stroke-icon w-4 h-4 shrink-0';
const STATUS_ICON = 'stroke-icon w-3.5 h-3.5 shrink-0';

/**
 * Session heading for the main chat workspace:
 * - Row 1: optional archived / done status icons to the left of the session title, which is a
 *   `TitleInput` that saves on Enter or when the caret leaves and goes back on Escape,
 *   and a `•••` context menu button right beside the title.
 * - Row 2 (below the title, when a project is active): `{project name} / {branch name}` with
 *   muted project + separator and a clickable UI-font branch switcher. The switcher shows only while
 *   the workspace is on the chat's own checkout, so it can never switch another project's branch. A
 *   new-session draft shows the project alone: its branch is picked under the composer.
 */
export function SessionHeading(props: SessionHeadingProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [menuOpen, setMenuOpen] = createSignal(false);
  /** What is being typed, for the session it was typed in: a switch must not rename the next one. */
  const [draft, setDraft] = createSignal<{ readonly id: string; readonly text: string } | null>(
    null,
  );
  let titleField: HTMLInputElement | undefined;
  let moreBtnEl: HTMLButtonElement | undefined;

  createEffect(
    () => undefined,
    () => {
      reloadThreadDoneMap();
    },
  );

  createEffect(
    () => props.session.activeThreadId(),
    () => {
      setMenuOpen(false);
      setDraft(null);
    },
  );

  const activeThreadId = (): string | null => props.session.activeThreadId();
  const listedThread = () => {
    const id = activeThreadId();
    if (!id) return null;
    return props.session.threads().find((item) => item.threadId === id) ?? null;
  };
  const activeThread = () => props.session.activeThread();
  const hasThread = (): boolean => activeThreadId() !== null;

  const displayTitle = (): string =>
    props.sessionTitle?.trim() || activeThread()?.title?.trim() || t('shell.view.chat');

  // The list follows the sidebar's filter, so an archived chat can be open without being listed.
  const isArchived = (): boolean => Boolean(listedThread()?.archived ?? activeThread()?.archived);
  const isPinned = (): boolean => Boolean(listedThread()?.pinned ?? activeThread()?.pinned);
  const isDone = (): boolean => {
    const id = activeThreadId();
    return id ? Boolean(threadDoneMap()[id]) : false;
  };

  const canDelete = (): boolean => {
    const id = activeThreadId();
    if (!id || !props.onDeleteThread) return false;
    const listed = listedThread();
    if (listed && listed.activeTurnId !== null) return false;
    const active = activeThread();
    if (active?.turns.some((turn) => turn.status === 'open')) {
      return false;
    }
    return true;
  };

  const activeProject = () => {
    const projects = props.workspaceSession?.projects() ?? [];
    if (activeThreadId() === null) {
      const draftProjectId = props.session.newSessionProjectId?.() ?? null;
      return projects.find((p) => p.projectId === draftProjectId) ?? null;
    }
    const root = props.chatHome?.project;
    return projects.find((p) => p.rootPath === root) ?? null;
  };

  const currentBranch = (): string | null => props.workspaceSession?.gitStatus()?.branch ?? null;

  const shownBranch = (): string | null => {
    const project = activeProject();
    const workspace = props.workspaceSession;
    if (!project || !workspace || !hasThread()) return null;
    if (
      workspace.activeProjectId() !== project.projectId ||
      workspace.activeWorktreePath() !== props.chatHome?.folder
    ) {
      return null;
    }
    return currentBranch() || workspace.gitStatus()?.headOid?.slice(0, 7) || null;
  };

  const startRename = (): void => {
    setMenuOpen(false);
    if (titleField) focusField(titleField);
  };

  const saveTitle = (): void => {
    const typed = draft();
    if (!typed) return;
    setDraft(null);
    const next = typed.text.trim();
    if (!next || typed.id !== activeThreadId() || next === displayTitle()) return;
    if (props.session.renameThread) {
      void props.session.renameThread(typed.id, next);
    } else {
      setThreadTitleOverride(typed.id, next);
    }
  };

  return (
    <div class="ura-session-heading">
      <div class="ura-session-heading-main">
        <div class="ura-session-heading-title-row">
          <Show when={hasThread() && (isArchived() || isDone())}>
            <span class="ura-session-heading-status">
              <Show when={isArchived()}>
                <span
                  role="img"
                  data-session-status="archived"
                  data-tooltip={t('chat.threads.archivedBadge')}
                  aria-label={t('chat.threads.archivedBadge')}
                  class="ura-session-heading-status-icon is-archived"
                >
                  <Archive class={STATUS_ICON} aria-hidden="true" />
                </span>
              </Show>
              <Show when={isDone()}>
                <span
                  role="img"
                  data-session-status="done"
                  data-tooltip={t('chat.threads.done')}
                  aria-label={t('chat.threads.done')}
                  class="ura-session-heading-status-icon is-done"
                >
                  <CircleCheck class={STATUS_ICON} aria-hidden="true" />
                </span>
              </Show>
            </span>
          </Show>

          <Show
            when={activeThreadId()}
            fallback={
              <span class="text-body font-heading leading-snug text-fg-primary truncate">
                {displayTitle()}
              </span>
            }
          >
            {(id) => (
              <TitleInput
                size="sm"
                label={t('chat.threads.titleLabel')}
                value={draft()?.text ?? displayTitle()}
                fieldRef={(el) => {
                  titleField = el;
                }}
                onInput={(text) => setDraft({ id: id(), text })}
                onBlur={saveTitle}
                onKeyDown={(ev) => {
                  if (ev.isComposing || (ev.key !== 'Enter' && ev.key !== 'Escape')) return;
                  ev.preventDefault();
                  if (ev.key === 'Escape') {
                    setDraft(null);
                    flush();
                  }
                  titleField?.blur();
                }}
              />
            )}
          </Show>

          <Show when={hasThread()}>
            <button
              ref={(el) => {
                moreBtnEl = el;
              }}
              type="button"
              data-session-more-btn="true"
              aria-label={t('chat.threads.more')}
              aria-haspopup="menu"
              aria-expanded={menuOpen() ? 'true' : 'false'}
              data-tooltip={t('chat.threads.more')}
              onClick={() => {
                setMenuOpen((prev) => !prev);
              }}
              class="ura-session-heading-more-btn ura-icon-pressable"
            >
              <Ellipsis class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            </button>
          </Show>
        </div>

        <Show when={activeProject()}>
          {(project) => (
            <div data-session-context-row="true" class="ura-session-heading-meta">
              <span data-session-project-name="true" class="ura-session-heading-project">
                {project().name}
              </span>
              <Show when={shownBranch()}>
                <span class="ura-session-heading-slash" aria-hidden="true">
                  /
                </span>
                <SessionBranchSwitcher
                  workspaceSession={props.workspaceSession}
                  threadId={activeThreadId()}
                  label={shownBranch() ?? ''}
                />
              </Show>
            </div>
          )}
        </Show>
      </div>

      <Show when={props.headerTrailing}>
        {(trailing) => <div class="ura-session-heading-trailing">{trailing()}</div>}
      </Show>

      <Show when={hasThread()}>
        <ContextMenu
          open={menuOpen()}
          onClose={() => setMenuOpen(false)}
          ariaLabel={t('chat.threads.more')}
          placement="down"
          align="start"
          anchorEl={() => moreBtnEl}
        >
          <ContextMenuItem
            icon={<Pin class={MENU_ICON} aria-hidden="true" />}
            onSelect={() => {
              const id = activeThreadId();
              setMenuOpen(false);
              if (id) void props.session.pinThread(id, !isPinned());
            }}
          >
            {isPinned() ? t('chat.threads.unpin') : t('chat.threads.pin')}
          </ContextMenuItem>
          <ContextMenuItem
            icon={<Pencil class={MENU_ICON} aria-hidden="true" />}
            onSelect={startRename}
          >
            {t('chat.threads.rename')}
          </ContextMenuItem>
          <ContextMenuItem
            icon={
              isDone() ? (
                <MarkNotDone class={MENU_ICON} aria-hidden="true" />
              ) : (
                <MarkDone class={MENU_ICON} aria-hidden="true" />
              )
            }
            onSelect={() => {
              const id = activeThreadId();
              setMenuOpen(false);
              if (id) toggleThreadDone(id);
            }}
          >
            {isDone() ? t('chat.threads.markNotDone') : t('chat.threads.markDone')}
          </ContextMenuItem>

          <ContextMenuSeparator />

          <Show when={activeProject() && props.onOpenGit}>
            <ContextMenuItem
              icon={<GitBranch class={MENU_ICON} aria-hidden="true" />}
              onSelect={() => {
                setMenuOpen(false);
                props.onOpenGit?.();
              }}
            >
              {t('chat.inspector.openGit')}
            </ContextMenuItem>
          </Show>
          <ContextMenuItem
            icon={<Copy class={MENU_ICON} aria-hidden="true" />}
            onSelect={() => {
              const id = activeThreadId();
              setMenuOpen(false);
              if (id && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
                void navigator.clipboard.writeText(id).catch(() => undefined);
              }
            }}
          >
            {t('chat.threads.copyId')}
          </ContextMenuItem>

          <ContextMenuSeparator />

          <ContextMenuItem
            icon={
              isArchived() ? (
                <ArchiveRestore class={MENU_ICON} aria-hidden="true" />
              ) : (
                <Archive class={MENU_ICON} aria-hidden="true" />
              )
            }
            onSelect={() => {
              const id = activeThreadId();
              setMenuOpen(false);
              if (id) void props.session.archiveThread(id, !isArchived());
            }}
          >
            {isArchived() ? t('chat.threads.unarchive') : t('chat.threads.archive')}
          </ContextMenuItem>

          <Show when={canDelete()}>
            <ContextMenuItem
              danger
              icon={<Trash2 class={MENU_ICON} aria-hidden="true" />}
              onSelect={() => {
                const id = activeThreadId();
                const title = displayTitle();
                const projectId = activeProject()?.projectId ?? null;
                setMenuOpen(false);
                if (id) props.onDeleteThread?.(id, projectId, title);
              }}
            >
              {t('chat.threads.deleteSession')}
            </ContextMenuItem>
          </Show>
        </ContextMenu>
      </Show>
    </div>
  );
}
