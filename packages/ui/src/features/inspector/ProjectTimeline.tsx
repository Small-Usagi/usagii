import type { JSX } from '@solidjs/web';
import type { GitCommitEntry } from '@usagii/shared';
import { createMemo, For, Show } from 'solid-js';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import type { ChatSession } from '../../lib/chat-session';
import type { WorkspaceSession } from '../../lib/workspace-session';
import { UnstyledButton } from '../../primitives/controls/UnstyledButton';

export interface ProjectTimelineProps {
  readonly session: ChatSession;
  readonly workspaceSession?: WorkspaceSession;
  /** The project's default branch, whose commits show as the base line. */
  readonly baseBranch: string;
  /** True when the checkout is on a branch other than the base, so its own commits show in accent. */
  readonly onBranch: boolean;
  /** How many commits to list. */
  readonly limit?: number;
  readonly onOpenGit?: () => void;
  readonly onOpenHistory?: () => void;
}

function formatShortTime(dateIso: string): string {
  const ms = Date.parse(dateIso);
  if (!Number.isFinite(ms)) return '';
  const s = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (s < 60) return 'now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

/** The ref names worth a chip: no HEAD, and a remote copy only when its local branch isn't listed. */
function visibleRefs(refs: readonly string[] | undefined): readonly string[] {
  if (!refs) return [];
  const names = refs.filter((ref) => ref !== 'HEAD');
  return names
    .filter((ref) => {
      const slash = ref.indexOf('/');
      return !(ref.startsWith('origin/') && names.includes(ref.slice(slash + 1)));
    })
    .slice(0, 2);
}

const REF_CHIP_MAX = 8;

/**
 * A branch tag short enough for the top-right corner of a row: the last part of the name (`composer-redesign` for
 * `feat/composer-redesign`), cut to {@link REF_CHIP_MAX} characters. The full name stays in the chip's title.
 */
export function shortRefLabel(ref: string): string {
  const tail = ref.slice(ref.lastIndexOf('/') + 1) || ref;
  const chars = Array.from(tail);
  return chars.length > REF_CHIP_MAX ? `${chars.slice(0, REF_CHIP_MAX - 1).join('')}…` : tail;
}

/**
 * The Project card's timeline: uncommitted changes as the top dot, which opens the changes pane, then the
 * latest commits on one rail: subject and branch tag on top, short id and age underneath. Commits on the current branch take
 * the accent; the base branch's commits are muted, and the first of them is marked where the branch left it.
 */
export function ProjectTimeline(props: ProjectTimelineProps): JSX.Element {
  const t = usePrimitiveTranslate();
  /** Changed files across staged and unstaged, from the full status; the diff list holds only one scope. */
  const changedCount = (): number => {
    const entries: readonly unknown[] = props.workspaceSession?.gitStatus()?.entries ?? [];
    return entries.length > 0 ? entries.length : (props.workspaceSession?.diffFiles().length ?? 0);
  };
  const allCommits = (): readonly GitCommitEntry[] => props.workspaceSession?.commits() ?? [];
  const commits = () => allCommits().slice(0, props.limit ?? 5);
  const uncommittedLabel = (): string =>
    changedCount() === 1
      ? t('chat.inspector.uncommittedOne')
      : t('chat.inspector.uncommittedMany', { count: String(changedCount()) });

  /**
   * Index of the first loaded commit that the base branch points at, found before the display limit,
   * or -1 when none is. Only ref names are known here, so when the base branch has moved on since
   * the fork (its tip is not in this history) no commit is marked as the branch's own.
   */
  const baseIndex = createMemo(() =>
    allCommits().findIndex((commit) =>
      (commit.refs ?? []).some(
        (ref) => ref === props.baseBranch || ref.endsWith(`/${props.baseBranch}`),
      ),
    ),
  );
  const isBranchCommit = (index: number): boolean =>
    props.onBranch && baseIndex() !== -1 && index < baseIndex();
  const isForkCommit = (index: number): boolean => props.onBranch && index === baseIndex();

  const openCommit = () => (props.onOpenHistory ?? props.onOpenGit)?.();

  return (
    <div class="ura-git-timeline" data-project-timeline>
      <ol class="ura-git-tl-list" aria-label={t('chat.inspector.recentCommits')}>
        <Show when={changedCount() > 0}>
          <li class="ura-git-tl-node" data-tl-kind="uncommitted">
            <span class="ura-git-tl-dot" aria-hidden="true" />
            <UnstyledButton
              variant="timeline-row"
              title={t('chat.inspector.openChanges')}
              disabled={!props.onOpenGit}
              onClick={() => props.onOpenGit?.()}
            >
              <span class="ura-git-tl-line">
                <span class="ura-git-tl-subject truncate">{uncommittedLabel()}</span>
              </span>
            </UnstyledButton>
          </li>
        </Show>
        <For each={commits()}>
          {(commit, index) => (
            <li
              class="ura-git-tl-node"
              data-tl-kind={
                isBranchCommit(index()) ? 'branch' : isForkCommit(index()) ? 'fork' : 'base'
              }
              data-commit={commit.shortOid}
            >
              <span class="ura-git-tl-dot" aria-hidden="true" />
              <UnstyledButton
                variant="timeline-row"
                title={`${commit.shortOid} · ${commit.author}\n${commit.subject}`}
                onClick={openCommit}
              >
                <span class="ura-git-tl-line">
                  <span class="ura-git-tl-subject truncate">{commit.subject}</span>
                  <Show when={visibleRefs(commit.refs)[0]}>
                    {(ref) => (
                      <span
                        class="ura-git-tl-ref font-code"
                        title={visibleRefs(commit.refs).join(', ')}
                      >
                        {shortRefLabel(ref())}
                        <Show when={visibleRefs(commit.refs).length > 1}>
                          <span class="ura-git-tl-ref-more">
                            +{visibleRefs(commit.refs).length - 1}
                          </span>
                        </Show>
                      </span>
                    )}
                  </Show>
                </span>
                <span class="ura-git-tl-meta">
                  <span class="font-code">{commit.shortOid}</span>
                  <span>{formatShortTime(commit.dateIso)}</span>
                </span>
              </UnstyledButton>
            </li>
          )}
        </For>
      </ol>
      <Show when={props.onOpenHistory && commits().length > 0}>
        <UnstyledButton variant="timeline-link" onClick={() => props.onOpenHistory?.()}>
          {t('chat.inspector.viewHistory')}
        </UnstyledButton>
      </Show>
    </div>
  );
}
