import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, For, Show } from 'solid-js';
import type { ChatSession } from '../../lib/chat-session';
import type { WorkspaceSession } from '../../lib/workspace-session';
import { UnstyledButton } from '../../primitives/controls/UnstyledButton';
import { ArrowDown, ArrowUp, Check, ChevronDown } from '../../primitives/icon';
import { GlassPopover } from '../../primitives/overlay/GlassPopover';
import { usePrimitiveTranslate } from '../../primitives/shared';

export interface ProjectBranchProps {
  readonly session: ChatSession;
  readonly workspaceSession?: WorkspaceSession;
  /** The branch's name, or a short commit id when none is checked out. */
  readonly branch: string;
  /** The worktree's folder, when the card shows a worktree instead of the project's own folder. */
  readonly worktreePath: string | null;
  readonly onOpenGit?: () => void;
}

/** The Project card's second line: the branch, which picks between the worktrees, and how far it is from its upstream. */
export function ProjectBranch(props: ProjectBranchProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [branchMenuOpen, setBranchMenuOpen] = createSignal(false);
  let branchAnchorRef: HTMLDivElement | undefined;
  createEffect(
    () => props.session.activeThreadId(),
    () => {
      setBranchMenuOpen(false);
    },
  );
  const activeWorktreePath = (): string | null =>
    props.workspaceSession?.activeWorktreePath() ?? null;
  const worktrees = () => props.workspaceSession?.gitStatus()?.worktrees ?? [];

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

  return (
    <div class="ura-git-strip">
      <div class="relative min-w-0" ref={branchAnchorRef}>
        <UnstyledButton
          variant="inline-picker-trigger"
          aria-label={`${t('chat.inspector.branchLabel')}: ${props.branch}`}
          title={props.worktreePath ? `${props.branch} — ${props.worktreePath}` : props.branch}
          aria-expanded={branchMenuOpen() ? 'true' : 'false'}
          onClick={() => setBranchMenuOpen((prev) => !prev)}
        >
          <span class="ura-fade-end">{props.branch}</span>
          <ChevronDown class="ura-ctx-caret stroke-icon" aria-hidden="true" />
        </UnstyledButton>

        <GlassPopover
          open={branchMenuOpen()}
          onClose={() => setBranchMenuOpen(false)}
          role="menu"
          ariaLabel={t('chat.inspector.branchLabel')}
          placement="down"
          align="start"
          originBloom
          anchorEl={() => branchAnchorRef}
        >
          <div class="ura-ctx-branch-popover">
            <For each={worktrees()}>
              {(wt) => {
                const isCurrent = () => {
                  const currentWt = activeWorktreePath();
                  if (currentWt) return wt.path === currentWt;
                  return wt.branch === props.branch;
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
                    <span class="truncate">{wt.branch || wt.path}</span>
                    <Show when={isCurrent()}>
                      <Check class="ura-ctx-branch-check stroke-icon shrink-0" aria-hidden="true" />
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
  );
}
