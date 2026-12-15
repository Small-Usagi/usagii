import type { JSX } from '@solidjs/web';
import type { GitCommitEntry } from '@usagii/shared';
import { createMemo, Show } from 'solid-js';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import type { ChatSession } from '../../lib/chat-session';
import type { WorkspaceSession } from '../../lib/workspace-session';
import { UnstyledButton } from '../../primitives/controls/UnstyledButton';
import { CommitGraph, type CommitGraphItem } from '../../primitives/display/CommitGraph';
import type { GitTreeView } from './git-tree-view';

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
  /** `detailed` (default) two-line rows, `compact` one-line rows, `hidden` no timeline at all. */
  readonly view?: GitTreeView;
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

/** Graph id of the uncommitted-changes node; selecting it opens the changes pane, not a commit. */
export const UNCOMMITTED_NODE_ID = 'uncommitted';

/**
 * The Project card's timeline, drawn with the Git pane's commit graph: uncommitted changes as the top dot,
 * which opens the changes pane, then the latest commits with subject and age on top, branch tag and short
 * id underneath. Lanes come from the commits' parents, so a branch runs in its own colour and curves back
 * into the base branch's lane where it left it, and merges show as their own lines.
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
   * Index of the first loaded commit that the base branch points at, or -1 when none is. Only ref names
   * are known here, so when the base branch has moved on since the fork (its tip is not in this history)
   * no commit is marked as the branch's own and everything stays on one lane.
   */
  const baseIndex = createMemo(() =>
    allCommits().findIndex((commit) =>
      (commit.refs ?? []).some(
        (ref) => ref === props.baseBranch || ref.endsWith(`/${props.baseBranch}`),
      ),
    ),
  );
  /** True when the branch's own commits are listed above the fork, so they get a lane of their own. */
  const split = (): boolean => props.onBranch && baseIndex() > 0;

  const items = createMemo((): readonly CommitGraphItem[] => {
    const listed = commits();
    const mapped: CommitGraphItem[] = listed.map((commit, index) => ({
      id: commit.oid,
      shortId: commit.shortOid,
      title: commit.subject,
      author: commit.author,
      timeLabel: formatShortTime(commit.dateIso),
      parents: commit.parents,
      refs: (commit.refs ?? []).filter((ref) => ref !== 'HEAD'),
      laneHint: split() && index < baseIndex() ? 1 : undefined,
    }));
    const head = listed[0];
    if (changedCount() > 0) {
      mapped.unshift({
        id: UNCOMMITTED_NODE_ID,
        shortId: '',
        title: uncommittedLabel(),
        author: '',
        timeLabel: '',
        parents: head ? [head.oid] : [],
        laneHint: split() ? 1 : undefined,
        tone: 'accent',
      });
    }
    return mapped;
  });

  const onSelect = (id: string): void => {
    if (id === UNCOMMITTED_NODE_ID) props.onOpenGit?.();
    else (props.onOpenHistory ?? props.onOpenGit)?.();
  };

  const view = (): GitTreeView => props.view ?? 'detailed';

  return (
    <Show when={view() !== 'hidden'}>
      <section
        class="ura-git-timeline"
        data-project-timeline
        data-split={split() ? '' : undefined}
        data-view={view()}
        aria-label={t('chat.inspector.recentCommits')}
      >
        <Show when={items().length > 0}>
          <CommitGraph
            variant="inline"
            compact
            shaAtEnd
            oneLineRows={view() === 'compact'}
            items={items()}
            onSelectCommit={onSelect}
          />
        </Show>
        <Show when={props.onOpenHistory && commits().length > 0}>
          <UnstyledButton variant="timeline-link" onClick={() => props.onOpenHistory?.()}>
            {t('chat.inspector.viewHistory')}
          </UnstyledButton>
        </Show>
      </section>
    </Show>
  );
}
