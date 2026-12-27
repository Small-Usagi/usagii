import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, For, Show } from 'solid-js';
import type { ChatSession } from '../../lib/chat-session';
import { focusField } from '../../lib/focus-field';
import { reloadThreadDoneMap, threadDoneMap, toggleThreadDone } from '../../lib/thread-done';
import { setThreadTitleOverride } from '../../lib/thread-titles';
import type { WorkspaceSession } from '../../lib/workspace-session';
import {
  Archive,
  ArchiveRestore,
  ChevronDown,
  CircleCheck,
  Copy,
  Ellipsis,
  GitBranch,
  MarkDone,
  MarkNotDone,
  Pencil,
  Pin,
  Plus,
  Trash2,
} from '../../primitives/icon';
import {
  ContextMenu,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuSeparator,
} from '../../primitives/overlay';
import {
  spawnToast,
  UNIVERSAL_BARE_INPUT_CLASS,
  usePrimitiveTranslate,
} from '../../primitives/shared';

export interface SessionHeadingProps {
  readonly session: ChatSession;
  readonly workspaceSession?: WorkspaceSession;
  readonly sessionTitle?: string;
  readonly onOpenGit?: () => void;
  readonly onDeleteThread?: (threadId: string, projectId: string | null, title: string) => void;
  readonly headerTrailing?: JSX.Element;
}

const MENU_ICON = 'stroke-icon w-4 h-4 shrink-0';
const STATUS_ICON = 'stroke-icon w-3.5 h-3.5 shrink-0';

/**
 * Session heading for the main chat workspace:
 * - Row 1: optional archived / done status icons to the left of the session title, inline rename,
 *   and a `•••` context menu button right beside the title.
 * - Row 2 (below the title, when a project is active): `{project name} / {branch name}` with
 *   muted project + separator and a clickable UI-font branch switcher.
 */
