import type { JSX } from '@solidjs/web';
import type {
  GithubBranchPr,
  SubagentColorId,
  ThreadAttentionSummary,
  ThreadListItem,
  ThreadReviewStatus,
} from '@usagii/shared';
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import type { FindBranchPullRequests } from '../../../lib/branch-pull-requests';
import { cn } from '../../../lib/cn';
import { timeAgo } from '../../../lib/github-attach';
import {
  AiChat,
  Folder,
  GitBranch,
  GitMerge,
  GitPullRequest,
  GitWorktree,
} from '../../../primitives/icon';
import { GlassPopover } from '../../../primitives/overlay';
import { usePrimitiveTranslate } from '../../../primitives/shared';
import { SessionStatusMark } from './SessionStatusMark';

/** A rest on a row opens the card; crossing the list on the way elsewhere does not. */
const OPEN_DELAY_MS = 350;
/** Once open, the card follows to the next row almost at once. */
const GLIDE_DELAY_MS = 40;
const CLOSE_DELAY_MS = 120;
/** A row drawn anew under a resting pointer gets its `pointerenter` from the browser within this time. */
const REDRAWN_ROW_MS = 400;

export interface SessionCardInfo {
  readonly item: ThreadListItem;
  readonly title: string;
  readonly status: ThreadReviewStatus;
  readonly attention: ThreadAttentionSummary | undefined;
  /** The project's name; null for a session in none. */
  readonly project: string | null;
  readonly projectColor: SubagentColorId | null;
  /** The project's folder, to look its pull requests up. */
  readonly projectRoot: string | null;
  readonly branch: string | null;
  readonly worktree: boolean;
}

interface HoverAnchor {
  readonly threadId: string;
  readonly anchorEl: HTMLElement;
}

export interface SessionHoverController {
  /** The row the card is open on. */
  readonly active: () => HoverAnchor | null;
  /** `now` skips the wait, for keyboard focus. */
  readonly enter: (threadId: string, anchorEl: HTMLElement, now?: boolean) => void;
  readonly leave: () => void;
  readonly closeNow: () => void;
}

/**
 * The timing of the one card all session rows share: it opens after a rest, glides from row to row while open, and
 * closes shortly after the pointer leaves the rows; the card itself never holds it open. A row that is drawn anew
 * keeps its card if the pointer still rests on it. `rowOf` finds a session's row, or nothing once it left the list.
 */
