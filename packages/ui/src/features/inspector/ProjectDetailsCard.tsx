import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, For, Show, untrack } from 'solid-js';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import type { ChatSession } from '../../lib/chat-session';
import type { WorkspaceSession } from '../../lib/workspace-session';
import { IconButton } from '../../primitives/controls/IconButton';
import { UnstyledButton } from '../../primitives/controls/UnstyledButton';
import { SectionCard } from '../../primitives/display';
import {
  Archive,
  ArchiveArrowUp,
  ArrowDown,
  ArrowUp,
  Check,
  EyeOff,
  Folder,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  GitPullRequest,
  History,
  ListCollapse,
  ListSetting,
  ListTree,
  PanelRight,
  RefreshCw,
} from '../../primitives/icon';
import {
  ContextMenu,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuSeparator,
} from '../../primitives/overlay/ContextMenu';
import { GlassPopover } from '../../primitives/overlay/GlassPopover';
import { toast } from '../../primitives/overlay/GlassToastHost';
import { createGitTreeView, type GitTreeView } from './git-tree-view';
import { ProjectTimeline } from './ProjectTimeline';

export interface ProjectDetailsCardProps {
  readonly session: ChatSession;
  readonly workspaceSession?: WorkspaceSession;
  readonly onOpenGit?: () => void;
  readonly onOpenHistory?: () => void;
}

type GitMenuSync = 'push' | 'pull' | 'fetch' | 'stash_push' | 'stash_pop';

/**
 * Top Inspector card: the project with a Git actions menu, a status strip (branch picker over the worktrees
 * and where the branch stands against its upstream), and a timeline whose top row is the uncommitted changes,
 * which opens the changes pane, followed by the latest commits.
 */