export function SessionHeading(props: SessionHeadingProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [menuOpen, setMenuOpen] = createSignal(false);
  const [branchMenuOpen, setBranchMenuOpen] = createSignal(false);
  const [renaming, setRenaming] = createSignal(false);
  const [renameDraft, setRenameDraft] = createSignal('');
  const [namingBranch, setNamingBranch] = createSignal(false);
  const [branchDraft, setBranchDraft] = createSignal('');
  let moreBtnEl: HTMLButtonElement | undefined;
  let branchBtnEl: HTMLButtonElement | undefined;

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
      setBranchMenuOpen(false);
      setRenaming(false);
      setNamingBranch(false);
      setBranchDraft('');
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

  const isArchived = (): boolean => Boolean(listedThread()?.archived);
  const isPinned = (): boolean => Boolean(listedThread()?.pinned);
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

  const isWorkspaceDraft = (): boolean =>
    activeThreadId() === null && (props.session.newSessionProjectId?.() ?? null) === null;

  const activeProject = () => {
    if (!props.workspaceSession || isWorkspaceDraft()) return null;
    const projectId =
      activeThreadId() === null
        ? (props.session.newSessionProjectId?.() ?? null)
        : props.workspaceSession.activeProjectId();
    if (!projectId) return null;
    return props.workspaceSession.projects().find((p) => p.projectId === projectId) ?? null;
  };

  const currentBranch = (): string | null => props.workspaceSession?.gitStatus()?.branch ?? null;

  const shownBranch = (): string | null => {
    const project = activeProject();
    if (!project) return null;
    return (
      currentBranch() ||
      props.workspaceSession?.gitStatus()?.headOid?.slice(0, 7) ||
      project.defaultBranch ||
      t('chat.draftTarget.branch')
    );
  };

  const branches = (): readonly string[] => {
    const list = props.workspaceSession?.branches() ?? [];
    const current = currentBranch();
    return current && !list.includes(current) ? [current, ...list] : list;
  };

  const startRename = (): void => {
    if (!hasThread()) return;
    setMenuOpen(false);
    setRenameDraft(displayTitle());
    setRenaming(true);
  };

  const commitRename = (commit: boolean): void => {
    if (!renaming()) return;
    const id = activeThreadId();
    const next = renameDraft().trim();
    setRenaming(false);
    if (!commit || !id || !next || next === displayTitle()) return;
    if (props.session.renameThread) {
      void props.session.renameThread(id, next);
    } else {
      setThreadTitleOverride(id, next);
    }
  };

  const openBranchMenu = (): void => {
    if (!props.workspaceSession) return;
    setMenuOpen(false);
    void props.workspaceSession.loadBranches();
    setBranchMenuOpen((prev) => !prev);
  };

  const handleBranchCheckout = (branch: string): void => {
    setBranchMenuOpen(false);
    if (!props.workspaceSession || branch === currentBranch()) return;
    void props.workspaceSession.checkoutBranch(branch).then((ok) => {
      if (ok) {
        spawnToast('info', t('git.toast.switchedBranch', { branch }));
      }
    });
  };

  const finishNamingBranch = async (commit: boolean): Promise<void> => {
    if (!namingBranch()) return;
    const name = branchDraft().trim();
    setNamingBranch(false);
    setBranchDraft('');
    if (!commit || !name || !props.workspaceSession) return;
    if (await props.workspaceSession.createBranch(name)) {
      spawnToast('info', t('git.toast.createdBranch', { branch: name }));
    } else {
      spawnToast('error', t('chat.draftTarget.branchFailed'));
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
            when={!renaming()}
            fallback={
              <input
                type="text"
                ref={focusField}
                data-session-rename-input="true"
                aria-label={t('chat.threads.rename')}
                value={renameDraft()}
                onInput={(ev) => setRenameDraft(ev.currentTarget.value)}
                onBlur={() => commitRename(true)}
                onKeyDown={(ev) => {
                  if (ev.isComposing) return;
                  if (ev.key === 'Enter') {
                    ev.preventDefault();
                    commitRename(true);
                  } else if (ev.key === 'Escape') {
                    ev.preventDefault();
                    commitRename(false);
                  }
                }}
                class={`${UNIVERSAL_BARE_INPUT_CLASS} ura-session-heading-rename-input`}
              />
            }
          >
            <span
              data-session-heading-title="true"
              class="text-body font-heading leading-snug text-fg-primary truncate"
            >
              {displayTitle()}
            </span>
          </Show>

          <Show when={hasThread() && !renaming()}>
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
                setBranchMenuOpen(false);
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
              <span class="ura-session-heading-slash" aria-hidden="true">
                /
              </span>
              <div class="ura-session-heading-branch-wrap">
                <Show
                  when={!namingBranch()}
                  fallback={
                    <span class="ura-session-heading-branch-field">
                      <Plus class="stroke-icon w-3 h-3 shrink-0 text-fg-muted" aria-hidden="true" />
                      <input
                        type="text"
                        ref={focusField}
                        data-session-new-branch-input="true"
                        aria-label={t('chat.draftTarget.newBranchPlaceholder')}
                        placeholder={t('chat.draftTarget.newBranchPlaceholder')}
                        value={branchDraft()}
                        onInput={(ev) => setBranchDraft(ev.currentTarget.value)}
                        onBlur={() => void finishNamingBranch(false)}
                        onKeyDown={(ev) => {
                          if (ev.isComposing) return;
                          if (ev.key === 'Enter') {
                            ev.preventDefault();
                            void finishNamingBranch(true);
                          } else if (ev.key === 'Escape') {
                            ev.preventDefault();
                            void finishNamingBranch(false);
                          }
                        }}
                        class={UNIVERSAL_BARE_INPUT_CLASS}
                      />
                    </span>
                  }
                >
                  <button
                    ref={(el) => {
                      branchBtnEl = el;
                    }}
                    type="button"
                    data-session-branch-btn="true"
                    aria-label={t('git.branch.switch')}
                    aria-haspopup="menu"
                    aria-expanded={branchMenuOpen() ? 'true' : 'false'}
                    data-tooltip={t('git.branch.switch')}
                    onClick={openBranchMenu}
                    class="ura-session-heading-branch-btn"
                  >
                    <span class="truncate">{shownBranch()}</span>
                    <ChevronDown
                      class="stroke-icon w-3 h-3 shrink-0 ura-session-heading-branch-chevron"
                      aria-hidden="true"
                    />
                  </button>
                </Show>
              </div>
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

      <Show when={activeProject()}>
        <ContextMenu
          open={branchMenuOpen()}
          onClose={() => setBranchMenuOpen(false)}
          ariaLabel={t('git.branch.switch')}
          placement="down"
          align="start"
          anchorEl={() => branchBtnEl}
          footer={
            <ContextMenuItem
              icon={<Plus class={MENU_ICON} aria-hidden="true" />}
              onSelect={() => {
                setBranchMenuOpen(false);
                setNamingBranch(true);
              }}
            >
              {t('chat.draftTarget.newBranch')}
            </ContextMenuItem>
          }
        >
          <ContextMenuGroup heading={t('git.branch.switch')}>
            <For each={branches()}>
              {(branch) => (
                <ContextMenuItem
                  kind="radio"
                  checked={branch === currentBranch()}
                  icon={<GitBranch class={MENU_ICON} aria-hidden="true" />}
                  hint={branch === currentBranch() ? t('chat.draftTarget.current') : undefined}
                  onSelect={() => handleBranchCheckout(branch)}
                >
                  {branch}
                </ContextMenuItem>
              )}
            </For>
          </ContextMenuGroup>
        </ContextMenu>
      </Show>
    </div>
  );
}
