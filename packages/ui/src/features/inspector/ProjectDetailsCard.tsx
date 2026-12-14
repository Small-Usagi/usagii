import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, For, Show, untrack } from 'solid-js';
import { Button } from '../../components/primitives';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import type { ChatSession } from '../../lib/chat-session';
import type { WorkspaceSession } from '../../lib/workspace-session';
import { IconButton } from '../../primitives/controls/IconButton';
import { UnstyledButton } from '../../primitives/controls/UnstyledButton';
import { SectionCard } from '../../primitives/display';
import {
  Check,
  Folder,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
} from '../../primitives/icon';
import { GlassPopover } from '../../primitives/overlay/GlassPopover';
import { ProjectTimeline } from './ProjectTimeline';

export interface ProjectDetailsCardProps {
  readonly session: ChatSession;
  readonly workspaceSession?: WorkspaceSession;
  readonly onOpenGit?: () => void;
  readonly onOpenHistory?: () => void;
}

/**
 * Top Inspector card: the project and Commit & push, a status strip (branch picker over the worktrees and
 * where the branch stands against its upstream), one next-step button, and a timeline whose top dot is the
 * uncommitted changes, followed by the latest commits.
 */
export function ProjectDetailsCard(props: ProjectDetailsCardProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [branchMenuOpen, setBranchMenuOpen] = createSignal(false);
  let branchAnchorRef: HTMLDivElement | undefined;

  createEffect(
    () => props.session.activeThreadId(),
    () => {
      setBranchMenuOpen(false);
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

  /** Where the branch stands against its upstream; null while git hasn't reported it. */
  const syncState = (): {
    readonly kind: 'unpushed' | 'synced' | 'diverged';
    readonly text: string;
    readonly title: string;
  } | null => {
    const aheadBehind = props.workspaceSession?.gitStatus()?.aheadBehind;
    if (!aheadBehind) return null;
    if (aheadBehind.upstream === null) {
      const text = t('chat.inspector.notPushed');
      return { kind: 'unpushed', text, title: text };
    }
    const title = t('chat.inspector.syncLabel', {
      ahead: String(aheadBehind.ahead),
      behind: String(aheadBehind.behind),
      upstream: aheadBehind.upstream,
    });
    if (aheadBehind.ahead === 0 && aheadBehind.behind === 0) {
      return { kind: 'synced', text: t('chat.inspector.upToDate'), title };
    }
    return { kind: 'diverged', text: `↑${aheadBehind.ahead} ↓${aheadBehind.behind}`, title };
  };

  /**
   * The one next step: commit while there are changes, then open a PR from a branch. Changes come
   * from the full status (staged and unstaged), since the diff list holds only the selected scope.
   */
  const hasChanges = (): boolean =>
    (props.workspaceSession?.gitStatus()?.entries.length ?? 0) > 0 || diffFiles().length > 0;
  const nextStep = (): 'commit' | 'pr' | null => {
    if (!props.onOpenGit) return null;
    if (hasChanges()) return 'commit';
    return isWorktreeBranch() ? 'pr' : null;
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
            <Show when={showWorktreeBadge()}>
              <span
                class="ura-ctx-worktree-tag font-code truncate"
                title={
                  activeWorktreePath()
                    ? `${activeBranch()} — ${activeWorktreePath()}`
                    : activeBranch()
                }
              >
                · {activeBranch()}
              </span>
            </Show>
          </div>
          <div class="ura-ctx-project-actions">
            <IconButton
              variant="ghost"
              size="sm"
              radius="row"
              ariaLabel={t('chat.inspector.commitPush')}
              dataTooltip={t('chat.inspector.commitPush')}
              onClick={() => props.onOpenGit?.()}
              icon={
                <GitCommitHorizontal class="ura-ctx-action-icon stroke-icon" aria-hidden="true" />
              }
            />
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
              <span class="ura-git-sync font-code" data-sync={sync().kind} title={sync().title}>
                {sync().text}
              </span>
            )}
          </Show>
        </div>

        <Show when={nextStep()}>
          {(step) => (
            <Button
              variant="secondary"
              tone="info"
              size="sm"
              fullWidth
              leadingIcon={
                step() === 'commit' ? (
                  <GitCommitHorizontal class="size-4 stroke-icon shrink-0" aria-hidden="true" />
                ) : (
                  <GitPullRequest class="size-4 stroke-icon shrink-0" aria-hidden="true" />
                )
              }
              onClick={() => props.onOpenGit?.()}
            >
              {step() === 'commit'
                ? t('chat.inspector.commitChanges')
                : t('chat.inspector.createPr')}
            </Button>
          )}
        </Show>

        <ProjectTimeline
          session={props.session}
          workspaceSession={props.workspaceSession}
          baseBranch={activeProject()?.defaultBranch ?? 'main'}
          onBranch={isWorktreeBranch()}
          onOpenGit={props.onOpenGit}
          onOpenHistory={props.onOpenHistory}
        />
      </div>
    </SectionCard>
  );
}