export function ProjectDetailsCard(props: ProjectDetailsCardProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [branchMenuOpen, setBranchMenuOpen] = createSignal(false);
  const [gitMenuOpen, setGitMenuOpen] = createSignal(false);
  const [treeMenuOpen, setTreeMenuOpen] = createSignal(false);
  const [treeView, setTreeView] = createGitTreeView();
  let treeMenuAnchorRef: HTMLSpanElement | undefined;
  const pickTreeView = (view: GitTreeView): void => {
    setTreeView(view);
    setTreeMenuOpen(false);
  };
  let branchAnchorRef: HTMLDivElement | undefined;
  let gitMenuAnchorRef: HTMLDivElement | undefined;

  createEffect(
    () => props.session.activeThreadId(),
    () => {
      setBranchMenuOpen(false);
      setGitMenuOpen(false);
    },
  );

  const activeProject = () => {
    const projectId = props.workspaceSession?.activeProjectId();
    if (!projectId) return null;
    return props.workspaceSession?.projects().find((p) => p.projectId === projectId) ?? null;
  };

  const projectTitle = (): string => activeProject()?.name || t('chat.inspector.projectHeading');

  const activeWorktreePath = (): string | null =>
    props.workspaceSession?.activeWorktreePath() ?? null;

  const showWorktreeBadge = (): boolean => {
    const wt = activeWorktreePath();
    const root = activeProject()?.rootPath;
    return Boolean(wt && root && wt !== root);
  };

  const worktrees = () => props.workspaceSession?.gitStatus()?.worktrees ?? [];

  const activeBranch = (): string =>
    props.workspaceSession?.gitStatus()?.branch ||
    props.workspaceSession?.gitStatus()?.headOid?.slice(0, 7) ||
    activeProject()?.defaultBranch ||
    t('chat.inspector.branchFallback');

  /** The checked-out branch as Git reported it; undefined while status is missing or HEAD is detached. */
  const confirmedBranch = (): string | undefined =>
    props.workspaceSession?.gitStatus()?.branch || undefined;

  const diffFiles = () => props.workspaceSession?.diffFiles() ?? [];

  createEffect(
    () =>
      `${props.workspaceSession?.activeProjectId() ?? ''}|${activeWorktreePath() ?? ''}|${props.workspaceSession?.gitStatus()?.branch ?? ''}`,
    () => {
      const workspaceSession = untrack(() => props.workspaceSession);
      if (!workspaceSession || !untrack(workspaceSession.activeProjectId)) return;
      void workspaceSession.loadLog?.();
    },
  );

  const isWorktreeBranch = (): boolean => {
    if (showWorktreeBadge()) return true;
    const defaultBranch = activeProject()?.defaultBranch;
    const current = props.workspaceSession?.gitStatus()?.branch;
    return Boolean(current && defaultBranch && current !== defaultBranch);
  };

  /**
   * Where the branch stands against its upstream, as arrow counts only; null while git hasn't
   * reported it or when there is nothing to show (up to date). A branch with no upstream shows a
   * bare up arrow, with its title saying it isn't pushed.
   */
  const syncState = (): {
    readonly ahead: number | null;
    readonly behind: number;
    readonly title: string;
  } | null => {
    const aheadBehind = props.workspaceSession?.gitStatus()?.aheadBehind;
    if (!aheadBehind) return null;
    if (aheadBehind.upstream === null) {
      return {
        ahead: aheadBehind.ahead > 0 ? aheadBehind.ahead : null,
        behind: 0,
        title: t('chat.inspector.notPushed'),
      };
    }
    if (aheadBehind.ahead === 0 && aheadBehind.behind === 0) return null;
    return {
      ahead: aheadBehind.ahead > 0 ? aheadBehind.ahead : null,
      behind: aheadBehind.behind,
      title: t('chat.inspector.syncLabel', {
        ahead: String(aheadBehind.ahead),
        behind: String(aheadBehind.behind),
        upstream: aheadBehind.upstream,
      }),
    };
  };

  /** Changes come from the full status (staged and unstaged), since the diff list holds only the selected scope. */
  const hasChanges = (): boolean =>
    (props.workspaceSession?.gitStatus()?.entries ?? []).length > 0 || diffFiles().length > 0;

  const SYNC_LABEL_KEYS = {
    push: 'git.sync.push',
    pull: 'git.sync.pull',
    fetch: 'git.sync.fetch',
    stash_push: 'git.menu.stashPush',
    stash_pop: 'git.menu.stashPop',
  } as const;

  /**
   * Runs a Git menu action against the worktree and branch the card shows: the session refuses it
   * if the checkout moved underneath, so Push never publishes a branch the user didn't see. Push and
   * Pull need a confirmed branch from Git status. A failure
   * gets an error toast that opens the Git pane, where the full error and any conflict are shown.
   */
  const runSync = (action: GitMenuSync): void => {
    setGitMenuOpen(false);
    const workspaceSession = props.workspaceSession;
    if (!workspaceSession) return;
    const branch = activeBranch();
    const expectedRepoPath = activeWorktreePath() ?? undefined;
    const expectedProjectId = workspaceSession.activeProjectId() ?? undefined;
    const expectedBranch = confirmedBranch();
    // Push and Pull act on a branch: without a confirmed checkout the card could name a fallback
    // branch while Git acts on another, so they are refused (the menu also disables them).
    if (!expectedBranch && (action === 'push' || action === 'pull')) {
      toast.error(
        t('chat.inspector.gitActionFailed', { action: t(SYNC_LABEL_KEYS[action]), branch }),
        props.onOpenGit ? t('chat.inspector.openGit') : undefined,
        props.onOpenGit,
      );
      return;
    }
    void workspaceSession
      .syncGit(action, undefined, expectedRepoPath, expectedBranch)
      .then((ok) => {
        if (!ok) {
          // Open Git returns to the project and worktree the action ran in, even if another is
          // selected by now: the worktree alone would pair the action's folder with the current
          // project.
          const openFailedWorktree = props.onOpenGit
            ? () => {
                const open = props.onOpenGit;
                const projectMoved =
                  expectedProjectId !== undefined &&
                  workspaceSession.activeProjectId() !== expectedProjectId;
                if (projectMoved)
                  void workspaceSession
                    .selectProject(expectedProjectId, expectedRepoPath)
                    .then((result) => {
                      // Never open another project's Git, and stay quiet when the user picked
                      // something else in the meantime.
                      if (workspaceSession.activeProjectId() === expectedProjectId) open?.();
                      else if (
                        result === 'missing' ||
                        !workspaceSession.projects().some((p) => p.projectId === expectedProjectId)
                      )
                        toast.error(t('chat.inspector.openGitGone'));
                      else if (result === 'failed') toast.error(t('chat.inspector.openGitFailed'));
                    });
                else if (
                  expectedRepoPath &&
                  workspaceSession.activeWorktreePath() !== expectedRepoPath
                )
                  void workspaceSession.selectWorktree(expectedRepoPath).then(() => open?.());
                else open?.();
              }
            : undefined;
          toast.error(
            t('chat.inspector.gitActionFailed', { action: t(SYNC_LABEL_KEYS[action]), branch }),
            openFailedWorktree ? t('chat.inspector.openGit') : undefined,
            openFailedWorktree,
          );
          return;
        }
        if (action === 'push') toast.info(t('git.toast.pushed', { branch }));
        else if (action === 'pull') toast.info(t('git.toast.pulled', { branch }));
        else if (action === 'fetch') toast.info(t('git.toast.fetched', { branch }));
        else if (action === 'stash_push') toast.info(t('git.toast.stashed'));
        else toast.info(t('git.toast.stashPopped'));
      });
  };

  const openFromMenu = (open: (() => void) | undefined): void => {
    setGitMenuOpen(false);
    open?.();
  };

  return (
    <SectionCard
      ariaLabel={t('chat.inspector.projectHeading')}
      header={
        <header class="ura-ctx-project-header">
          <div class="ura-ctx-project-identity min-w-0 flex-1">
            <span class="ura-ctx-folder-badge" aria-hidden="true">
              <Folder class="ura-ctx-folder-icon stroke-icon" />
            </span>
            <span class="ura-ctx-project-name truncate">{projectTitle()}</span>
          </div>
          <div class="ura-ctx-project-actions relative" ref={gitMenuAnchorRef}>
            <span class="relative inline-flex" ref={treeMenuAnchorRef}>
              <IconButton
                variant="ghost"
                size="sm"
                radius="row"
                ariaLabel={t('chat.inspector.gitTreeView')}
                dataTooltip={treeMenuOpen() ? undefined : t('chat.inspector.gitTreeView')}
                ariaHasPopup="menu"
                ariaExpanded={treeMenuOpen()}
                onClick={() => {
                  setGitMenuOpen(false);
                  setTreeMenuOpen((prev) => !prev);
                }}
                icon={<ListSetting class="ura-ctx-action-icon stroke-icon" aria-hidden="true" />}
              />
            </span>
            <ContextMenu
              open={treeMenuOpen()}
              onClose={() => setTreeMenuOpen(false)}
              ariaLabel={t('chat.inspector.gitTreeView')}
              anchorEl={() => treeMenuAnchorRef}
              placement="down"
              align="end"
            >
              <ContextMenuGroup heading={t('chat.inspector.gitTreeView')}>
                <ContextMenuItem
                  checked={treeView() === 'hidden'}
                  icon={<EyeOff class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
                  onSelect={() => pickTreeView('hidden')}
                >
                  {t('chat.inspector.gitTreeView.hidden')}
                </ContextMenuItem>
                <ContextMenuItem
                  checked={treeView() === 'compact'}
                  icon={<ListCollapse class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
                  onSelect={() => pickTreeView('compact')}
                >
                  {t('chat.inspector.gitTreeView.compact')}
                </ContextMenuItem>
                <ContextMenuItem
                  checked={treeView() === 'detailed'}
                  icon={<ListTree class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
                  onSelect={() => pickTreeView('detailed')}
                >
                  {t('chat.inspector.gitTreeView.detailed')}
                </ContextMenuItem>
              </ContextMenuGroup>
            </ContextMenu>
            <IconButton
              variant="ghost"
              size="sm"
              radius="row"
              ariaLabel={t('chat.inspector.gitActions')}
              dataTooltip={gitMenuOpen() ? undefined : t('chat.inspector.gitActions')}
              ariaHasPopup="menu"
              ariaExpanded={gitMenuOpen()}
              onClick={() => {
                setTreeMenuOpen(false);
                setGitMenuOpen((prev) => !prev);
              }}
              icon={<GitMerge class="ura-ctx-action-icon stroke-icon" aria-hidden="true" />}
            />
            <ContextMenu
              open={gitMenuOpen()}
              onClose={() => setGitMenuOpen(false)}
              ariaLabel={t('chat.inspector.gitActions')}
              anchorEl={() => gitMenuAnchorRef}
              placement="down"
              align="end"
            >
              <Show when={props.onOpenGit && hasChanges()}>
                <ContextMenuItem
                  icon={
                    <GitCommitHorizontal class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
                  }
                  onSelect={() => openFromMenu(props.onOpenGit)}
                >
                  {t('chat.inspector.commitChanges')}
                </ContextMenuItem>
              </Show>
              <Show when={props.onOpenGit && !hasChanges() && isWorktreeBranch()}>
                <ContextMenuItem
                  icon={<GitPullRequest class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
                  onSelect={() => openFromMenu(props.onOpenGit)}
                >
                  {t('chat.inspector.createPr')}
                </ContextMenuItem>
              </Show>
              <Show when={props.workspaceSession}>
                <ContextMenuItem
                  icon={<ArrowUp class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
                  disabled={!confirmedBranch()}
                  onSelect={() => runSync('push')}
                >
                  {t('git.sync.push')}
                </ContextMenuItem>
                <ContextMenuItem
                  icon={<ArrowDown class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
                  disabled={!confirmedBranch()}
                  onSelect={() => runSync('pull')}
                >
                  {t('git.sync.pull')}
                </ContextMenuItem>
                <ContextMenuItem
                  icon={<RefreshCw class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
                  onSelect={() => runSync('fetch')}
                >
                  {t('git.sync.fetch')}
                </ContextMenuItem>
                <ContextMenuSeparator />
                <ContextMenuItem
                  icon={<Archive class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
                  disabled={!hasChanges()}
                  onSelect={() => runSync('stash_push')}
                >
                  {t('git.menu.stashPush')}
                </ContextMenuItem>
                <ContextMenuItem
                  icon={<ArchiveArrowUp class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
                  onSelect={() => runSync('stash_pop')}
                >
                  {t('git.menu.stashPop')}
                </ContextMenuItem>
              </Show>
              <Show when={props.onOpenGit || props.onOpenHistory}>
                <ContextMenuSeparator />
              </Show>
              <Show when={props.onOpenGit}>
                <ContextMenuItem
                  icon={<PanelRight class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
                  onSelect={() => openFromMenu(props.onOpenGit)}
                >
                  {t('chat.inspector.openGitPane')}
                </ContextMenuItem>
              </Show>
              <Show when={props.onOpenHistory}>
                <ContextMenuItem
                  icon={<History class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
                  onSelect={() => openFromMenu(props.onOpenHistory)}
                >
                  {t('chat.inspector.viewHistory')}
                </ContextMenuItem>
              </Show>
            </ContextMenu>
          </div>
        </header>
      }
    >
      <div class="ura-git-card-body">
        <div class="ura-git-strip">
          <div class="relative min-w-0" ref={branchAnchorRef}>
            <UnstyledButton
              variant="inline-picker-trigger"
              aria-label={`${t('chat.inspector.branchLabel')}: ${activeBranch()}`}
              title={
                showWorktreeBadge() ? `${activeBranch()} — ${activeWorktreePath()}` : undefined
              }
              aria-expanded={branchMenuOpen() ? 'true' : 'false'}
              onClick={() => setBranchMenuOpen((prev) => !prev)}
            >
              <GitBranch class="ura-git-strip-icon stroke-icon shrink-0" aria-hidden="true" />
              <span class="font-code truncate">{activeBranch()}</span>
              <span class="ura-ctx-caret" aria-hidden="true">
                ▾
              </span>
            </UnstyledButton>

            <GlassPopover
              open={branchMenuOpen()}
              onClose={() => setBranchMenuOpen(false)}
              role="menu"
              ariaLabel={t('chat.inspector.branchLabel')}
              placement="down"
              align="end"
              originBloom
              anchorEl={() => branchAnchorRef}
            >
              <div class="ura-ctx-branch-popover">
                <For each={worktrees()}>
                  {(wt) => {
                    const isCurrent = () => {
                      const currentWt = activeWorktreePath();
                      if (currentWt) return wt.path === currentWt;
                      return wt.branch === activeBranch();
                    };
                    return (
                      <UnstyledButton
                        variant="popover-option"
                        role="menuitem"
                        onClick={() => {
                          setBranchMenuOpen(false);
                          void props.workspaceSession?.selectWorktree(wt.path);
                        }}
                      >
                        <span class="font-code truncate">{wt.branch || wt.path}</span>
                        <Show when={isCurrent()}>
                          <Check
                            class="ura-ctx-branch-check stroke-icon shrink-0"
                            aria-hidden="true"
                          />
                        </Show>
                      </UnstyledButton>
                    );
                  }}
                </For>
                <Show when={worktrees().length > 0}>
                  <div class="ura-divider-b" />
                </Show>
                <UnstyledButton
                  variant="popover-link"
                  role="menuitem"
                  onClick={() => {
                    setBranchMenuOpen(false);
                    props.onOpenGit?.();
                  }}
                >
                  <span>{t('chat.inspector.openGitWorkspace')}</span>
                </UnstyledButton>
              </div>
            </GlassPopover>
          </div>
          <Show when={syncState()}>
            {(sync) => (
              <span
                class="ura-git-sync font-ui tabular-nums"
                role="img"
                aria-label={sync().title}
                title={sync().title}
              >
                <Show when={sync().ahead !== null || sync().behind === 0}>
                  <span class="ura-git-sync-count" data-dir="ahead">
                    <ArrowUp class="w-3 h-3" />
                    <Show when={sync().ahead}>{(ahead) => <span>{ahead()}</span>}</Show>
                  </span>
                </Show>
                <Show when={sync().behind > 0}>
                  <span class="ura-git-sync-count" data-dir="behind">
                    <ArrowDown class="w-3 h-3" />
                    <span>{sync().behind}</span>
                  </span>
                </Show>
              </span>
            )}
          </Show>
        </div>

        <ProjectTimeline
          session={props.session}
          workspaceSession={props.workspaceSession}
          baseBranch={activeProject()?.defaultBranch ?? 'main'}
          onBranch={isWorktreeBranch()}
          onOpenGit={props.onOpenGit}
          onOpenHistory={props.onOpenHistory}
          view={treeView()}
        />
      </div>
    </SectionCard>
  );
}
