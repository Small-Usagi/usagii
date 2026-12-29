import type { JSX } from '@solidjs/web';
import type { GitCommitEntry } from '@usagii/shared';
import { createMemo, For, Show } from 'solid-js';
import { formatAge, mergedBranch, primaryRef } from '../../lib/commit-text';
import type { WorkspaceSession } from '../../lib/workspace-session';
import { UnstyledButton } from '../../primitives/controls/UnstyledButton';
import { CommitRow, commitGutterWidth } from '../../primitives/display/CommitRow';
import { layoutCommitLanes } from '../../primitives/display/commit-lanes';
import { usePrimitiveTranslate } from '../../primitives/shared';
import type { GitTreeView } from './git-tree-view';

export interface ProjectTimelineProps {
  readonly workspaceSession?: WorkspaceSession;
  /** How many commits to list. */
  readonly limit?: number;
  readonly onOpenGit?: () => void;
  readonly onOpenHistory?: () => void;
  /** `detailed` (default) two-line rows, `compact` one-line rows, `hidden` no timeline at all. */
  readonly view?: GitTreeView;
}

/** Lane id of the uncommitted changes, which open the changes pane instead of a commit. */
const WORK_ID = 'worktree';

interface TimelineRow {
  readonly id: string;
  /** Missing on the uncommitted changes. */
  readonly commit?: GitCommitEntry;
}

/**
 * The Project card's timeline: the top of the History pane in the same rows and lane colours. Uncommitted
 * changes open the changes pane; a commit opens History with that commit unfolded. Branch names are long
 * and the card is narrow, so a branch shows as an icon in its lane's colour that names it on hover, and
 * the checked-out branch, named right above, is not marked again.
 */
export function ProjectTimeline(props: ProjectTimelineProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const view = (): GitTreeView => props.view ?? 'detailed';
  const status = () => props.workspaceSession?.gitStatus();
  const diff = () => props.workspaceSession?.diffFiles() ?? [];
  /** Changed files across staged and unstaged, from the full status; the diff list holds only one scope. */
  const changedCount = (): number => status()?.entries?.length || diff().length;
  const added = () => diff().reduce((sum, file) => sum + file.addedCount, 0);
  const removed = () => diff().reduce((sum, file) => sum + file.removedCount, 0);

  const rows = createMemo((): readonly TimelineRow[] => {
    const commits = (props.workspaceSession?.commits() ?? []).slice(0, props.limit ?? 5);
    const listed = commits.map((commit): TimelineRow => ({ id: commit.oid, commit }));
    return changedCount() > 0 ? [{ id: WORK_ID }, ...listed] : listed;
  });
  // Only lines between listed commits: one leading out of the card would end nowhere.
  const lanes = createMemo(() => {
    const listed = new Set(rows().map((row) => row.id));
    const head = rows().find((row) => row.commit)?.id;
    return layoutCommitLanes(
      rows().map((row) => ({
        id: row.id,
        parents: row.commit
          ? row.commit.parents?.filter((parent) => listed.has(parent))
          : head
            ? [head]
            : [],
      })),
    );
  });

  const isMerge = (commit: GitCommitEntry): boolean => (commit.parents?.length ?? 0) > 1;
  const titleOf = (commit: GitCommitEntry): string => {
    const branch = isMerge(commit) ? mergedBranch(commit.subject) : null;
    return branch ? t('git.history.merged', { branch }) : commit.subject;
  };
  const branchOf = (commit: GitCommitEntry): string | undefined => {
    const refs = (commit.refs ?? []).filter((ref) => ref !== 'HEAD');
    const current = status()?.branch;
    return current && refs.includes(current) ? undefined : primaryRef(refs);
  };
  const openCommit = (oid: string): void => {
    if (!props.onOpenHistory) {
      props.onOpenGit?.();
      return;
    }
    props.workspaceSession?.history?.openCommit(oid);
    props.onOpenHistory();
  };

  return (
    <Show when={view() !== 'hidden'}>
      <section
        class="ura-git-timeline"
        data-project-timeline
        data-view={view()}
        aria-label={t('chat.inspector.recentCommits')}
        style={{ '--ura-commit-gutter': `${commitGutterWidth(lanes().laneCount, true)}px` }}
      >
        <For each={rows()} keyed={(row) => row.id}>
          {(row, index) => (
            <Show
              when={row().commit}
              fallback={
                <CommitRow
                  dense
                  kind="work"
                  lanes={lanes().rows[index()]}
                  title={
                    changedCount() === 1
                      ? t('chat.inspector.uncommittedOne')
                      : t('chat.inspector.uncommittedMany', { count: String(changedCount()) })
                  }
                  trailing={
                    <Show when={added() + removed() > 0}>
                      <span class="ura-ctx-diff-add">{`+${added()}`}</span>{' '}
                      <span class="ura-ctx-diff-del">{`−${removed()}`}</span>
                    </Show>
                  }
                  onSelect={() => props.onOpenGit?.()}
                />
              }
            >
              {(commit) => (
                <CommitRow
                  dense
                  kind={isMerge(commit()) ? 'merge' : view() === 'compact' ? 'line' : 'commit'}
                  lanes={lanes().rows[index()]}
                  title={titleOf(commit())}
                  hint={commit().subject}
                  tag={branchOf(commit())}
                  meta={
                    isMerge(commit()) || view() === 'compact' ? undefined : (
                      <>
                        <span class="truncate">{commit().author}</span>
                        <code>{commit().shortOid}</code>
                      </>
                    )
                  }
                  trailing={formatAge(commit().dateIso)}
                  onIntent={() => void props.workspaceSession?.history?.loadDetail(commit().oid)}
                  onSelect={() => openCommit(commit().oid)}
                />
              )}
            </Show>
          )}
        </For>
        <Show when={props.onOpenHistory && rows().some((row) => row.commit)}>
          <UnstyledButton variant="timeline-link" onClick={() => props.onOpenHistory?.()}>
            {t('chat.inspector.viewHistory')}
          </UnstyledButton>
        </Show>
      </section>
    </Show>
  );
}