export function createSessionHoverController(
  rowOf: (threadId: string) => HTMLElement | null | undefined,
  listChanged: () => unknown,
): SessionHoverController {
  const [active, setActive] = createSignal<HoverAnchor | null>(null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hold = (): void => {
    clearTimeout(timer);
    timer = undefined;
  };
  const after = (ms: number, next: HoverAnchor | null): void => {
    hold();
    timer = setTimeout(() => {
      timer = undefined;
      if (next && !next.anchorEl.isConnected) return;
      setActive(next);
    }, ms);
  };
  const enter = (threadId: string, anchorEl: HTMLElement, now = false): void => {
    const current = active();
    if (now || current?.threadId === threadId) {
      hold();
      setActive({ threadId, anchorEl });
      return;
    }
    after(current ? GLIDE_DELAY_MS : OPEN_DELAY_MS, { threadId, anchorEl });
  };
  const leave = (): void => after(CLOSE_DELAY_MS, null);
  const closeNow = (): void => {
    hold();
    setActive(null);
  };
  createEffect(
    () => [active(), listChanged()] as const,
    ([current]) => {
      if (!current || current.anchorEl.isConnected) return;
      const row = rowOf(current.threadId);
      if (!row) {
        closeNow();
        return;
      }
      setActive({ threadId: current.threadId, anchorEl: row });
      after(REDRAWN_ROW_MS, null);
    },
  );
  onCleanup(hold);
  return { active, enter, leave, closeNow };
}

export interface SessionHoverCardProps {
  readonly id: string;
  readonly anchorEl: HTMLElement | undefined;
  /** What the card shows; null closes it. */
  readonly info: SessionCardInfo | null;
  readonly sideBoundaryEl?: () => HTMLElement | undefined;
  readonly findPullRequests?: FindBranchPullRequests;
  readonly onClose: () => void;
}

const isoTime = (ts: number): string => new Date(ts < 1e12 ? ts * 1000 : ts).toISOString();

/**
 * What a session row has no room for, in a card beside the sidebar: its status and age, its whole name, how its last
 * reply starts, its project, branch and changed lines, and the pull requests made from that branch. A session that
 * waits for an answer shows the question (and the command it asks about) instead of its last reply.
 */
export function SessionHoverCard(props: SessionHoverCardProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [found, setFound] = createSignal<{
    readonly key: string;
    readonly items: readonly GithubBranchPr[];
  } | null>(null);
  const place = createMemo(() => {
    const info = props.info;
    return info?.projectRoot && info.branch ? `${info.projectRoot}\n${info.branch}` : null;
  });
  createEffect(
    () => ({ key: place(), find: props.findPullRequests }),
    ({ key, find }) => {
      if (!key || !find) return undefined;
      const cut = key.indexOf('\n');
      let wanted = true;
      void find(key.slice(0, cut), key.slice(cut + 1)).then((items) => {
        if (wanted) setFound({ key, items });
      });
      return () => {
        wanted = false;
      };
    },
  );
  const pullRequests = (): readonly GithubBranchPr[] =>
    found()?.key === place() ? (found()?.items ?? []) : [];

  const running = (info: SessionCardInfo): boolean =>
    info.status === 'running' || (info.status !== 'needs_input' && info.item.activeTurnId !== null);
  const statusLabel = (info: SessionCardInfo): string => {
    if (info.status === 'needs_input') {
      return info.attention?.kind === 'question'
        ? t('chat.threads.attention.question')
        : t('chat.threads.attention.permission');
    }
    if (running(info)) return t('chat.threads.runningBadge');
    if (info.status === 'completed') return t('chat.threads.status.completed');
    if (info.status === 'error' || info.status === 'needs_review')
      return t('chat.threads.status.error');
    return t('chat.threads.lastActive');
  };
  const age = (info: SessionCardInfo): string =>
    info.item.updatedAt > 0
      ? timeAgo(isoTime(info.item.updatedAt), document.documentElement.lang || undefined)
      : '';

  return (
    <GlassPopover
      id={props.id}
      role="tooltip"
      open={props.info !== null}
      onClose={props.onClose}
      anchorEl={() => props.anchorEl}
      sideBoundaryEl={props.sideBoundaryEl}
      placement="right"
      padding="compact"
      glide
      dismissOnWindowBlur={false}
      class="ura-session-card"
    >
      <Show when={props.info}>
        {(info) => (
          <div class="ura-session-card-body">
            <div class="ura-session-card-head">
              <span
                class="ura-session-card-status"
                data-status={running(info()) ? 'running' : info().status}
              >
                <SessionStatusMark item={info().item} status={info().status} decorative />
                {statusLabel(info())}
              </span>
              <span>
                {(info().attention?.count ?? 1) > 1
                  ? t('chat.threads.attention.moreCount', {
                      count: String((info().attention?.count ?? 1) - 1),
                    })
                  : age(info())}
              </span>
            </div>
            <p class="ura-session-card-title">{info().title}</p>
            <Show
              when={info().attention}
              fallback={
                <p class="ura-session-card-text">
                  {info().item.lastReply ?? t('chat.threads.noReplyYet')}
                </p>
              }
            >
              {(attention) => (
                <>
                  <p class="ura-session-card-text">{attention().title}</p>
                  <Show when={attention().detail}>
                    {(detail) => (
                      <p
                        class={cn('ura-session-card-text', {
                          'is-code': attention().kind === 'permission',
                        })}
                      >
                        {detail()}
                      </p>
                    )}
                  </Show>
                </>
              )}
            </Show>
            <div class="ura-session-card-facts">
              <span class="ura-session-card-fact">
                <Show
                  when={info().project}
                  fallback={<AiChat class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
                >
                  <span
                    class="inline-flex ura-role-tint ura-role-ink"
                    data-role-color={info().projectColor ?? undefined}
                  >
                    <Folder class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  </span>
                </Show>
                <span class="ura-fade-end">{info().project ?? t('chat.threads.chatGroup')}</span>
              </span>
              <Show when={info().branch}>
                {(branch) => (
                  <span class="ura-session-card-fact">
                    <Show
                      when={info().worktree}
                      fallback={
                        <GitBranch class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      }
                    >
                      <GitWorktree
                        class="stroke-icon w-3.5 h-3.5 shrink-0 text-status-info-fg"
                        aria-hidden="true"
                      />
                    </Show>
                    <span class="ura-fade-end">{branch()}</span>
                    <Show when={info().item.diffStats}>
                      {(diff) => (
                        <span class="ura-session-card-diff">
                          <span data-tone="added">+{diff().additions}</span>
                          <span data-tone="removed">−{diff().deletions}</span>
                        </span>
                      )}
                    </Show>
                  </span>
                )}
              </Show>
              <For each={pullRequests()}>
                {(pr) => (
                  <span class="ura-session-card-fact" data-pr={pr.draft ? 'draft' : pr.state}>
                    <Show
                      when={pr.state === 'merged'}
                      fallback={
                        <GitPullRequest
                          class="stroke-icon w-3.5 h-3.5 shrink-0"
                          aria-hidden="true"
                        />
                      }
                    >
                      <GitMerge class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    </Show>
                    <span class="ura-session-card-pr">#{pr.number}</span>
                    <span class="ura-fade-end">{pr.title}</span>
                    <span class="ura-session-card-pr-state">
                      {t(`chat.threads.pr.${pr.state === 'open' && pr.draft ? 'draft' : pr.state}`)}
                    </span>
                  </span>
                )}
              </For>
            </div>
          </div>
        )}
      </Show>
    </GlassPopover>
  );
}
